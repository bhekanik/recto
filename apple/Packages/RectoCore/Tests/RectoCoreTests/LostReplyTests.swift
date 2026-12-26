import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("a lost reply followed by a web edit")
struct LostReplyTests {
  @Test("is an accepted commit, and a queued undo does not overwrite the web edit",
    arguments: [false, true])
  func fastForwards(undoQueued: Bool) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "lost-reply")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()

    await server.inject([.dropAcknowledgement])
    try await session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    await mac.sync.drainNow()
    let sent = try #require(await session.currentState?.head)
    #expect(await server.documents[seeded.documentId]?.currentNodeId == sent)
    if undoQueued { #expect(try await session.undo()) }
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: sent, markdown: "one mac web")

    let job = try #require(try await mac.store.pendingJobs(documentLocalId: localId).first?.id)
    try await mac.store.deferJob(id: job, retryAfter: -10)
    await mac.sync.drainNow()

    let local = try #require(try await mac.store.document(localId: localId))
    #expect(local.syncState == .synced)
    #expect(local.displayMarkdown == "one mac web")
    #expect(await server.documents[seeded.documentId]?.markdown == "one mac web")
    #expect(try await mac.store.pendingJobs(documentLocalId: localId).isEmpty)
  }

  @Test("does not stop the Mac when the app saved the text", arguments: [false, true])
  func savedByTheEditor(relaunched: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    let sent = try await mac.type("one mac", structural: true)
    await mac.harness.sync.drainNow()
    #expect(await mac.server.documents[mac.documentId]?.currentNodeId == sent.head)
    _ = try await mac.server.commitFromOtherClient(
      documentId: mac.documentId, parentNodeId: sent.head, markdown: "one mac web")

    var harness = mac.harness
    if relaunched {
      for job in try await harness.store.pendingJobs(documentLocalId: mac.localId) {
        try await harness.store.completeJob(id: try #require(job.id))
      }
      #expect(try await mac.document().draftMarkdown == "one mac")
      harness = try Harness(directory: harness.directory, transport: mac.server, origin: "mac")
      #expect(try await harness.store.unsyncedWorkCount() == 0)
      await harness.sync.reconcileAbandonedBarriers()
    } else {
      let job = try #require(
        try await harness.store.pendingJobs(documentLocalId: mac.localId).first?.id)
      try await harness.store.deferJob(id: job, retryAfter: -10)
      await harness.sync.drainNow()
    }

    let local = try #require(try await harness.store.document(localId: mac.localId))
    #expect(local.displayMarkdown == "one mac web")
    #expect(local.syncState == .synced)
  }

  @Test("of an undo keeps the moves queued behind it", arguments: [false, true])
  func undoLands(redo: Bool) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "lost-undo")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let two = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    #expect(try await session.undo())
    if redo {
      #expect(try await session.redo())
    } else {
      #expect(try await session.undo())
    }

    await server.inject([.dropAcknowledgement])
    await mac.sync.drainNow()
    #expect(await server.documents[seeded.documentId]?.currentNodeId == one)
    let job = try #require(try await mac.store.pendingJobs(documentLocalId: localId).first?.id)
    try await mac.store.deferJob(id: job, retryAfter: -10)
    await mac.sync.drainNow()

    let chosen = redo ? two : seeded.rootNodeId
    #expect(await server.documents[seeded.documentId]?.currentNodeId == chosen)
    let local = try #require(try await mac.store.document(localId: localId))
    #expect(local.localHeadNodeId == chosen)
    #expect(local.syncState == .synced)
  }

  @Test("does not claim the same undo made on the web")
  func webUndoIsNotOurs() async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "web-undo")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    #expect(try await session.undo())
    #expect(try await session.redo())

    let revision = try #require(await server.documents[seeded.documentId]?.pointerRevision)
    let web = try await server.updateCurrentNodeId(
      documentId: seeded.documentId, currentNodeId: one, markdown: "one", wordCount: 1,
      updatedAt: 0, expectedPointerRevision: revision)
    #expect(web.applied)
    _ = try await server.updateMarkdown(
      documentId: seeded.documentId, markdown: "one, and a web draft", wordCount: 5,
      expectedUpdatedAt: try #require(web.updatedAt), expectedHeadNodeId: one, title: nil)

    await mac.sync.drainNow()
    #expect(await server.documents[seeded.documentId]?.currentNodeId == one)
    #expect(await server.documents[seeded.documentId]?.markdown == "one, and a web draft")
  }

  /// Every case ends with the Mac on the head where the web typed a draft, with
  /// an older move to that head still queued. The draft must survive on the
  /// server and reach the Mac.
  @Test(
    "keeps a web draft on the head that a queued move points at",
    arguments: [QueuedMoves.undoRedo, .undoRedoAfterRefresh, .commitThenMove])
  func queuedMoveKeepsWebDraft(_ moves: QueuedMoves) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "same-head")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let two = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    func moveOnWeb(to nodeId: String, _ markdown: String) async throws -> Double {
      let revision = try #require(await server.documents[seeded.documentId]?.pointerRevision)
      let move = try await server.updateCurrentNodeId(
        documentId: seeded.documentId, currentNodeId: nodeId, markdown: markdown, wordCount: 1,
        updatedAt: 0, expectedPointerRevision: revision)
      #expect(move.applied)
      return try #require(move.updatedAt)
    }
    if moves == .commitThenMove { _ = try await moveOnWeb(to: one, "one") }

    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    if moves == .commitThenMove {
      try await session.applyLocalChange(markdown: "one, on the Mac", selection: nil, structural: true)
      #expect(try await session.navigate(to: two))
    } else {
      #expect(try await session.undo())
      #expect(try await session.redo())
      _ = try await moveOnWeb(to: one, "one")
    }

    let movedAt = try await moveOnWeb(to: two, "two")
    let draft = "two, and a web draft"
    let saved = try await server.updateMarkdown(
      documentId: seeded.documentId, markdown: draft, wordCount: 5,
      expectedUpdatedAt: movedAt, expectedHeadNodeId: two, title: nil)
    #expect(!saved.stale && !saved.headMoved)
    if moves == .undoRedoAfterRefresh {
      try await mac.sync.mirrorLibrary(await server.summaries())
    }

    await mac.sync.drainNow()
    #expect(await server.documents[seeded.documentId]?.markdown == draft)
    let local = try #require(try await mac.store.document(localId: localId))
    #expect(local.localHeadNodeId == two)
    #expect(local.displayMarkdown == draft)
    #expect(local.syncState == .synced)
    #expect(try await mac.store.pendingJobs(documentLocalId: localId).isEmpty)
  }

  @Test("a key typed before the editor shows the web's change keeps both texts", arguments: [false, true])
  func typedOverAnUnseenChange(webUndo: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try #require(await mac.session.currentState)
    let seenAt = try await mac.document().serverBodySeenAt
    if webUndo {
      let revision = try #require(await mac.server.documents[mac.documentId]?.pointerRevision)
      let move = try await mac.server.updateCurrentNodeId(
        documentId: mac.documentId, currentNodeId: mac.rootNodeId, markdown: "", wordCount: 0,
        updatedAt: 0, expectedPointerRevision: revision)
      #expect(move.applied)
    } else {
      _ = try await mac.server.commitFromOtherClient(
        documentId: mac.documentId, parentNodeId: shown.head, markdown: "one web")
    }
    let web = try #require(await mac.server.documents[mac.documentId])
    try await mac.harness.sync.reconcileHead(localId: mac.localId)
    let followed = try await mac.document()
    #expect(followed.localHeadNodeId == web.currentNodeId)

    try await mac.type("one!", shown: shown)
    #expect(try await mac.document().serverBodySeenAt == seenAt)
    #expect(await mac.session.currentState?.markdown == "one!")
    try await mac.session.flush()
    await mac.harness.sync.drainNow()

    let asked = try await mac.document()
    #expect(asked.syncState == .diverged)
    #expect(asked.displayMarkdown == "one!")
    #expect(asked.divergedRemoteHeadNodeId == web.currentNodeId)
    #expect(await mac.server.documents[mac.documentId]?.markdown == web.markdown)
  }

  @Test("a key typed and removed before the editor shows the web's change follows the web")
  func typedAndRemovedOverAnUnseenChange() async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try #require(await mac.session.currentState)
    let web = try await mac.server.commitFromOtherClient(
      documentId: mac.documentId, parentNodeId: shown.head, markdown: "one web")
    try await mac.harness.sync.reconcileHead(localId: mac.localId)

    try await mac.type("one!", shown: shown)
    try await mac.type("one")
    await mac.harness.sync.drainNow()

    let local = try await mac.document()
    #expect(local.localHeadNodeId == web)
    #expect(local.displayMarkdown == "one web")
    #expect(local.syncState == .synced)
  }

  enum QueuedMoves: CaseIterable {
    case undoRedo, undoRedoAfterRefresh, commitThenMove
  }
}

struct EditorMac {
  let server = InMemoryTransport()
  private(set) var harness: Harness
  private(set) var session: DocumentSession
  let clock = TestClock(start: Date().timeIntervalSince1970 * 1000)
  let localId: String
  let documentId: String
  let rootNodeId: String

  init(markdown: String) async throws {
    let seeded = await server.seedDocument(title: "editor")
    documentId = seeded.documentId
    rootNodeId = seeded.rootNodeId
    _ = try await server.commitFromOtherClient(
      documentId: documentId, parentNodeId: rootNodeId, markdown: markdown)
    harness = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await harness.store.saveSetting(key: RectoStore.deviceOriginKey, json: "mac", dirty: false)
    try await harness.sync.mirrorLibrary(await server.summaries())
    localId = try #require(try await harness.store.documents().first?.localId)
    session = DocumentSession(
      documentLocalId: localId, store: harness.store, sync: harness.sync, origin: "mac",
      now: clock.read, schedulesTimers: false)
    try await session.open()
  }

  mutating func relaunch() async throws {
    harness = try Harness(directory: harness.directory, transport: server, origin: "mac")
    await harness.sync.reconcileAbandonedBarriers()
    session = DocumentSession(
      documentLocalId: localId, store: harness.store, sync: harness.sync, origin: "mac",
      now: clock.read, schedulesTimers: false)
    try await session.open()
  }

  func document() async throws -> DocumentRecord {
    try #require(try await harness.store.document(localId: localId))
  }

  @discardableResult
  func type(_ markdown: String, structural: Bool = false, shown: DocumentState? = nil)
    async throws -> DocumentState
  {
    var state = shown
    if state == nil { state = try await settledState() }
    let key = try save(markdown, typedOn: try #require(state?.textRevision))
    try await process(markdown, structural: structural, key)
    return try await settledState()
  }

  typealias SavedKey = (generation: Int, receipt: UUID)

  func save(_ markdown: String, typedOn textRevision: Int?) throws -> SavedKey {
    let receipt = UUID()
    let generation = try harness.store.saveEditorIngressSynchronously(
      documentLocalId: localId, markdown: markdown, selection: nil, wordCount: 1,
      clientMutationId: ulid(), draftPayload: payload(markdown, title: nil),
      orderedReceipt: receipt, textRevision: textRevision)
    return (generation, receipt)
  }

  func process(_ markdown: String, structural: Bool, _ key: SavedKey) async throws {
    let (generation, receipt) = key
    try await session.applyPersistedLocalChange(
      markdown: markdown, selection: nil, structural: structural, generation: generation,
      preserveAcceptedOrder: true)
    try harness.store.completeOrderedEditorReceipt(documentLocalId: localId, receipt: receipt)
    try await publishTitle(try await document().title, of: markdown, key)
  }

  @discardableResult
  func publishTitle(_ title: String, of markdown: String, _ key: SavedKey) async throws -> Bool {
    try await harness.store.finishEditorIngressTitle(
      documentLocalId: localId, markdown: markdown, expectedDraftRevision: key.generation,
      title: title,
      job: OutboxJob(
        documentLocalId: localId, kind: .draftSave, clientMutationId: ulid(),
        payload: payload(markdown, title: title), createdAt: 0))
  }

  func settledState() async throws -> DocumentState {
    for _ in 0..<10_000 {
      if let state = await session.currentState, state.textRevision != nil { return state }
      await Task.yield()
    }
    return try #require(await session.currentState.flatMap { $0.textRevision == nil ? nil : $0 })
  }

  func webTypes(_ draft: String) async throws {
    let head = try #require(await server.documents[documentId]?.currentNodeId)
    try await server.writeServerDraft(
      documentId: documentId, markdown: draft, stampedHeadNodeId: head)
  }

  func webMoves(to nodeId: String, _ markdown: String) async throws {
    let revision = try #require(await server.documents[documentId]?.pointerRevision)
    let move = try await server.updateCurrentNodeId(
      documentId: documentId, currentNodeId: nodeId, markdown: markdown, wordCount: 1,
      updatedAt: 0, expectedPointerRevision: revision)
    try #require(move.applied)
  }

  func settle() async throws {
    for _ in 0..<4 {
      for job in try await harness.store.pendingJobs(documentLocalId: localId) {
        try await harness.store.deferJob(id: try #require(job.id), retryAfter: -10)
      }
      await harness.sync.drainNow()
    }
  }

  func history() async throws -> [(origin: String, text: String)] {
    let served = await server.nodes[documentId] ?? []
    try await harness.store.mergeRemoteNodes(
      documentLocalId: localId, nodes: served.map { $0.record(documentLocalId: localId) })
    var result: [(origin: String, text: String)] = []
    for node in try await harness.store.nodes(documentLocalId: localId) {
      let text = try await harness.store.materializedMarkdown(
        documentLocalId: localId, nodeId: node.nodeId)
      result.append((node.origin, text))
    }
    return result
  }

  func sentTexts() async throws -> [String] {
    var texts: [String] = []
    for node in await server.nodes[documentId] ?? [] where node.origin == "mac" {
      texts.append(try await server.materializeRemote(documentId: documentId, nodeId: node.nodeId))
    }
    return texts
  }

  private func payload(_ markdown: String, title: String?) -> String {
    OutboxPayload(title: title, markdown: markdown, wordCount: 1).encoded
  }
}
