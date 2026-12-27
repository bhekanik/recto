@preconcurrency import ConvexMobile
import Foundation
import RectoHistory
import RectoStore
import RectoSync

/// A faithful in-memory stand-in for the deployed Convex functions.
///
/// It reimplements `convex/documents.ts` and `convex/docNodes.ts` closely enough
/// that the interesting paths — `commitEdit`'s single-slot replay window, the
/// node insert that happens regardless of the head check, `updateMarkdown`'s
/// stale CAS — behave the way the server does. Tests that only exercise a
/// hand-wavy fake prove nothing about the outbox.
///
/// It also injects the faults a real deployment produces: a dropped
/// acknowledgement, an expired token, an offline socket.
public actor InMemoryTransport: RectoTransport {
  public struct Document: Sendable {
    public var id: String
    public var documentUuid: String?
    public var title: String
    public var titleMode: TitleMode
    public var markdown: String
    public var wordCount: Double
    public var currentNodeId: String
    /// Which node `markdown` belongs to. `nil` means unknown provenance — what a
    /// legacy `updateMarkdown` without the head CAS leaves behind.
    public var markdownHeadNodeId: String?
    public var pointerRevision: Double
    public var createdAt: Double
    public var updatedAt: Double
    /// A rename moves `updatedAt` but not the text, so it notes when the text was saved.
    public var lastRename: (updatedAt: Double, textSavedAt: Double)?
    public var lastCommit:
      (clientMutationId: String, headNodeId: String, updatedAt: Double, pointerRevision: Double)?
    public var lastPointerMove: (clientMutationId: String, response: UpdateCurrentNodeResponse)?

    var textSavedAt: Double {
      guard let lastRename, lastRename.updatedAt == updatedAt else { return updatedAt }
      return lastRename.textSavedAt
    }
  }

  public enum Fault: Sendable, Equatable {
    /// Throw before doing anything — the network is down.
    case offline
    /// Reject with an auth error; the engine should re-authenticate and retry.
    case tokenExpired
    /// Apply the mutation, then throw. The client never learns it succeeded and
    /// must replay the same `clientMutationId`.
    case dropAcknowledgement
    /// A deterministic refusal, the way the deployment throws one: a
    /// `ConvexError` carrying `{code, message}`. A terminal code must park the
    /// job, not retry it forever.
    case refused(ServerRefusal)
    case headlessDivergence
  }

  public private(set) var documents: [String: Document] = [:]
  public private(set) var nodes: [String: [RemoteNode]] = [:]
  public private(set) var writingStats: [String: Double] = [:]
  /// Every `clientMutationId` the transport has been asked to commit, in order —
  /// including replays, so a test can assert a retry reused the key.
  public private(set) var commitAttempts: [String] = []
  public private(set) var createAttempts: [String] = []
  public private(set) var loginCount = 0
  public private(set) var callsDuringLogin = 0
  private var loginsInFlight = 0

  private var faults: [Fault] = []
  private var documentIdsByUuid: [String: String] = [:]
  /// Held open until `releaseDelayedCalls()`. Lets a test park a mutation
  /// mid-flight and then run a sign-out or account switch underneath it.
  ///
  /// Deliberately NOT cancellation-aware: a real Convex call does not abort when
  /// its Task is cancelled, and a gate that did would make `stop()` look correct
  /// when it is not.
  private var gateWaiters: [CheckedContinuation<Void, Never>] = []
  private var gateIsOpen = false
  public private(set) var delayedCallsStarted = 0
  private var failingBodyReads: [String: Int] = [:]
  private var bodyReadWaiters: [CheckedContinuation<Void, Never>] = []
  private var bodyReadsToDelay = 0
  public private(set) var delayedBodyReadsStarted = 0
  public private(set) var cancelledBodyReads = 0
  public private(set) var documentStreamStarts = 0
  private var clock: Double

  /// Epoch milliseconds by default. `updateCurrentNodeId` is last-write-wins on
  /// `updatedAt`, so a fake clock starting near zero would accept every pointer
  /// move a client ever sent and the rejection path would be untestable.
  public init(now: Double = Date().timeIntervalSince1970 * 1000) {
    self.clock = now
  }

  private func tick() -> Double {
    clock += 1
    return clock
  }

  // MARK: - Fault injection

  /// Queue faults; each applies to one MUTATION, in order.
  ///
  /// Reads (the history, `getDocument`, the streams) are deliberately exempt: a
  /// background node subscription would otherwise race the drain for the next
  /// queued fault and the test would pass or fail on timing.
  public func inject(_ faults: [Fault]) { self.faults = faults }

  private func takeFault() -> Fault? {
    faults.isEmpty ? nil : faults.removeFirst()
  }

  /// Every mutation waits here first once `delayCalls()` is on.
  public func delayCalls() { gateIsOpen = true }

  public func releaseDelayedCalls() {
    gateIsOpen = false
    let waiters = gateWaiters
    gateWaiters.removeAll()
    for waiter in waiters { waiter.resume() }
  }

  private func awaitGate() async {
    guard gateIsOpen else { return }
    delayedCallsStarted += 1
    await withCheckedContinuation { continuation in
      gateWaiters.append(continuation)
    }
  }

  public func failBodyReads(documentId: String, count: Int) {
    failingBodyReads[documentId] = count
  }

  public func delayBodyReads(count: Int = .max) { bodyReadsToDelay = count }

  public func releaseBodyReads() {
    bodyReadsToDelay = 0
    let waiters = bodyReadWaiters
    bodyReadWaiters.removeAll()
    for waiter in waiters { waiter.resume() }
  }

  private func awaitBodyReadGate() async {
    guard bodyReadsToDelay > 0 else { return }
    bodyReadsToDelay -= 1
    delayedBodyReadsStarted += 1
    await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        bodyReadWaiters.append(continuation)
      }
    } onCancel: {
      Task { await self.recordCancelledBodyRead() }
    }
  }

  private func recordCancelledBodyRead() { cancelledBodyReads += 1 }

  private func noteCall() {
    if loginsInFlight > 0 { callsDuringLogin += 1 }
  }

  private func applyPreFault() throws {
    noteCall()
    switch faults.first {
    case .offline:
      _ = takeFault()
      throw TransportFault.offline
    case .tokenExpired:
      _ = takeFault()
      throw TransportFault.unauthenticated
    case .refused(let refusal):
      _ = takeFault()
      throw refusal
    default:
      return
    }
  }

  public enum TransportFault: Error, Equatable {
    case offline
    /// Spelled the way the Convex client reports it, because the engine matches
    /// on the message to decide whether to re-authenticate.
    case unauthenticated
    case documentNotFound
    /// `documents.updateCurrentNodeId` refuses a head that is not in the DAG.
    case unknownPointerTarget
    /// `documents.commitEdit` refuses a node whose parent is not the head the
    /// caller says it committed onto — a mis-parented node must never enter the
    /// DAG, because nothing downstream could materialize it.
    case misparentedNode
    case rowOverOneMebibyte
  }

  // MARK: - Seeding

  @discardableResult
  public func seedDocument(
    id: String = UUID().uuidString,
    title: String = "native-spike-seed",
    documentUuid: String? = nil
  )
    -> CreateDocumentResponse
  {
    let rootNodeId = UUID().uuidString
    let now = tick()
    documents[id] = Document(
      id: id, documentUuid: documentUuid, title: title, titleMode: .derived,
      markdown: "", wordCount: 0,
      currentNodeId: rootNodeId,
      // `documents.create` writes no `markdownHeadNodeId`: the body is empty and
      // its provenance is genuinely unknown until something stamps it.
      markdownHeadNodeId: nil, pointerRevision: 0, createdAt: now, updatedAt: now,
      lastCommit: nil)
    nodes[id] = [
      RemoteNode(
        nodeId: rootNodeId, parentNodeId: nil,
        patch: TextPatch(from: 0, to: 0, insert: "").encoded, snapshot: "", selection: nil,
        origin: "server", createdAt: now)
    ]
    // Convex invalidates `documents.list` and this document's node query.
    notifyDocumentSubscribers()
    notifyNodeSubscribers(documentId: id)
    return CreateDocumentResponse(documentId: id, rootNodeId: rootNodeId)
  }

  /// Another client committing. Uses the same code path as `commitEdit`.
  @discardableResult
  public func commitFromOtherClient(
    documentId: String, parentNodeId: String, markdown: String, nodeId: String = ulid()
  ) throws -> String {
    guard let document = documents[documentId] else { throw TransportFault.documentNotFound }
    let parentMarkdown = try materializeRemote(documentId: documentId, nodeId: parentNodeId)
    let patch = computePatch(parentMarkdown, markdown).encoded
    let now = tick()
    nodes[documentId, default: []].append(
      RemoteNode(
        nodeId: nodeId, parentNodeId: parentNodeId, patch: patch, snapshot: nil, selection: nil,
        origin: "other-device", createdAt: now))
    if document.currentNodeId == parentNodeId {
      documents[documentId]?.currentNodeId = nodeId
      documents[documentId]?.markdown = markdown
      documents[documentId]?.updatedAt = now
      documents[documentId]?.pointerRevision = document.pointerRevision + 1
      // A commit writes body and head together, so the body's provenance is the
      // node it just committed.
      documents[documentId]?.markdownHeadNodeId = nodeId
      documents[documentId]?.lastCommit = (
        ulid(), nodeId, now, document.pointerRevision + 1
      )
    }
    notifyNodeSubscribers(documentId: documentId)
    notifyDocumentSubscribers()
    return nodeId
  }

  /// Append a node whose patch cannot be decoded, and point the head at it.
  /// Models a DAG that arrived corrupt or was written by a newer client.
  @discardableResult
  public func appendBrokenNode(documentId: String, parentNodeId: String, markdown: String) throws
    -> String
  {
    guard var document = documents[documentId] else { throw TransportFault.documentNotFound }
    let nodeId = ulid()
    let now = tick()
    nodes[documentId, default: []].append(
      RemoteNode(
        nodeId: nodeId, parentNodeId: parentNodeId, patch: "{ not a patch",
        snapshot: nil, selection: nil, origin: "other", createdAt: now))
    document.currentNodeId = nodeId
    document.markdown = markdown
    document.markdownHeadNodeId = nodeId
    document.updatedAt = now
    document.pointerRevision += 1
    documents[documentId] = document
    notifyDocumentSubscribers()
    notifyNodeSubscribers(documentId: documentId)
    return nodeId
  }

  public func materializeRemote(documentId: String, nodeId: String) throws -> String {
    let index = indexNodes((nodes[documentId] ?? []).map { $0.record(documentLocalId: "").docNode })
    return try materialize(nodeId, index)
  }

  private struct SentCommit: Decodable {
    let documentId: String
    let node: RemoteNode
    let markdown: String
    let wordCount: Double
    let title: String?
    let expectedHeadNodeId: String
    let clientMutationId: String
    let textSeenAt: Double?
  }

  private struct SentPointerMove: Decodable {
    let documentId: String
    let currentNodeId: String
    let markdown: String
    let wordCount: Double
    let updatedAt: Double
    let expectedPointerRevision: Double?
    let title: String?
    let clientMutationId: String?
    let textSeenAt: Double?
  }

  private struct SentDraftSave: Decodable {
    let documentId: String
    let markdown: String
    let wordCount: Double
    let expectedUpdatedAt: Double
    let expectedHeadNodeId: String?
    let title: String?
    let textSeenAt: Double?
  }

  private func received<T: Decodable>(_ args: [String: ConvexEncodable?]) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(args.convexEncode().utf8))
  }

  // MARK: - RectoTransport

  public func createDocument(title: String, documentUuid: String) async throws
    -> CreateDocumentResponse
  {
    try applyPreFault()
    createAttempts.append(documentUuid)
    if let documentId = documentIdsByUuid[documentUuid],
      let rootNodeId = nodes[documentId]?.first(where: { $0.parentNodeId == nil })?.nodeId
    {
      return CreateDocumentResponse(documentId: documentId, rootNodeId: rootNodeId)
    }
    let response = seedDocument(title: title, documentUuid: documentUuid)
    documentIdsByUuid[documentUuid] = response.documentId
    if faults.first == .dropAcknowledgement {
      _ = takeFault()
      throw TransportFault.offline
    }
    return response
  }

  public func commitEdit(_ commit: CommitEditRequest) async throws -> CommitEditResponse {
    let request: SentCommit = try received(commit.convexArgs)
    try applyPreFault()
    commitAttempts.append(request.clientMutationId)
    if faults.first == .headlessDivergence {
      _ = takeFault()
      return CommitEditResponse(committed: false, headNodeId: nil, updatedAt: nil, diverged: true)
    }
    guard var document = documents[request.documentId] else { throw TransportFault.documentNotFound }

    // The node's parent and the head the caller claims to have committed onto
    // are the same fact stated twice. If they disagree the caller is confused,
    // and inserting the node anyway would put an unmaterializable row in the DAG
    // forever.
    guard request.node.parentNodeId == request.expectedHeadNodeId,
      request.node.parentNodeId != request.node.nodeId
    else {
      throw TransportFault.misparentedNode
    }

    // Replay of an attempt already answered — same answer.
    if let last = document.lastCommit, last.clientMutationId == request.clientMutationId {
      return CommitEditResponse(
        committed: true, headNodeId: last.headNodeId, updatedAt: last.updatedAt,
        pointerRevision: last.pointerRevision, isReplay: true)
    }

    if document.currentNodeId == request.expectedHeadNodeId {
      keepUnseenDraft(of: document, replacedBy: request.markdown, textSeenAt: request.textSeenAt)
    }
    // The node row is inserted regardless of the head check: the DAG is
    // append-only, so a node is never wrong — only the pointer is contended.
    if !(nodes[request.documentId] ?? []).contains(where: { $0.nodeId == request.node.nodeId }) {
      nodes[request.documentId, default: []].append(request.node)
    }

    if document.currentNodeId == request.node.nodeId {
      // Already the head — an earlier attempt got through and its answer was
      // lost. Record THIS attempt's key so a further replay is still answered
      // as a success, even if a pointer move has advanced the revision since.
      document.lastCommit = (
        request.clientMutationId, document.currentNodeId, document.updatedAt,
        document.pointerRevision
      )
      documents[request.documentId] = document
      return CommitEditResponse(
        committed: true, headNodeId: document.currentNodeId, updatedAt: document.updatedAt,
        pointerRevision: document.pointerRevision, isReplay: true)
    }

    guard document.currentNodeId == request.expectedHeadNodeId else {
      return CommitEditResponse(
        committed: false, headNodeId: nil, updatedAt: nil, diverged: true,
        remoteHeadNodeId: document.currentNodeId,
        remotePointerRevision: document.pointerRevision)
    }

    let updatedAt = tick()
    let pointerRevision = document.pointerRevision + 1
    document.currentNodeId = request.node.nodeId
    document.markdown = request.markdown
    document.wordCount = request.wordCount
    if document.titleMode == .derived, let title = request.title { document.title = title }
    document.updatedAt = updatedAt
    document.pointerRevision = pointerRevision
    // `commitEdit` writes the body and the head together, so the body's
    // provenance is exactly the node it just committed.
    document.markdownHeadNodeId = request.node.nodeId
    document.lastCommit = (request.clientMutationId, request.node.nodeId, updatedAt, pointerRevision)
    documents[request.documentId] = document

    if faults.first == .dropAcknowledgement {
      _ = takeFault()
      throw TransportFault.offline
    }

    notifyDocumentSubscribers()
    notifyNodeSubscribers(documentId: request.documentId)
    return CommitEditResponse(
      committed: true, headNodeId: request.node.nodeId, updatedAt: updatedAt,
      pointerRevision: pointerRevision)
  }

  /// `docNodes.append`: idempotent on (documentId, nodeId), and it never writes
  /// `currentNodeId`.
  public func appendNode(documentId: String, node: CommitEditRequest) async throws {
    let node: RemoteNode = try received(node.appendArgs)
    try applyPreFault()
    guard documents[documentId] != nil else { throw TransportFault.documentNotFound }
    guard node.parentNodeId != node.nodeId else { throw TransportFault.misparentedNode }
    guard !(nodes[documentId] ?? []).contains(where: { $0.nodeId == node.nodeId }) else { return }
    guard node.patch.utf8.count + (node.snapshot?.utf8.count ?? 0) < 1_048_576 else {
      throw TransportFault.rowOverOneMebibyte
    }
    nodes[documentId, default: []].append(node)
    notifyNodeSubscribers(documentId: documentId)
  }

  public func updateCurrentNodeId(
    documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
    updatedAt: Double, expectedPointerRevision: Double?, title: String? = nil,
    clientMutationId: String? = nil, textSeenAt: Double? = nil
  ) async throws -> UpdateCurrentNodeResponse {
    let move: SentPointerMove = try received(
      ConvexTransport.pointerMoveArgs(
        documentId: documentId, currentNodeId: currentNodeId, markdown: markdown,
        wordCount: wordCount, updatedAt: updatedAt,
        expectedPointerRevision: expectedPointerRevision, title: title,
        clientMutationId: clientMutationId, textSeenAt: textSeenAt))
    try applyPreFault()
    guard var document = documents[move.documentId] else { throw TransportFault.documentNotFound }
    if let clientMutationId = move.clientMutationId, let last = document.lastPointerMove,
      last.clientMutationId == clientMutationId
    {
      return last.response
    }
    // The server validates the pointer target (`Unknown currentNodeId`). A fake
    // that accepts anything lets a test pass against a state the deployment
    // cannot produce.
    guard (nodes[move.documentId] ?? []).contains(where: { $0.nodeId == move.currentNodeId }) else {
      throw TransportFault.unknownPointerTarget
    }
    // `convex/documents.ts`: a supplied revision is a compare-and-set and the
    // wall-clock comparison is the fallback for callers that omit one.
    let rejected =
      move.expectedPointerRevision.map { $0 != document.pointerRevision }
      ?? (move.updatedAt < document.updatedAt)
    if rejected {
      // Lost the last-write-wins check: hand back the head that won so the
      // caller reconciles instead of guessing.
      return UpdateCurrentNodeResponse(
        applied: false, currentNodeId: document.currentNodeId, updatedAt: nil,
        pointerRevision: document.pointerRevision)
    }
    keepUnseenDraft(of: document, replacedBy: move.markdown, textSeenAt: move.textSeenAt)
    let now = tick()
    let pointerRevision = document.pointerRevision + 1
    document.currentNodeId = move.currentNodeId
    document.markdown = move.markdown
    document.wordCount = move.wordCount
    document.updatedAt = now
    document.pointerRevision = pointerRevision
    document.markdownHeadNodeId = move.currentNodeId
    if document.titleMode == .derived, let title = move.title { document.title = title }
    let response = UpdateCurrentNodeResponse(
      applied: true, currentNodeId: move.currentNodeId, updatedAt: now,
      pointerRevision: pointerRevision)
    if let clientMutationId = move.clientMutationId {
      document.lastPointerMove = (clientMutationId, response)
    }
    documents[move.documentId] = document
    if faults.first == .dropAcknowledgement {
      _ = takeFault()
      throw TransportFault.offline
    }
    notifyDocumentSubscribers()
    return response
  }

  public func updateMarkdown(
    documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
    expectedHeadNodeId: String?, title: String?, textSeenAt: Double? = nil
  ) async throws -> UpdateMarkdownResponse {
    let save: SentDraftSave = try received(
      ConvexTransport.draftSaveArgs(
        documentId: documentId, markdown: markdown, wordCount: wordCount,
        expectedUpdatedAt: expectedUpdatedAt, expectedHeadNodeId: expectedHeadNodeId,
        title: title, textSeenAt: textSeenAt))
    try applyPreFault()
    guard var document = documents[save.documentId] else { throw TransportFault.documentNotFound }
    // A diverged head is NOT retryable: accepting the draft would leave
    // `markdown` describing a branch that `currentNodeId` no longer points at.
    if let expectedHeadNodeId = save.expectedHeadNodeId, document.currentNodeId != expectedHeadNodeId {
      return UpdateMarkdownResponse(
        updatedAt: document.updatedAt, stale: true, headMoved: true)
    }
    guard document.updatedAt == save.expectedUpdatedAt else {
      return UpdateMarkdownResponse(
        updatedAt: document.updatedAt, stale: true, headMoved: false)
    }
    keepUnseenDraft(of: document, replacedBy: save.markdown, textSeenAt: save.textSeenAt)
    let now = tick()
    document.markdown = save.markdown
    document.wordCount = save.wordCount
    document.updatedAt = now
    // A caller that passed the CAS proved which head this text belongs to; a
    // legacy caller has not, so its write CLEARS the stamp rather than leaving a
    // stale one another device could promote into the wrong branch.
    document.markdownHeadNodeId = save.expectedHeadNodeId
    if document.titleMode == .derived, let title = save.title { document.title = title }
    documents[save.documentId] = document
    if faults.first == .dropAcknowledgement {
      _ = takeFault()
      throw TransportFault.offline
    }
    notifyDocumentSubscribers()
    return UpdateMarkdownResponse(updatedAt: now, stale: false, headMoved: false)
  }

  private func keepUnseenDraft(
    of document: Document, replacedBy markdown: String, textSeenAt: Double?
  ) {
    guard let textSeenAt, document.textSavedAt > textSeenAt,
      document.markdownHeadNodeId == document.currentNodeId,
      !(document.markdown as NSString).isEqual(to: markdown)
    else { return }
    let head = try? materializeRemote(documentId: document.id, nodeId: document.currentNodeId)
    if let head, (document.markdown as NSString).isEqual(to: head) { return }
    let noChange = TextPatch(from: 0, to: 0, insert: "")
    nodes[document.id, default: []].append(
      RemoteNode(
        nodeId: UUID().uuidString, parentNodeId: document.currentNodeId,
        patch: (head.map { computePatch($0, document.markdown) } ?? noChange).encoded,
        snapshot: head == nil ? document.markdown : nil, selection: nil, origin: "server",
        createdAt: document.textSavedAt))
    notifyNodeSubscribers(documentId: document.id)
  }

  /// Titles in the order `rename` received them, for drain-ordering tests.
  public private(set) var renameOrder: [String] = []

  public func rename(documentId: String, title: String) async throws {
    await awaitGate()
    try applyPreFault()
    if var document = documents[documentId] {
      let updatedAt = tick()
      document.lastRename = (updatedAt, document.textSavedAt)
      document.title = title
      document.titleMode = .manual
      document.updatedAt = updatedAt
      documents[documentId] = document
    }
    renameOrder.append(title)
    notifyDocumentSubscribers()
  }

  public func remove(documentId: String) async throws {
    try applyPreFault()
    guard documents[documentId] != nil else {
      throw ServerRefusal(code: .notFound, message: "Document not found")
    }
    documents[documentId] = nil
    nodes[documentId] = nil
    if faults.first == .dropAcknowledgement {
      _ = takeFault()
      throw TransportFault.offline
    }
    notifyDocumentSubscribers()
    notifyNodeSubscribers(documentId: documentId)
  }

  public func recordWritingStat(date: String, words: Int) async throws {
    try applyPreFault()
    writingStats[date] = max(writingStats[date] ?? 0, Double(words))
  }

  /// How many nodes one page holds, for a settled and for an open range.
  public var pageLimits = (settled: 1_000, open: 64)
  /// Nodes sent to a client, counting a node again each time it is re-sent.
  public private(set) var nodesSent = 0
  /// The server's insertion time of a node that did not take the next one.
  private var latePositions: [String: Double] = [:]
  private var afterNextPage: (@Sendable (isolated InMemoryTransport) throws -> Void)?

  /// Runs `change` once, between the next page and the one after it.
  public func afterNextPage(
    _ change: @escaping @Sendable (isolated InMemoryTransport) throws -> Void
  ) {
    afterNextPage = change
  }

  private var holdsPages = false
  public private(set) var heldPageReads = 0

  public func holdPages() { holdsPages = true }

  public func releasePages() {
    holdsPages = false
    for id in nodeSubscribers.keys {
      guard let subscriber = nodeSubscribers[id] else { continue }
      let page = page(documentId: subscriber.documentId, range: subscriber.range)
      nodeSubscribers[id]?.sent = page
      subscriber.continuation.yield(page)
    }
  }

  public func setPageLimits(settled: Int, open: Int) { pageLimits = (settled, open) }

  /// Nodes a minute apart, so a client that steps back to read again gets one.
  private func history(_ documentId: String) -> [(position: Double, node: RemoteNode)] {
    (nodes[documentId] ?? []).enumerated()
      .map { (latePositions[$1.nodeId] ?? Double($0 + 1) * 60_000, $1) }
      .sorted { $0.position < $1.position }
  }

  /// A commit that took its position before `other` and landed after it.
  public func commitLate(
    documentId: String, parentNodeId: String, markdown: String, justBefore other: String
  ) throws -> String {
    guard let position = history(documentId).first(where: { $0.node.nodeId == other })?.position
    else { throw TransportFault.documentNotFound }
    let nodeId = ulid()
    latePositions[nodeId] = position - 1
    return try commitFromOtherClient(
      documentId: documentId, parentNodeId: parentNodeId, markdown: markdown, nodeId: nodeId)
  }

  private func page(documentId: String, range: NodeRange) -> NodePage {
    let limit = range.through == nil ? pageLimits.open : pageLimits.settled
    let rows = history(documentId).filter {
      $0.position > range.after && $0.position <= range.through ?? .infinity
    }
    guard rows.count > limit else { return NodePage(nodes: rows.map(\.node), next: nil) }
    // Like the server, never split nodes that share a position.
    let end = rows[limit - 1].position
    let sent = rows.prefix { $0.position <= end }
    return NodePage(nodes: sent.map(\.node), next: sent.count < rows.count ? end : nil)
  }

  public func newestNodePosition(documentId: String) async throws -> Double {
    noteCall()
    return history(documentId).last?.position ?? 0
  }

  public func getDocument(documentId: String) async throws -> RemoteDocument? {
    noteCall()
    let answer = documents[documentId]
    await awaitBodyReadGate()
    if let remaining = failingBodyReads[documentId], remaining > 0 {
      failingBodyReads[documentId] = remaining - 1
      throw TransportFault.offline
    }
    guard let document = answer else { return nil }
    return RemoteDocument(
      id: document.id, title: document.title, titleMode: document.titleMode,
      markdown: document.markdown,
      wordCount: document.wordCount, currentNodeId: document.currentNodeId,
      markdownHeadNodeId: document.markdownHeadNodeId,
      pointerRevision: document.pointerRevision, createdAt: document.createdAt,
      updatedAt: document.updatedAt)
  }

  // MARK: - Live subscriptions

  /// Long-lived streams, like the real client's. A one-shot stream cannot
  /// exercise a remote update arriving mid-session, a reconnect, or an auth
  /// transition — the flows this transport exists to test.
  private var documentSubscribers: [UUID: AsyncThrowingStream<[RemoteDocumentSummary], any Error>.Continuation] = [:]
  private struct NodeSubscriber {
    let documentId: String
    let range: NodeRange
    let continuation: AsyncThrowingStream<NodePage, any Error>.Continuation
    var sent: NodePage
  }
  private var nodeSubscribers: [UUID: NodeSubscriber] = [:]

  public func documentsStream() -> AsyncThrowingStream<[RemoteDocumentSummary], any Error> {
    noteCall()
    documentStreamStarts += 1
    let (stream, continuation) = AsyncThrowingStream<[RemoteDocumentSummary], any Error>
      .makeStream()
    let id = UUID()
    documentSubscribers[id] = continuation
    continuation.yield(summaries())
    continuation.onTermination = { [weak self] _ in
      Task { await self?.dropDocumentSubscriber(id) }
    }
    return stream
  }

  public func nodePages(documentId: String, range: NodeRange)
    -> AsyncThrowingStream<NodePage, any Error>
  {
    noteCall()
    let (stream, continuation) = AsyncThrowingStream<NodePage, any Error>.makeStream()
    let id = UUID()
    let page = page(documentId: documentId, range: range)
    nodeSubscribers[id] = NodeSubscriber(
      documentId: documentId, range: range, continuation: continuation, sent: page)
    if holdsPages {
      heldPageReads += 1
    } else {
      nodesSent += page.nodes.count
      continuation.yield(page)
    }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.dropNodeSubscriber(id) }
    }
    if let change = afterNextPage {
      afterNextPage = nil
      do { try change(self) } catch { continuation.finish(throwing: error) }
    }
    return stream
  }

  private func dropDocumentSubscriber(_ id: UUID) { documentSubscribers[id] = nil }
  private func dropNodeSubscriber(_ id: UUID) { nodeSubscribers[id] = nil }

  private func notifyDocumentSubscribers() {
    let current = summaries()
    for continuation in documentSubscribers.values { continuation.yield(current) }
  }

  private func notifyNodeSubscribers(documentId: String) {
    // The server sends only a page that changed. The client library yields the
    // others again from its cache.
    for (id, subscriber) in nodeSubscribers where subscriber.documentId == documentId {
      let page = page(documentId: documentId, range: subscriber.range)
      if page != subscriber.sent { nodesSent += page.nodes.count }
      nodeSubscribers[id]?.sent = page
      subscriber.continuation.yield(page)
    }
  }

  /// Terminate every live subscription with an error, the way Convex does when a
  /// query throws — the failure mode that never recovers on its own.
  public func failAllSubscriptions(_ error: any Error = TransportFault.unauthenticated) {
    for continuation in documentSubscribers.values { continuation.finish(throwing: error) }
    for subscriber in nodeSubscribers.values { subscriber.continuation.finish(throwing: error) }
    documentSubscribers.removeAll()
    nodeSubscribers.removeAll()
  }

  /// The library, and each document whose history is followed.
  public var liveSubscriptionCount: Int {
    documentSubscribers.count + Set(nodeSubscribers.values.map(\.documentId)).count
  }

  /// Write a body the way another device's draft save would, stamped with the
  /// node it belongs to (or deliberately unstamped, for the untrusted case).
  public func writeServerDraft(
    documentId: String, markdown: String, stampedHeadNodeId: String?
  ) throws {
    guard var document = documents[documentId] else { throw TransportFault.documentNotFound }
    document.markdown = markdown
    document.markdownHeadNodeId = stampedHeadNodeId
    document.updatedAt = tick()
    documents[documentId] = document
    notifyDocumentSubscribers()
  }

  private var loginWaiters: [CheckedContinuation<Void, Never>] = []
  private var loginIsDelayed = false

  public func delayLogin() { loginIsDelayed = true }

  public func releaseLogin() {
    loginIsDelayed = false
    let waiters = loginWaiters
    loginWaiters.removeAll()
    for waiter in waiters { waiter.resume() }
  }

  public func loginFromCache() async -> Bool {
    loginCount += 1
    callsDuringLogin += loginsInFlight + bodyReadWaiters.count
    loginsInFlight += 1
    defer { loginsInFlight -= 1 }
    if loginIsDelayed {
      await withCheckedContinuation { loginWaiters.append($0) }
    }
    return true
  }

  /// What `documents.list` would return right now.
  public func summaries() -> [RemoteDocumentSummary] {
    documents.values
      .map {
        RemoteDocumentSummary(
          id: $0.id, title: $0.title, titleMode: $0.titleMode,
          wordCount: $0.wordCount, updatedAt: $0.updatedAt,
          documentUuid: $0.documentUuid)
      }
      .sorted { $0.updatedAt > $1.updatedAt }
  }
}
