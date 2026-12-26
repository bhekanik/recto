import Foundation
import OSLog
import RectoAuth
import RectoHistory
import RectoStore
import Synchronization

/// What the sync engine tells the UI and the open `DocumentSession`s.
public enum SyncEvent: Sendable, Equatable {
  /// The mirror changed underneath an open document (remote nodes arrived, or a
  /// head was adopted). Reload from the store.
  case documentChanged(localId: String)
  case syncStateChanged(localId: String, state: SyncState)
  /// Both branches are kept; the UI offers the compare sheet. Nothing resolves
  /// automatically — that would silently pick a winner.
  case diverged(localId: String, local: String, remote: String)
  /// A document appeared or disappeared remotely.
  case libraryChanged
  /// The server no longer has this document, but it still holds work that exists
  /// nowhere else. The UI has to offer a decision — it is not ours to make.
  case unsyncedWorkOnRemovedDocument(localId: String)
  /// A queued mutation cannot be sent and never will be. It is parked, not
  /// dropped; the UI needs an export/recovery path.
  case jobUnsendable(localId: String, reason: String)
}

/// Drains the outbox and mirrors Convex into `RectoStore` (plan 023 §4.3, §4.4).
public actor SyncEngine: SyncControlling {
  private let logger = Logger(subsystem: "com.bhekani.recto", category: "sync")
  private let store: RectoStore
  private let transport: any RectoTransport
  private let origin: String
  private let overflow: OverflowSync?

  private var eventContinuations: [UUID: AsyncStream<SyncEvent>.Continuation] = [:]
  /// The ONE drain in flight. Every request joins it rather than starting a
  /// second: two loops would each read the same head job, and the server
  /// remembers a single `clientMutationId`, so the slower duplicate comes back
  /// as a false divergence after the faster one has already moved on.
  private var drainTask: Task<Void, Never>?
  private var drainRequested = false
  private var backoffWake: Task<Void, Never>?
  /// `start()` has been called. Until then `requestDrain()` only records that
  /// work is waiting: an engine nobody started must not reach the network.
  private var isRunning = false
  /// Bumped by every `stop()`. Cancellation does not cancel an in-flight network
  /// call, so a task that was awaiting the transport when an account switch ran
  /// can resume afterwards and write the OLD account's data. Every task checks
  /// this after each external await and before each store write.
  private(set) var lifecycle = 0

  /// Documents a window has open. Held separately from the subscription tasks
  /// so `stop()` / `resume()` can tear the sockets down and bring the same set
  /// back up.
  private var openDocumentIds: Set<String> = []
  private var nodeSubscriptions: [String: Task<Void, Never>] = [:]
  private var closingSubscriptions: [UUID: Task<Void, Never>] = [:]
  private var libraryTask: Task<Void, Never>?
  private var libraryRetry: Task<Void, Never>?
  private var barrierSweep: Task<Void, Never>?
  private var retryTasks: [Int64: Task<Void, Never>] = [:]
  private var rehydration: Task<Void, Never>?
  private var overflowStart: Task<Void, Never>?
  private var isLoggingIn = false
  private var stopsInProgress = 0
  private var directCalls = 0
  private var waiters: [CheckedContinuation<Void, Never>] = []
  private var exclusiveQueues: Set<String> = []
  private var settleRequests: Set<String> = []
  private var sentBodies: [String: Set<Int>] = [:]
  /// Documents with a request open right now.
  private var sending: Set<String> = []

  /// A per-device provenance id, stored in `docNodes.origin`. The web keeps its
  /// own in localStorage; here it lives in the settings table so it survives a
  /// relaunch and identifies this Mac in the history panel.
  public static let originSettingKey = RectoStore.deviceOriginKey

  public init(store: RectoStore, transport: any RectoTransport, origin: String) {
    self.store = store
    self.transport = transport
    self.origin = origin
    overflow = (transport as? any RectoAPI).map { OverflowSync(store: store, api: $0) }
  }

  /// Resolve (or mint) this device's provenance id.
  public static func resolveOrigin(store: RectoStore) async throws -> String {
    if let existing = try await store.setting(originSettingKey) { return existing.json }
    let fresh = UUID().uuidString
    try await store.saveSetting(key: originSettingKey, json: fresh, dirty: false)
    return fresh
  }

  public var events: AsyncStream<SyncEvent> {
    AsyncStream { continuation in
      let id = UUID()
      eventContinuations[id] = continuation
      continuation.onTermination = { [weak self] _ in
        Task { await self?.removeContinuation(id) }
      }
    }
  }

  private func removeContinuation(_ id: UUID) { eventContinuations[id] = nil }

  private func emit(_ event: SyncEvent) {
    for continuation in eventContinuations.values { continuation.yield(event) }
  }

  // MARK: - Lifecycle

  /// Start the library subscription and the drain loop. On an engine that already
  /// runs this only asks for a drain: `resume()` is what rebuilds the sockets.
  ///
  /// Call on launch, on every auth transition, and on foreground.
  public func start() async {
    guard !isRunning else {
      requestDrain()
      return
    }
    isRunning = true
    openSockets()
  }

  private var isQuiescing: Bool { isLoggingIn || stopsInProgress > 0 }

  private var isStopped: Bool { !isRunning && lifecycle > 0 }

  private func openSockets() {
    guard isRunning, !isQuiescing else { return }
    let generation = lifecycle
    openSubscriptions()
    rehydration = Task { [weak self] in
      await self?.rehydrateIncompleteDocuments(generation: generation)
    }
    overflowStart = Task { [overflow] in
      guard !Task.isCancelled else { return }
      await overflow?.start()
    }
    requestDrain()
  }

  private func waitForSignal() async {
    await withCheckedContinuation { waiters.append($0) }
  }

  private func signal() {
    let resumed = waiters
    waiters = []
    for waiter in resumed { waiter.resume() }
  }

  private func beginDirectCall() async -> Int? {
    guard !isStopped else { return nil }
    let generation = lifecycle
    while isQuiescing { await waitForSignal() }
    guard isCurrent(generation), !isStopped else { return nil }
    directCalls += 1
    return generation
  }

  private func endDirectCall() {
    directCalls -= 1
    signal()
  }

  /// Tear down every socket. `openDocumentIds` and the outbox survive — that is
  /// what lets `resume()` bring the same documents back after a suspend.
  public func stop() async {
    // Bump FIRST: anything already past its cancellation check must still fail
    // the generation check before it writes.
    lifecycle += 1
    isRunning = false
    stopsInProgress += 1

    var pending = takeSubscriptions()
    pending.append(contentsOf: retryTasks.values)
    if let backoffWake { pending.append(backoffWake) }
    retryTasks.removeAll()
    backoffWake = nil
    for task in pending { task.cancel() }
    drainTask?.cancel()

    // Awaiting is the point: cancellation does not abort a network call, and
    // returning early lets a stale task resume after the caller has purged and
    // switched accounts.
    for task in pending { await task.value }
    await drainTask?.value
    await overflow?.stop()
    while directCalls > 0 { await waitForSignal() }

    stopsInProgress -= 1
    signal()
    openSockets()
    while stopsInProgress > 0 { await waitForSignal() }
  }

  private func openSubscriptions() {
    let generation = lifecycle
    libraryTask?.cancel()
    libraryTask = Task { [weak self] in
      await self?.runLibrarySubscription(generation: generation)
    }
    for localId in openDocumentIds { subscribeToNodes(localId: localId) }
    sweepBarriers(failures: 0)
  }

  private func takeSubscriptions() -> [Task<Void, Never>] {
    let tasks =
      [libraryTask, libraryRetry, barrierSweep, rehydration, overflowStart].compactMap { $0 }
      + nodeSubscriptions.values + closingSubscriptions.values
    libraryTask = nil
    libraryRetry = nil
    barrierSweep = nil
    rehydration = nil
    overflowStart = nil
    nodeSubscriptions.removeAll()
    return tasks
  }

  /// The socket reconnected, the network changed, or the app came to the
  /// foreground.
  ///
  /// Deliberately does NOT log in again. `loginFromCache` replaces the FFI auth
  /// bridge and its callback, and the Rust worker can be executing the previous
  /// callback at that moment (convex-swift #26 — a use-after-free). The existing
  /// bridge already refreshes an expired token through its own pull callback, so
  /// a foreground resume needs sockets rebuilt, not credentials replaced.
  public func resume() async {
    // `stop()` keeps `openDocumentIds`, so `start()` brings the same documents
    // back up on the new socket.
    let resumeGeneration = lifecycle + 1
    await stop()
    // Another stop can overtake us while the cancelled transport call winds
    // down. That newer lifecycle owns the stopped state; this stale resume must
    // not bring sockets back after sign-out or an account switch.
    guard lifecycle == resumeGeneration else { return }
    await start()
  }

  /// Replace the auth bridge, with every socket stopped first.
  ///
  /// The only safe moment to swap the FFI callback is when nothing can be
  /// calling it. Used for auth-error recovery; ordinary expiry never comes
  /// through here.
  private func reauthenticateQuiesced(generation: Int) async {
    isLoggingIn = true
    let subscriptions = takeSubscriptions()
    for task in subscriptions { task.cancel() }
    for task in subscriptions { await task.value }

    await overflow?.stop()
    while directCalls > 0 { await waitForSignal() }
    if isCurrent(generation) { _ = await transport.loginFromCache() }

    isLoggingIn = false
    signal()
    openSockets()
  }

  // MARK: - Library subscription

  private func runLibrarySubscription(generation: Int) async {
    var failures = 0
    while isCurrent(generation), !Task.isCancelled {
      do {
        for try await summaries in await transport.documentsStream() {
          guard isCurrent(generation), !Task.isCancelled else { return }
          failures = 0
          await applyLibrary(summaries, generation: generation)
        }
      } catch {
        logger.error(
          "documents.list subscription ended: \(String(describing: error), privacy: .public)")
      }
      failures += 1
      try? await Task.sleep(for: .seconds(outboxBackoff(attempts: failures)))
    }
  }

  private func applyLibrary(_ summaries: [RemoteDocumentSummary], generation: Int) async {
    libraryRetry?.cancel()
    await libraryRetry?.value
    guard isCurrent(generation), !Task.isCancelled else { return }
    let applied = await mirrorAndAnnounce(summaries, generation: generation)
    guard !applied, isCurrent(generation), !Task.isCancelled else { return }
    libraryRetry = Task { [weak self] in
      var failures = 0
      var applied = false
      while !applied {
        failures += 1
        try? await Task.sleep(for: .seconds(outboxBackoff(attempts: failures)))
        guard !Task.isCancelled, let self else { return }
        applied = await self.mirrorAndAnnounce(summaries, generation: generation)
      }
    }
  }

  private func mirrorAndAnnounce(
    _ summaries: [RemoteDocumentSummary], generation: Int
  ) async -> Bool {
    defer { emit(.libraryChanged) }
    do {
      try await mirrorLibrary(summaries, generation: generation)
      return true
    } catch {
      logger.error(
        "library read incomplete: \(String(describing: error), privacy: .public)")
      return false
    }
  }

  /// Apply a `documents.list` result. Public so a caller can force a refresh
  /// without waiting for the subscription to tick.
  public func mirrorLibrary(_ summaries: [RemoteDocumentSummary]) async throws {
    guard let generation = await beginDirectCall() else { return }
    defer { endDirectCall() }
    try await mirrorLibrary(summaries, generation: generation)
  }

  private func mirrorLibrary(_ summaries: [RemoteDocumentSummary], generation: Int) async throws {
    var firstFailure = await rehydrateIncompleteDocuments(generation: generation)
    guard isCurrent(generation) else { return }

    let known = try await store.documents()
    let byConvexId = Dictionary(
      known.compactMap { doc in doc.convexId.map { ($0, doc) } },
      uniquingKeysWith: { first, _ in first })
    let byLocalId = Dictionary(
      known.map { ($0.localId, $0) },
      uniquingKeysWith: { first, _ in first })

    for summary in summaries {
      guard isCurrent(generation) else { return }
      do {
        try await mirror(
          summary, matched: byConvexId[summary.id],
          pendingCreate: summary.documentUuid.flatMap { byLocalId[$0] }, generation: generation)
      } catch {
        firstFailure = firstFailure ?? error
      }
    }

    let remoteIds = Set(summaries.map(\.id))
    for local in known {
      guard let convexId = local.convexId, !remoteIds.contains(convexId) else { continue }
      guard isCurrent(generation) else { return }
      do {
        try await removeIfGone(localId: local.localId, convexId: convexId, generation: generation)
      } catch {
        firstFailure = firstFailure ?? error
      }
    }
    if let firstFailure { throw firstFailure }
  }

  private func mirror(
    _ summary: RemoteDocumentSummary, matched: DocumentRecord?, pendingCreate: DocumentRecord?,
    generation: Int
  ) async throws {
    let local: DocumentRecord
    if let matched {
      local = matched
    } else if let pendingCreate, pendingCreate.convexId == nil,
      let serverRootNodeId = try await serverRootNodeId(for: summary)
    {
      guard isCurrent(generation) else { return }
      try await finishCreate(
        document: pendingCreate, convexId: summary.id, serverRootNodeId: serverRootNodeId)
      local = try await store.document(localId: pendingCreate.localId) ?? pendingCreate
    } else {
      try await hydrate(convexId: summary.id, generation: generation)
      return
    }
    let titleChanged = local.title != summary.title || local.titleMode != summary.titleMode
    let titleMetadataMayHaveChanged =
      titleChanged || summary.updatedAt > (local.remoteTitleUpdatedAt ?? -1)
    let bodyMayHaveChanged = summary.updatedAt > (local.serverBodySeenAt ?? -1)

    if titleMetadataMayHaveChanged {
      // Title only. `local` was read before this loop and a session may have
      // written a draft or a new head since; a whole-record save would revert it.
      _ = try await store.updateRemoteTitle(
        documentLocalId: local.localId, title: summary.title, titleMode: summary.titleMode,
        remoteUpdatedAt: summary.updatedAt)
    }
    // `documents.list` carries no body. A newer `updatedAt` on a document we
    // already have can be another device's draft save, which only `get`
    // reveals — and which stays invisible forever if we just bump the
    // timestamp and move on.
    if bodyMayHaveChanged {
      try await adoptServerBodyIfTrusted(localId: local.localId, generation: generation)
    }
  }

  /// A document that vanished from the server is gone — unless this device
  /// still holds work that exists nowhere else.
  private func removeIfGone(localId: String, convexId: String, generation: Int) async throws {
    guard try await transport.getDocument(documentId: convexId) == nil, isCurrent(generation),
      !Task.isCancelled
    else { return }
    // One transaction: the write-ahead path persists a draft BEFORE its outbox
    // job, so a queue check alone can delete the user's only copy, and a
    // separate check followed by a separate delete can be interleaved by a
    // live edit.
    if try await !store.deleteRemotelyRemovedDocument(localId: localId) {
      logger.info(
        "keeping \(localId, privacy: .public): removed remotely but it still holds local work"
      )
      emit(.unsyncedWorkOnRemovedDocument(localId: localId))
    }
  }

  private func serverRootNodeId(for summary: RemoteDocumentSummary) async throws -> String? {
    // The server makes the root with the document, before any other node.
    try await transport.nodePage(
      documentId: summary.id, range: NodeRange(after: 0, through: nil)
    ).nodes.first { $0.parentNodeId == nil }?.nodeId
  }

  /// Pull the body and adopt it as a server draft — but only when the server
  /// vouches for which node it belongs to.
  ///
  /// `documents.markdownHeadNodeId` is that stamp. Absent means the provenance is
  /// unknown; a mismatch means the text belongs to another branch. In both cases
  /// the DAG materialization is the head's text and this body is not.
  func adoptServerBodyIfTrusted(localId: String, generation: Int) async throws {
    guard let document = try await store.document(localId: localId),
      let convexId = document.convexId,
      let remote = try await transport.getDocument(documentId: convexId),
      isCurrent(generation)
    else { return }

    let recorded = try await store.recordServerCopy(
      documentLocalId: localId, headNodeId: remote.currentNodeId, body: remote.body,
      pointerRevision: remote.pointerRevision)
    // `updateCurrentNodeId` moves the document row WITHOUT writing `docNodes`,
    // so a remote undo or redo never fires the node subscription. Recording the
    // head and stopping here left the local head on the old branch forever.
    //
    // Nothing is recorded in that case: the reconciliation compares the revision
    // it fetches against the one still on the row, and recording it here would
    // erase that signal.
    guard let recorded else {
      try await reconcileHead(localId: localId, generation: generation)
      return
    }
    if recorded.draftRevision != document.draftRevision {
      emit(.documentChanged(localId: localId))
    }
  }

  /// Pull a document this device has never seen.
  ///
  /// The history is read again if a parent is missing (see `pullWholeHistory`).
  /// All reads complete before anything is written, and the row and its DAG
  /// go in together: a document whose head node never arrived can never
  /// materialize, and `mirrorLibrary` would skip re-pulling it because the title
  /// and `serverBodySeenAt` already match.
  func hydrate(convexId: String, into existingLocalId: String? = nil, generation: Int? = nil)
    async throws
  {
    let generation = generation ?? lifecycle
    guard let remote = try await transport.getDocument(documentId: convexId) else { return }
    var history = try await transport.history(documentId: remote.id)
    if history.isMissingParents {
      history = try await transport.history(documentId: remote.id)
    }
    let nodes = history.nodes
    guard nodes.contains(where: { $0.nodeId == remote.currentNodeId }) else {
      logger.error(
        "refusing to hydrate \(convexId, privacy: .public): head node is missing from the DAG")
      return
    }

    guard isCurrent(generation) else { return }
    let localId = existingLocalId ?? UUID().uuidString
    var document = DocumentRecord(
      localId: localId,
      convexId: remote.id,
      title: remote.title,
      titleMode: remote.titleMode,
      markdown: remote.markdown,
      wordCount: Int(remote.wordCount),
      localHeadNodeId: remote.currentNodeId,
      remoteHeadNodeId: remote.currentNodeId,
      remoteUpdatedAt: remote.updatedAt,
      serverBodySeenAt: remote.updatedAt,
      remoteTitleUpdatedAt: remote.updatedAt,
      remotePointerRevision: remote.pointerRevision,
      remoteMarkdownHeadNodeId: remote.markdownHeadNodeId,
      historyPosition: history.position,
      syncState: .synced,
      updatedAt: remote.updatedAt,
      createdAt: remote.createdAt)

    // The row's `markdown` must be whatever the HEAD materializes to. The
    // server's stored body is only the head's text when it is stamped with the
    // head; text ahead of the head is carried as a server draft rather than
    // promoted into it, and text of another branch is not carried at all.
    // The row's `markdown` must be whatever the HEAD materializes to. If the
    // chain cannot be replayed the document is incomplete, not "close enough" —
    // adopting an unstamped body here is exactly the untrusted promotion this
    // whole path exists to prevent. Leave it unwritten and let the next pass
    // pull it again.
    let index = indexNodes(nodes.map { $0.record(documentLocalId: localId).docNode })
    guard let materialized = try? materialize(remote.currentNodeId, index) else {
      logger.error(
        "refusing to hydrate \(convexId, privacy: .public): the head does not materialize")
      return
    }
    document.markdown = materialized
    if remote.markdownHeadNodeId == remote.currentNodeId,
      !(remote.markdown as NSString).isEqual(to: materialized)
    {
      document.draftMarkdown = remote.markdown
      document.draftFromServer = true
    }
    try await store.hydrate(
      document: document, nodes: nodes.map { $0.record(documentLocalId: localId) })
  }

  /// Re-pull any row whose head node is missing — an interrupted hydration that
  /// would otherwise be a document that cannot be opened.
  @discardableResult
  func rehydrateIncompleteDocuments(generation: Int) async -> (any Error)? {
    guard let incomplete = try? await store.incompleteDocumentIds() else { return nil }
    var firstFailure: (any Error)?
    for localId in incomplete {
      guard let document = try? await store.document(localId: localId),
        let convexId = document.convexId
      else { continue }
      guard isCurrent(generation) else { return nil }
      logger.info("rehydrating incomplete document \(localId, privacy: .public)")
      do {
        try await hydrate(convexId: convexId, into: localId, generation: generation)
      } catch {
        firstFailure = firstFailure ?? error
      }
    }
    return firstFailure
  }

  // MARK: - Per-document node subscription

  /// Mirror this document's nodes while it is open.
  ///
  /// Like `requestDrain()`, this only records the intent until `start()` has been
  /// called: an engine nobody started must not open a socket. That also makes a
  /// test that drives `reconcileHead` / `drainNow` by hand deterministic, instead
  /// of racing a subscription tick it never asked for.
  public func openDocument(localId: String) async {
    openDocumentIds.insert(localId)
    await overflow?.openDocument(localId: localId)
    guard openDocumentIds.contains(localId) else { return }
    subscribeToNodes(localId: localId)
  }

  public func closeDocument(localId: String) async {
    openDocumentIds.remove(localId)
    endNodeSubscription(localId: localId)
    await overflow?.closeDocument(localId: localId)
  }

  private func endNodeSubscription(localId: String) {
    guard let task = nodeSubscriptions.removeValue(forKey: localId) else { return }
    task.cancel()
    let id = UUID()
    closingSubscriptions[id] = task
    Task { [weak self] in
      await task.value
      await self?.forgetClosedSubscription(id)
    }
  }

  private func forgetClosedSubscription(_ id: UUID) { closingSubscriptions[id] = nil }

  private func subscribeToNodes(localId: String) {
    guard isRunning, !isQuiescing, nodeSubscriptions[localId] == nil else { return }
    let generation = lifecycle
    nodeSubscriptions[localId] = Task { [weak self] in
      await self?.runNodeSubscription(localId: localId, generation: generation)
    }
  }

  private func runNodeSubscription(localId: String, generation: Int) async {
    var failures = 0
    while isCurrent(generation), !Task.isCancelled {
      guard let document = try? await store.document(localId: localId),
        let convexId = document.convexId
      else { return }
      if await followNodes(localId: localId, convexId: convexId, generation: generation) {
        failures = 0
      }
      failures += 1
      try? await Task.sleep(for: .seconds(outboxBackoff(attempts: failures)))
    }
  }

  private func followNodes(localId: String, convexId: String, generation: Int) async -> Bool {
    let applied = Mutex(false)
    do {
      try await transport.followHistory(
        documentId: convexId, after: unreadHistoryStart(localId: localId)
      ) { history in
        try await self.applyHistory(
          history, localId: localId, convexId: convexId, generation: generation)
        applied.withLock { $0 = true }
      }
    } catch is CancellationError {
      return applied.withLock { $0 }
    } catch {
      logger.error(
        "docNodes subscription for \(localId, privacy: .public) ended: \(String(describing: error), privacy: .public)"
      )
    }
    return applied.withLock { $0 }
  }

  private func applyHistory(
    _ history: RemoteHistory, localId: String, convexId: String, generation: Int
  ) async throws {
    try Task.checkCancellation()
    try requireCurrent(generation)
    if try await !merge(history, localId: localId, requiringParents: true) {
      try await pullWholeHistory(localId: localId, convexId: convexId, generation: generation)
    }
    try await reconcileHead(localId: localId, generation: generation)
    emit(.documentChanged(localId: localId))
  }

  /// A minute before the point already read. A transaction can commit after one
  /// that took a later position, but never by that much: Convex stops a mutation
  /// long before.
  private func unreadHistoryStart(localId: String) async throws -> Double {
    let position = try await store.document(localId: localId)?.historyPosition ?? 0
    return max(0, position - 60_000)
  }

  private func merge(_ history: RemoteHistory, localId: String, requiringParents: Bool)
    async throws -> Bool
  {
    try await store.mergeRemoteNodes(
      documentLocalId: localId, nodes: history.nodes.map { $0.record(documentLocalId: localId) },
      position: history.position, requiringParents: requiringParents)
  }

  /// Fetch what is new, or everything when that does not bring `nodeId` with an
  /// unbroken line of parents.
  private func pullNodes(reaching nodeId: String, localId: String, convexId: String, generation: Int)
    async throws
  {
    let unread = try await transport.history(
      documentId: convexId, after: unreadHistoryStart(localId: localId))
    try requireCurrent(generation)
    if try await merge(unread, localId: localId, requiringParents: true),
      try await store.node(documentLocalId: localId, nodeId: nodeId) != nil
    {
      return
    }
    try await pullWholeHistory(localId: localId, convexId: convexId, generation: generation)
  }

  /// The pages are separate reads, so a node can arrive without a parent that
  /// was committed between two of them. A second read has it. A parent missing
  /// from both is missing on the server too, and its child is taken as it is.
  private func pullWholeHistory(localId: String, convexId: String, generation: Int) async throws {
    for requiringParents in [true, false] {
      let whole = try await transport.history(documentId: convexId)
      try requireCurrent(generation)
      if try await merge(whole, localId: localId, requiringParents: requiringParents) { return }
    }
  }

  /// Compare the local head with the server's and apply §4.4.
  public func reconcileHead(localId: String) async throws {
    guard let generation = await beginDirectCall() else { return }
    defer { endDirectCall() }
    try await reconcileHead(localId: localId, generation: generation)
  }

  private func reconcileHead(localId: String, generation: Int) async throws {
    var hasPulledNodes = false
    while isCurrent(generation) {
      guard let document = try await store.document(localId: localId),
        let convexId = document.convexId,
        let remote = try await transport.getDocument(documentId: convexId),
        isCurrent(generation)
      else { return }

      let hasPendingWork =
        try await !store.pendingJobs(documentLocalId: localId).isEmpty
        || document.hasLocalDraft
      let nodesById = indexNodes(try await store.nodes(documentLocalId: localId).map(\.docNode))

      // Compared against what we had observed BEFORE this fetch: a bumped
      // revision means the server's pointer position is newer than anything we
      // produced, so an ancestor head is a remote undo rather than server lag.
      // The wire decodes an absent revision as 0 and v4 normalised local `nil` to
      // 0, so both sides mean the same thing and equality means "already seen".
      let remotePointerIsNewer = remote.pointerRevision > (document.remotePointerRevision ?? 0)

      let head: RectoStore.ReconciledHead
      var pointerRevision: Double? = remote.pointerRevision
      let resolution = ConflictResolver.resolve(
        localHead: document.localHeadNodeId, remoteHead: remote.currentNodeId,
        nodesById: nodesById, hasPendingWork: hasPendingWork,
        remotePointerIsNewer: remotePointerIsNewer)
      switch resolution {
      case .inSync:
        head = .inSync

      case .awaitingNodes(let remoteHead):
        // Fetch the missing branch rather than waiting for the subscription to
        // deliver it. A Convex subscription that hit a server error is a completed
        // publisher (N0a), so the branch would wait for the resubscribe backoff.
        guard !hasPulledNodes else {
          logger.error(
            "remote head \(remoteHead, privacy: .public) is still unreachable for \(localId, privacy: .public)"
          )
          // An unreachable head is not a decision, and a provisional barrier held
          // on one holds the queue for as long as the branch stays missing.
          if try await store.releaseProvisionalBarrier(documentLocalId: localId) {
            requestDrain()
          }
          return
        }
        do {
          try await pullNodes(
            reaching: remoteHead, localId: localId, convexId: convexId, generation: generation)
        } catch is CancellationError {
          return
        }
        hasPulledNodes = true
        continue

      case .uploadAncestors:
        // The server is behind us; the outbox already holds the work. Nothing to
        // adopt and nothing to overwrite.
        head = .pending

      case .adoptRemote(let headNodeId, let whenIdle):
        if whenIdle {
          let markdown = try await store.materializedMarkdown(
            documentLocalId: localId, nodeId: headNodeId)
          guard isCurrent(generation) else { return }
          // Materializing suspended; a keystroke may have persisted a draft and
          // queued a job in the gap. The adopt is a CAS on the head we observed plus
          // "still no local work", evaluated inside the write transaction.
          if try await store.adoptRemoteHead(
            documentLocalId: localId,
            observedLocalHeadNodeId: document.localHeadNodeId,
            remoteHeadNodeId: headNodeId,
            markdown: markdown,
            wordCount: Int(remote.wordCount),
            remoteUpdatedAt: remote.updatedAt,
            remotePointerRevision: remote.pointerRevision,
            serverDraft: remote.markdownHeadNodeId == headNodeId ? remote.markdown : nil)
          {
            emit(.documentChanged(localId: localId))
            emit(.syncStateChanged(localId: localId, state: .synced))
            return
          }
        }
        // The user is mid-edit. Record where the server is and adopt once the
        // outbox drains; moving the caret now is plan 022 in a new costume.
        //
        // The pointer revision is deliberately NOT recorded: it is the only
        // thing that tells a deliberate remote undo from server lag, and
        // consuming it here — before the adoption it justifies has happened —
        // makes every later reconciliation read this ancestor as lag.
        head = .pending
        pointerRevision = nil

      case .diverged:
        // Both branches stay in the DAG. The UI offers keep local / keep remote /
        // edit merged; resolving it here would silently pick a winner.
        head = .diverged
      }

      guard isCurrent(generation) else { return }
      guard
        let recorded = try await store.recordReconciledHead(
          observed: document, head, remoteHeadNodeId: remote.currentNodeId,
          body: remote.body, remotePointerRevision: pointerRevision)
      else { continue }

      if recorded.draftRevision != document.draftRevision {
        emit(.documentChanged(localId: localId))
      }

      if case .diverged(let local, let remoteHead) = resolution {
        emit(.diverged(localId: localId, local: local, remote: remoteHead))
        emit(.syncStateChanged(localId: localId, state: .diverged))
      } else if recorded.syncState != document.syncState {
        emit(.syncStateChanged(localId: localId, state: recorded.syncState))
      }
      // The tail has to be able to drain, or the document can never become idle
      // and a deferred adoption never happens.
      if let barrier = document.queueBlockedReason, recorded.queueBlockedReason == nil {
        logger.info(
          "released the \(barrier, privacy: .public) barrier on \(localId, privacy: .public) after reconciling"
        )
        requestDrain()
      }
      return
    }
  }

  /// Reconcile documents left holding a provisional barrier, or left unsettled
  /// with an empty queue.
  ///
  /// The barrier and the job's deletion commit together, and the reconciliation
  /// that owns the barrier runs afterwards. A crash in that window leaves a
  /// barrier nobody will ever clear — `drainPass` skips blocked documents, so
  /// nothing else would look at it again. `start()` calls this; the app can too,
  /// after a forced relaunch.
  public func reconcileAbandonedBarriers() async {
    guard let generation = await beginDirectCall() else { return }
    defer { endDirectCall() }
    await reconcileAbandonedBarriers(generation: generation)
  }

  private func sweepBarriers(failures: Int) {
    guard isRunning, !isQuiescing else { return }
    let generation = lifecycle
    let previous = barrierSweep
    previous?.cancel()
    barrierSweep = Task { [weak self] in
      await previous?.value
      var failures = failures
      while !Task.isCancelled {
        if failures > 0 {
          try? await Task.sleep(for: .seconds(outboxBackoff(attempts: failures)))
        }
        guard !Task.isCancelled, let self,
          await !self.reconcileAbandonedBarriers(generation: generation)
        else { return }
        failures += 1
      }
    }
  }

  @discardableResult
  private func reconcileAbandonedBarriers(generation: Int) async -> Bool {
    guard
      (try? await store.restoreAbandonedResolutions(except: exclusiveQueues)) != nil,
      let blocked = try? await store.documentsNeedingReconciliation()
    else { return false }
    var reconciled = true
    for localId in blocked {
      guard isCurrent(generation) else { return true }
      logger.info(
        "reconciling \(localId, privacy: .public), left blocked by an unfinished transition")
      do {
        try await reconcileHead(localId: localId, generation: generation)
      } catch {
        storeFailed(error, while: "reconciling the abandoned barrier on \(localId)")
        reconciled = false
      }
    }
    return reconciled
  }

  // MARK: - Outbox drain

  /// Ask for a drain. Coalesced: a burst of keystrokes produces one pass.
  public func requestDrain() {
    drainRequested = true
    guard isRunning, !isQuiescing else { return }
    _ = ensureDrainTask()
  }

  private func ensureDrainTask() -> Task<Void, Never> {
    if let existing = drainTask { return existing }
    let task = Task { [weak self] in
      guard let self else { return }
      await self.drainLoop()
    }
    drainTask = task
    return task
  }

  /// Drain everything and return when the queue is empty or stuck. Joins the
  /// running drain instead of starting another, and waits for a login or a stop
  /// to end first. Does nothing on a stopped engine. Used by the tests.
  public func drainNow() async {
    guard !isStopped else { return }
    let generation = lifecycle
    while isQuiescing { await waitForSignal() }
    guard isCurrent(generation), !isStopped else { return }
    drainRequested = true
    await ensureDrainTask().value
  }

  private func drainLoop() async {
    defer {
      drainTask = nil
      scheduleBackoffWake()
    }
    while drainRequested, !Task.isCancelled {
      drainRequested = false
      await drainPass()
    }
  }

  /// Round-robin: at most one eligible head job per document per pass, repeated
  /// while any document made progress. A document under continuous editing would
  /// otherwise keep the loop inside one document and starve every document behind
  /// it. FIFO is preserved within a document because only its head is ever sent.
  private func drainPass() async {
    // Documents touched this pass, and those that asked to settle. Their sync
    // state is settled at the end: the loop stops as soon as the queue is empty,
    // so a document whose LAST job just succeeded would otherwise never be
    // re-examined and would sit on `syncing` forever.
    var touched = settleRequests
    settleRequests = []
    while true {
      if Task.isCancelled { return }
      let documents: [String]
      do {
        documents = try await store.documentsWithPendingJobs()
      } catch {
        storeFailed(error, while: "listing documents with queued work")
        return
      }
      guard !documents.isEmpty else { break }

      var progressed = false
      // `documentsWithPendingJobs` already excludes blocked documents in SQL, so
      // the barrier survives a stop, a relaunch and a new lifecycle.
      for localId in documents {
        if Task.isCancelled { return }
        touched.insert(localId)
        if await drainOneJob(localId: localId) { progressed = true }
      }
      guard progressed else { break }
    }

    for localId in touched {
      if Task.isCancelled { return }
      await settleWhenQueueIsEmpty(localId: localId)
    }
  }

  /// Wake once when the earliest backed-off job becomes eligible.
  ///
  /// Retry-until-acknowledged has to survive a relaunch: the in-memory retry task
  /// dies with the process and `nextJob` refuses a future `nextAttemptAt`, so
  /// without this a queue that failed before a quit would sit there until some
  /// unrelated edit happened to request a drain.
  private func scheduleBackoffWake() {
    backoffWake?.cancel()
    backoffWake = nil
    guard isRunning, !isQuiescing else { return }
    let generation = lifecycle
    backoffWake = Task { [weak self] in
      guard let delay = await self?.nextBackoff(generation: generation) else { return }
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled else { return }
      await self?.endBackoffWake(generation: generation)
    }
  }

  private static let maxNodeRowBytes = 950_000

  /// How many wakes have actually been armed. A spin shows up here as an
  /// unbounded count where the design allows at most one per backed-off head.
  private(set) var armedBackoffWakes = 0

  private func nextBackoff(generation: Int) async -> Double? {
    guard let earliest = (try? await store.earliestNextAttempt()) ?? nil,
      isCurrent(generation), !Task.isCancelled
    else { return nil }
    armedBackoffWakes += 1
    return max((earliest - Date().timeIntervalSince1970 * 1000) / 1000, 0)
  }

  private func endBackoffWake(generation: Int) {
    guard isCurrent(generation), !Task.isCancelled else { return }
    backoffWake = nil
    requestDrain()
  }

  /// A local-store failure during a drain is not "nothing to send" — it means the
  /// mirror is unreadable, and sync would otherwise sit silently idle forever.
  /// True when this task still belongs to the current lifecycle. Checked after
  /// every external await and before every store write.
  private func isCurrent(_ generation: Int) -> Bool { generation == lifecycle }

  private func requireCurrent(_ generation: Int) throws {
    guard isCurrent(generation) else { throw CancellationError() }
  }

  private func storeFailed(_ error: any Error, while action: String) {
    logger.error(
      "local store failed while \(action, privacy: .public): \(String(describing: error), privacy: .public)"
    )
  }

  private enum JobOutcome {
    /// Delete the job and continue with the next one.
    case completed
    /// Delete the job AND hold this document's queue until a conflict is
    /// resolved or a reconciliation releases it. Everything behind the job
    /// belongs to the branch under dispute; sending it would push the server
    /// back to the branch the user is still deciding about.
    /// `reconcile` runs AFTER the job is gone and the barrier is written. The
    /// queue has to be empty for `reconcileHead` to adopt rather than defer, and
    /// while the job is still queued it counts as pending work.
    case completedAndBlock(reason: QueueBlockReason, reconcile: Bool = false)
    /// Keep the job and try it again after a backoff. NOT a failure: the server
    /// answered, it simply wrote nothing, and the next attempt carries the
    /// baseline this one just learned.
    case retryAfterBackoff(reason: String)
    /// The server refused this commit's parent. The node landed anyway, so the
    /// two heads are branches the user has to choose between: one transaction
    /// records the synced node, the deletion, the remote head, the revision and
    /// a DURABLE divergence barrier.
    case divergedCommit(nodeId: String, remoteHeadNodeId: String, remotePointerRevision: Double?)
    /// Leave the job queued and stop.
    case stop
  }

  /// Send this document's queue in order, stopping at the first job that cannot
  /// complete. Retry-until-acknowledged: the head of the queue is re-sent with
  /// the same `clientMutationId` until the server answers, because the server
  /// remembers exactly one and a pipelined replay would be answered `diverged`.
  /// Send at most ONE eligible head job for this document. Returns true when the
  /// queue moved, so the round-robin pass knows whether to go again.
  ///
  /// Retry-until-acknowledged: the head of the queue is re-sent with the same
  /// `clientMutationId` until the server answers, because the server remembers
  /// exactly one and a pipelined replay would be answered `diverged`.
  @discardableResult
  func drainOneJob(localId: String) async -> Bool {
    guard !exclusiveQueues.contains(localId) else { return false }
    sending.insert(localId)
    defer {
      sending.remove(localId)
      signal()
    }
    let generation = lifecycle
    let job: OutboxJob?
    let document: DocumentRecord?
    do {
      job = try await store.nextJob(documentLocalId: localId)
      document = try await store.document(localId: localId)
    } catch {
      storeFailed(error, while: "reading the queue for \(localId)")
      return false
    }
    guard isCurrent(generation) else { return false }
    guard let document else {
      do {
        return try await store.deleteOrphanedJobs(documentLocalId: localId)
      } catch {
        storeFailed(error, while: "deleting the queue of the removed \(localId)")
        return false
      }
    }
    // The pass listed this document earlier. A conflict can have been recorded
    // since, and its queue belongs to the branch the user has yet to choose.
    guard document.queueBlockedReason == nil else { return false }
    guard let job, let jobId = job.id else {
      do {
        return try await skipRefusedText(localId: localId, generation: generation)
      } catch {
        storeFailed(error, while: "skipping refused text in \(localId)")
        return false
      }
    }

    // A row that cannot be decoded, or that is missing a field its kind needs,
    // is NOT sent with guessed defaults: an empty `nodeId` and `patch` pass the
    // server's validators and can move `currentNodeId` to "". It is parked.
    let payload: OutboxPayload
    do {
      payload = try OutboxPayload.decode(job.payload)
      try payload.validate(for: job.kind, baseHeadNodeId: job.baseHeadNodeId)
    } catch {
      await parkUnsendableJob(
        job: job, jobId: jobId, reason: String(describing: error), generation: generation)
      return false
    }

    do {
      let outcome = try await send(
        job, payload: payload, document: document, generation: generation)
      guard isCurrent(generation) else { return false }
      switch outcome {
      case .completed:
        try await store.completeJob(id: jobId)
        return true
      case .completedAndBlock(let reason, let reconcile):
        // One transaction: the job goes and the barrier lands together.
        try await store.completeJobAndBlockQueue(
          id: jobId, documentLocalId: localId, reason: reason.rawValue)
        guard reconcile else { return true }
        await reconcileHeldQueue(localId: localId, generation: generation)
        return true
      case .divergedCommit(let nodeId, let remoteHeadNodeId, let remotePointerRevision):
        guard
          try await store.recordCommitDivergence(
            documentLocalId: localId, jobId: jobId, syncedNodeId: nodeId,
            remoteHeadNodeId: remoteHeadNodeId, remotePointerRevision: remotePointerRevision)
        else {
          try await store.completeJobAndBlockQueue(
            id: jobId, documentLocalId: localId, reason: QueueBlockReason.commitRejected.rawValue)
          await reconcileHeldQueue(localId: localId, generation: generation)
          return true
        }
        emit(
          .diverged(
            localId: localId, local: document.localHeadNodeId, remote: remoteHeadNodeId))
        emit(.syncStateChanged(localId: localId, state: .diverged))
        return true
      case .retryAfterBackoff(let reason):
        let delay = outboxBackoff(attempts: job.attempts + 1)
        logger.info(
          "outbox job \(jobId) will be retried in \(delay)s: \(reason, privacy: .public)")
        try await store.deferJob(id: jobId, retryAfter: delay)
        scheduleRetry(jobId: jobId, after: delay, generation: generation)
        return false
      case .stop:
        return false
      }
    } catch {
      guard isCurrent(generation) else { return false }
      await handleSendFailure(job: job, jobId: jobId, error: error, generation: generation)
      return (error as? ServerRefusal)?.code == .tooLarge
    }
  }

  private func reconcileHeldQueue(localId: String, generation: Int) async {
    do {
      try await reconcileHead(localId: localId, generation: generation)
    } catch {
      storeFailed(error, while: "reconciling \(localId) after its queue was held")
      sweepBarriers(failures: 1)
    }
  }

  private func skipRefusedText(localId: String, generation: Int) async throws -> Bool {
    let queued = try await store.pendingJobs(documentLocalId: localId)
    guard let refused = queued.first,
      refused.lastError?.hasPrefix("\(ServerRefusal.Code.tooLarge.rawValue):") == true,
      let document = try await store.document(localId: localId)
    else { return false }
    let rewritten: (queue: [OutboxJob], reparented: [DocNodeRecord])?
    switch refused.kind {
    case .commitEdit, .appendNode:
      rewritten = try await skippingNode(refused, in: queued, document: document)
    case .pointerMove:
      rewritten = skippingPointerMove(in: queued).map { ($0, []) }
    case .draftSave:
      let isSuperseded = queued.dropFirst().contains {
        [.draftSave, .commitEdit, .pointerMove].contains($0.kind)
      }
      rewritten = isSuperseded ? (Array(queued.dropFirst()), []) : nil
    default:
      return false
    }
    guard let (queue, reparented) = rewritten ?? movingIndependentJobsAhead(in: queued).map({ ($0, []) }),
      isCurrent(generation),
      try await store.rewriteRefusedQueue(
        documentLocalId: localId, observedQueue: queued, queue: queue, reparented: reparented)
    else { return false }
    emit(.documentChanged(localId: localId))
    return true
  }

  private func movingIndependentJobsAhead(in queued: [OutboxJob]) -> [OutboxJob]? {
    let independent = queued.filter {
      ($0.kind == .rename || $0.kind == .remove) && $0.lastError == nil
    }
    guard !independent.isEmpty else { return nil }
    return independent + queued.filter { job in !independent.contains { $0.id == job.id } }
  }

  private func skippingPointerMove(in queued: [OutboxJob]) -> [OutboxJob]? {
    let rest = Array(queued.dropFirst())
    guard let index = rest.firstIndex(where: { $0.kind == .commitEdit || $0.kind == .pointerMove })
    else { return nil }
    var next = [rest[index]]
    if rest[index].kind == .commitEdit {
      let commit = rest[index]
      guard let payload = try? OutboxPayload.decode(commit.payload) else { return nil }
      next[0].kind = .appendNode
      next[0].baseHeadNodeId = nil
      next.append(
        OutboxJob(
          documentLocalId: commit.documentLocalId, kind: .pointerMove, clientMutationId: ulid(),
          baseHeadNodeId: payload.nodeId,
          payload: OutboxPayload(
            title: payload.title, nodeId: payload.nodeId,
            createdAt: payload.createdAt ?? commit.createdAt, markdown: payload.markdown,
            wordCount: payload.wordCount
          ).encoded,
          createdAt: commit.createdAt))
    }
    return rest[..<index].filter { $0.kind != .draftSave } + next + rest[(index + 1)...]
  }

  private func skippingNode(
    _ refused: OutboxJob, in queued: [OutboxJob], document: DocumentRecord
  ) async throws -> (queue: [OutboxJob], reparented: [DocNodeRecord])? {
    let localId = document.localId
    let refusal = try OutboxPayload.decode(refused.payload)
    guard let refusedId = refusal.nodeId, let parentId = refusal.parentNodeId,
      document.localHeadNodeId != refusedId
    else { return nil }

    let parentText = try await store.materializedMarkdown(
      documentLocalId: localId, nodeId: parentId)
    var records = Dictionary(
      uniqueKeysWithValues: try await store.nodes(documentLocalId: localId).map { ($0.nodeId, $0) })
    let nodesById = records.mapValues(\.docNode)
    var queue: [OutboxJob] = []
    var reparented: [DocNodeRecord] = []
    for var job in queued.dropFirst() {
      guard var payload = try? OutboxPayload.decode(job.payload) else {
        queue.append(job)
        continue
      }
      switch job.kind {
      case .commitEdit, .appendNode:
        guard payload.parentNodeId == refusedId, let nodeId = payload.nodeId,
          let text = payload.markdown, var record = records[nodeId]
        else { break }
        let patch = computePatch(parentText, text)
        let writing = try materializeWriting(nodeId, nodesById)
        let derived = try materializeWriting(parentId, nodesById)
          .mapped(through: patch, into: JSString(text))
        payload.parentNodeId = parentId
        payload.patch = patch.encoded
        if writing != derived { payload.writing = writing.encoded }
        if job.kind == .commitEdit { job.baseHeadNodeId = parentId }
        record.parentNodeId = parentId
        record.patch = patch.encoded
        record.writing = payload.writing
        records[nodeId] = record
        reparented.append(record)
      case .pointerMove where payload.nodeId == refusedId:
        payload.nodeId = parentId
        payload.markdown = parentText
        payload.wordCount = plainTextWordCount(parentText)
        payload.title = nil
        job.baseHeadNodeId = parentId
      case .draftSave where job.baseHeadNodeId == refusedId:
        continue
      default:
        break
      }
      job.payload = payload.encoded
      queue.append(job)
    }

    return (queue, reparented)
  }

  /// Park a job that can never succeed.
  ///
  /// Deleting it would destroy work; retrying it forever would block everything
  /// behind it. It goes into a terminal failed state with the reason recorded,
  /// and the UI is told so it can offer an export.
  private func parkUnsendableJob(
    job: OutboxJob, jobId: Int64, reason: String, generation: Int
  ) async {
    logger.error(
      "outbox job \(jobId) is unsendable and has been parked: \(reason, privacy: .public)")
    do {
      try await store.parkJob(id: jobId, reason: reason)
    } catch {
      storeFailed(error, while: "parking job \(jobId)")
    }
    guard isCurrent(generation) else { return }
    emit(.jobUnsendable(localId: job.documentLocalId, reason: reason))
    emit(.syncStateChanged(localId: job.documentLocalId, state: .failed))
  }

  /// Hold this document's queue and wait for any in-flight send to finish.
  ///
  /// A queue rewrite must not race the row currently being sent: the send would
  /// come back and delete a row the rewrite had already replaced. Always pair it
  /// with `endExclusiveQueue`; after a crash the next sweep does that part.
  ///
  /// Not a `with…` closure on purpose: the work happens on the session actor, and
  /// handing an actor-isolated closure to this actor is not something Swift 6
  /// will let us do safely.
  public func beginExclusiveQueue(localId: String) async throws {
    exclusiveQueues.insert(localId)
    do {
      try await store.setQueueBlocked(
        documentLocalId: localId, reason: QueueBlockReason.resolving.rawValue)
    } catch {
      exclusiveQueues.remove(localId)
      throw error
    }
    // Only this document's own request. A request without a connection stays open
    // until the network returns, and another document's must not hold this one.
    while sending.contains(localId) { await waitForSignal() }
  }

  public func endExclusiveQueue(localId: String) async {
    exclusiveQueues.remove(localId)
    settleRequests.insert(localId)
    do {
      _ = try await store.restoreAbandonedResolutions(except: exclusiveQueues)
    } catch {
      storeFailed(error, while: "restoring the queue of \(localId)")
    }
    sweepBarriers(failures: 0)
  }

  /// The queue for this document drained. Reconcile BEFORE claiming `synced`: an
  /// adoption deferred earlier because work was pending has nothing else that
  /// would ever retry it, so the remote head could stay unapplied indefinitely.
  private func settleWhenQueueIsEmpty(localId: String) async {
    let generation = lifecycle
    do {
      guard let document = try await store.document(localId: localId),
        [.pending, .syncing, .failed].contains(document.syncState),
        try await store.pendingJobs(documentLocalId: localId).isEmpty
      else { return }
      try await reconcileHead(localId: localId, generation: generation)
      guard isCurrent(generation),
        try await store.markSyncedIfSettled(documentLocalId: localId)
      else { return }
      emit(.syncStateChanged(localId: localId, state: .synced))
    } catch {
      storeFailed(error, while: "settling the sync state for \(localId)")
      guard isCurrent(generation) else { return }
      settleRequests.insert(localId)
      sweepBarriers(failures: 1)
    }
  }

  private func send(
    _ job: OutboxJob, payload: OutboxPayload, document: DocumentRecord, generation: Int
  ) async throws -> JobOutcome {
    switch job.kind {
    case .createDocument:
      // A retry that already has a Convex id finishes the adoption rather than
      // asking the server again. If the first answer was lost before this id was
      // stored, `document.localId` is the stable server idempotency key.
      if let convexId = document.convexId {
        try await finishCreate(
          document: document, convexId: convexId,
          serverRootNodeId: document.remoteHeadNodeId ?? document.localHeadNodeId)
        return .completed
      }
      let response = try await transport.createDocument(
        title: payload.title ?? document.title,
        documentUuid: document.localId)
      try requireCurrent(generation)
      try await finishCreate(
        document: document, convexId: response.documentId,
        serverRootNodeId: response.rootNodeId)
      return .completed

    case .commitEdit:
      guard let convexId = document.convexId else { return .stop }
      let request = commitRequest(convexId: convexId, job: job, payload: payload, document: document)

      let remote = try await transport.getDocument(documentId: convexId)
      try requireCurrent(generation)
      if let remote, remote.currentNodeId == request.expectedHeadNodeId {
        try await keepUnseenText(of: remote, replacedBy: request.markdown, document: document)
      }
      sentBodies[document.localId, default: []].insert(request.markdown.hashValue)
      let outcome = try await transport.commitEdit(request).outcome
      try requireCurrent(generation)
      switch outcome {
      case .committed(let headNodeId, let updatedAt, let pointerRevision):
        try await store.markNodesSynced(
          documentLocalId: document.localId, nodeIds: [request.nodeId])
        // A commit the server already had is answered with the server's current
        // time, and the text there can be newer than ours by then.
        let landedNow =
          remote?.currentNodeId != request.nodeId
          && pointerRevision == (document.remotePointerRevision ?? 0) + 1
        sentBodies[document.localId] = [request.markdown.hashValue]
        try await store.setSyncState(
          documentLocalId: document.localId, .syncing, remoteHeadNodeId: headNodeId,
          remoteUpdatedAt: updatedAt, remotePointerRevision: pointerRevision,
          divergedRemoteHeadNodeId: .some(nil), serverHoldsOurText: landedNow)
        return .completed

      case .diverged(let remoteHeadNodeId, let remotePointerRevision):
        guard !remoteHeadNodeId.isEmpty else {
          throw RemoteCallError(
            code: nil, message: "documents.commitEdit reported a conflict without the other head.")
        }
        // The ancestry has to be local before anything is decided, and pulling
        // it is safe with the job still queued.
        try await pullNodes(
          reaching: remoteHeadNodeId, localId: document.localId, convexId: convexId,
          generation: generation)
        try requireCurrent(generation)
        guard remoteHeadNodeId != document.localHeadNodeId else {
          // The server's head is where we already are — nothing is contended.
          // `markNodesSynced` still has to happen: the node did land.
          try await store.markNodesSynced(
            documentLocalId: document.localId, nodeIds: [request.nodeId])
          return .completedAndBlock(reason: .commitRejected, reconcile: true)
        }
        let nodesById = indexNodes(
          try await store.nodes(documentLocalId: document.localId).map(\.docNode))
        if isAncestor(request.nodeId, of: remoteHeadNodeId, in: nodesById) {
          try await store.markNodesSynced(
            documentLocalId: document.localId, nodeIds: [request.nodeId])
          return .completedAndBlock(reason: .commitRejected, reconcile: true)
        }
        // A DURABLE divergence, decided here rather than by the generic
        // reconciliation. `commitEdit` inserts the node whatever the head check
        // says and does not move the pointer, so what the server is telling us
        // is "your branch and mine are both real". Handing that to the ancestry
        // rules instead reads a remote head that happens to sit ABOVE ours as
        // "the server has not seen our nodes yet", releases the barrier, and
        // strands the committed node with a `pending` badge and no resolver.
        return .divergedCommit(
          nodeId: request.nodeId, remoteHeadNodeId: remoteHeadNodeId,
          remotePointerRevision: remotePointerRevision)
      }

    case .appendNode:
      // A commit whose branch lost a divergence: keep the text, leave the
      // pointer alone. `docNodes.append` is idempotent on (documentId, nodeId).
      guard let convexId = document.convexId else { return .stop }
      let request = commitRequest(convexId: convexId, job: job, payload: payload, document: document)
      guard request.patch.utf8.count + (request.snapshot?.utf8.count ?? 0) <= Self.maxNodeRowBytes
      else {
        throw ServerRefusal(code: .tooLarge, message: "This step is too large to sync.")
      }
      try await transport.appendNode(documentId: convexId, node: request)
      try requireCurrent(generation)
      try await store.markNodesSynced(
        documentLocalId: document.localId, nodeIds: [request.nodeId])
      return .completed

    case .pointerMove:
      guard let convexId = document.convexId, let nodeId = payload.nodeId else { return .completed }
      let markdown = payload.markdown ?? ""
      let expectedRevision = document.remotePointerRevision ?? 0
      let remote = try await transport.getDocument(documentId: convexId)
      try requireCurrent(generation)
      if let remote, remote.pointerRevision == expectedRevision {
        try await keepUnseenText(of: remote, replacedBy: markdown, document: document)
      }
      try requireCurrent(generation)
      sentBodies[document.localId, default: []].insert(markdown.hashValue)
      // The EVENT time, not now(): a retry of an old offline undo must not win
      // the server's last-write-wins check against a newer pointer move.
      let response = try await transport.updateCurrentNodeId(
        documentId: convexId, currentNodeId: nodeId,
        markdown: markdown,
        wordCount: payload.wordCount ?? 0,
        updatedAt: payload.createdAt ?? job.createdAt,
        // Read at DRAIN time, not captured when the job was enqueued: earlier
        // jobs in this document's FIFO queue legitimately bump the revision, and
        // sending the enqueue-time value would make our own commit reject our
        // own undo.
        expectedPointerRevision: expectedRevision,
        title: payload.title,
        // An earlier send can land and lose its reply. The server knows the move
        // by this id and gives the same answer again.
        clientMutationId: job.clientMutationId)
      try requireCurrent(generation)
      guard response.applied else {
        // Deliberately do NOT record the response's revision here. `reconcileHead`
        // compares the freshly fetched revision against the one still on the
        // row; storing it first turns "newer" into "equal" and a remote undo
        // reads as server lag.
        // The head that won is in the response. Acknowledging without looking
        // would leave local and remote heads apart under a `synced` badge.
        logger.info(
          "pointer move rejected for \(document.localId, privacy: .public); server head is \(response.currentNodeId, privacy: .public)"
        )
        return .completedAndBlock(reason: .pointerMoveRejected, reconcile: true)
      }
      sentBodies[document.localId] = [markdown.hashValue]
      try await store.setSyncState(
        documentLocalId: document.localId, nil,
        remoteHeadNodeId: response.currentNodeId, remoteUpdatedAt: response.updatedAt,
        remotePointerRevision: response.pointerRevision, serverHoldsOurText: true)
      return .completed

    case .draftSave:
      guard let convexId = document.convexId else { return .stop }
      let markdown = payload.markdown ?? document.displayMarkdown
      var expectedUpdatedAt = document.remoteUpdatedAt ?? document.updatedAt
      if expectedUpdatedAt > (document.serverBodySeenAt ?? -1),
        let remote = try await transport.getDocument(documentId: convexId),
        remote.currentNodeId == job.baseHeadNodeId
      {
        try requireCurrent(generation)
        if remote.currentNodeId == document.localHeadNodeId,
          (markdown as NSString).isEqual(to: document.markdown),
          try await holdsUnseenText(remote, replacedBy: markdown, document: document)
        {
          return .completedAndBlock(reason: .draftHeadMoved, reconcile: true)
        }
        try await keepUnseenText(of: remote, replacedBy: markdown, document: document)
        expectedUpdatedAt = remote.updatedAt
      }
      try requireCurrent(generation)
      sentBodies[document.localId, default: []].insert(markdown.hashValue)
      let response = try await transport.updateMarkdown(
        documentId: convexId, markdown: markdown,
        wordCount: payload.wordCount ?? document.wordCount,
        expectedUpdatedAt: expectedUpdatedAt,
        expectedHeadNodeId: job.baseHeadNodeId,
        title: payload.title)
      try requireCurrent(generation)
      guard !response.headMoved else {
        // This draft belongs to a branch that is no longer the head. Writing it
        // would leave `documents.markdown` detached from `currentNodeId`, and
        // retrying would do it again — so drop it and reconcile. No text is
        // lost: the draft row stays local and the next commit carries it.
        return .completedAndBlock(reason: .draftHeadMoved, reconcile: true)
      }
      // The refreshed baseline goes in either way — it is what the next CAS
      // uses — but on a stale answer it does not acknowledge the text.
      try await store.setSyncState(
        documentLocalId: document.localId, nil,
        remoteUpdatedAt: response.updatedAt, serverHoldsOurText: !response.stale)
      guard !response.stale else {
        // `stale` with the head unmoved means the server wrote NOTHING: some
        // other write bumped `updatedAt` and this CAS lost. Deleting the job
        // here was treating "rejected" as "accepted", and the queue could then
        // settle to `synced` with the final draft existing only in SQLite.
        return .retryAfterBackoff(reason: "draft CAS lost; baseline refreshed")
      }
      sentBodies[document.localId] = [markdown.hashValue]
      if try await store.acknowledgeEditorIngress(
        documentLocalId: document.localId,
        markdown: markdown,
        title: payload.title)
      {
        emit(.documentChanged(localId: document.localId))
      }
      return .completed

    case .rename:
      guard let convexId = document.convexId else { return .stop }
      try await transport.rename(documentId: convexId, title: payload.title ?? document.title)
      return .completed

    case .remove:
      guard let convexId = document.convexId else { return .completed }
      do {
        try await transport.remove(documentId: convexId)
      } catch let refusal as ServerRefusal where refusal.code == .notFound {
        // A delete response can be lost after the server commits. Replaying it
        // then returns not_found, which proves the requested final state.
      }
      try requireCurrent(generation)
      try await store.deleteDocumentRow(localId: document.localId)
      return .completed

    case .writingStats:
      guard let date = payload.date, let words = payload.words else { return .completed }
      try await transport.recordWritingStat(date: date, words: words)
      try requireCurrent(generation)
      try await store.markWritingStatsClean(dates: [date])
      return .completed
    }
  }

  private func holdsUnseenText(
    _ remote: RemoteDocument, replacedBy markdown: String, document: DocumentRecord
  ) async throws -> Bool {
    guard remote.updatedAt > (document.serverBodySeenAt ?? -1),
      !(remote.markdown as NSString).isEqual(to: markdown),
      sentBodies[document.localId]?.contains(remote.markdown.hashValue) != true
    else { return false }
    let head = try await store.materializedMarkdown(
      documentLocalId: document.localId, nodeId: remote.currentNodeId)
    return !(remote.markdown as NSString).isEqual(to: head)
  }

  private func keepUnseenText(
    of remote: RemoteDocument, replacedBy markdown: String, document: DocumentRecord
  ) async throws {
    guard try await holdsUnseenText(remote, replacedBy: markdown, document: document) else { return }
    try await store.keepReplacedServerText(
      documentLocalId: document.localId, text: remote.markdown, headNodeId: remote.currentNodeId)
    emit(.documentChanged(localId: document.localId))
  }

  private func commitRequest(
    convexId: String, job: OutboxJob, payload: OutboxPayload, document: DocumentRecord
  ) -> CommitEditRequest {
    CommitEditRequest(
      documentId: convexId,
      nodeId: payload.nodeId ?? "",
      parentNodeId: payload.parentNodeId,
      patch: payload.patch ?? "",
      snapshot: payload.snapshot,
      selection: payload.selection,
      origin: payload.origin ?? origin,
      createdAt: payload.createdAt ?? job.createdAt,
      markdown: payload.markdown ?? document.markdown,
      wordCount: payload.wordCount ?? document.wordCount,
      title: payload.title,
      // Validated before we got here: a commit whose base head we had to guess
      // is a commit onto the wrong parent.
      expectedHeadNodeId: job.baseHeadNodeId ?? "",
      clientMutationId: job.clientMutationId,
      writing: payload.writing)
  }

  /// Everything an accepted `documents.create` implies, in one store
  /// transaction, including rewriting the parent inside every queued commit's
  /// encoded payload.
  private func finishCreate(
    document: DocumentRecord, convexId: String, serverRootNodeId: String
  ) async throws {
    try await store.finishOfflineCreate(
      documentLocalId: document.localId, convexId: convexId,
      serverRootNodeId: serverRootNodeId,
      rewritePayloadNodeIds: { raw, oldRoot, newRoot in
        // EVERY node-id reference, not just the parent: a queued pointer move
        // targets `nodeId`, and the server does not check that a pointer target
        // exists, so sending the deleted local root silently corrupts the head.
        guard var payload = try? OutboxPayload.decode(raw) else { return raw }
        var changed = false
        if payload.parentNodeId == oldRoot {
          payload.parentNodeId = newRoot
          changed = true
        }
        if payload.nodeId == oldRoot {
          payload.nodeId = newRoot
          changed = true
        }
        return changed ? payload.encoded : raw
      })
    guard openDocumentIds.contains(document.localId) else { return }
    endNodeSubscription(localId: document.localId)
    subscribeToNodes(localId: document.localId)
  }

  private func handleSendFailure(
    job: OutboxJob, jobId: Int64, error: any Error, generation: Int
  ) async {
    let attempts = job.attempts + 1
    let description = String(describing: error)
    let refusal = error as? ServerRefusal

    // A refusal the server decides deterministically will be decided the same
    // way forever. Retrying it blocks everything behind it in this document's
    // queue; deleting it would destroy the text. It is parked, with the reason.
    if let refusal, refusal.isTerminal {
      await parkUnsendableJob(
        job: job, jobId: jobId, reason: "\(refusal.code.rawValue): \(refusal.message)",
        generation: generation)
      return
    }

    // A Clerk token lives 60 seconds and can expire between two jobs of a long
    // drain. Force a re-auth before backing off, or the retry fails identically.
    // The CODE is the authority; the substring match is the fallback for plain
    // errors, which carry no structured data at all.
    if refusal?.code == .unauthenticated
      || (refusal == nil
        && (description.localizedCaseInsensitiveContains("unauthenticated")
          || description.localizedCaseInsensitiveContains("auth")))
    {
      // Sockets down first: this is the one path that replaces the bridge.
      await reauthenticateQuiesced(generation: generation)
    }
    guard isCurrent(generation) else { return }

    let delay = outboxBackoff(attempts: attempts)
    do {
      try await store.failJob(id: jobId, error: description, retryAfter: delay)
    } catch {
      storeFailed(error, while: "recording the failure of job \(jobId)")
    }
    guard isCurrent(generation) else { return }
    emit(.syncStateChanged(localId: job.documentLocalId, state: .failed))
    logger.error("outbox job \(jobId) failed (attempt \(attempts)): \(description, privacy: .public)")

    // Wake the loop when the backoff elapses instead of waiting for a keystroke.
    scheduleRetry(jobId: jobId, after: delay, generation: generation)
  }

  private func scheduleRetry(jobId: Int64, after delay: Double, generation: Int) {
    guard isCurrent(generation), !Task.isCancelled else { return }
    retryTasks[jobId]?.cancel()
    retryTasks[jobId] = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled else { return }
      await self?.finishRetryWait(jobId: jobId, generation: generation)
    }
  }

  private func finishRetryWait(jobId: Int64, generation: Int) {
    guard isCurrent(generation), !Task.isCancelled else { return }
    retryTasks[jobId] = nil
    requestDrain()
  }
}
