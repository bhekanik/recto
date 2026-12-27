import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore
@testable import RectoSync

@Suite("text the server refuses as too large")
struct RefusedTextTests {
  private struct Context {
    let server: InMemoryTransport
    let mac: Harness
    let session: DocumentSession
    let localId: String
    let documentId: String
    let refused: String

    func remote() async throws -> InMemoryTransport.Document {
      try #require(await server.documents[documentId])
    }
  }

  private func refused() async throws -> Context {
    let context = try await opened()
    await context.server.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
    try await context.session.applyLocalChange(
      markdown: "one HUGE", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .failed)
    return Context(
      server: context.server, mac: context.mac, session: context.session,
      localId: context.localId, documentId: context.documentId,
      refused: try #require(await context.session.currentState?.head))
  }

  private func opened() async throws -> Context {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "refused")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    return Context(
      server: server, mac: mac, session: session, localId: localId,
      documentId: seeded.documentId, refused: "")
  }

  @Test("the state says why refused text does not sync, until shorter text replaces it", .timeLimit(.minutes(1)))
  func stateNamesTheBlock() async throws {
    let context = try await refused()
    for await state in await context.session.states where state.syncBlock == .tooLarge { break }
    try await context.session.applyLocalChange(markdown: "one small", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    for await state in await context.session.states where state.syncState == .synced {
      #expect(state.syncBlock == nil)
      break
    }
  }

  @Test("a state read during a reload does not show the old block on synced text", .timeLimit(.minutes(1)))
  func stateDuringReload() async throws {
    let context = try await refused()
    let store = context.mac.store
    let session = DocumentSession(
      documentLocalId: context.localId, store: store, sync: nil, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    #expect(await session.currentState?.syncBlock == .tooLarge)
    try await context.session.applyLocalChange(markdown: "one small", selection: nil, structural: true)
    await context.mac.sync.drainNow()

    let (pauses, continuation) = AsyncStream.makeStream(of: DispatchSemaphore.self)
    Task { await store.pauseBetweenCalls(continuation) }
    let reload = Task {
      defer { continuation.finish() }
      try await session.open()
    }
    for await pause in pauses {
      let state = await session.currentState
      #expect((state?.syncBlock == .tooLarge) == (state?.syncState == .failed))
      pause.signal()
    }
    try await reload.value
    #expect(await session.currentState?.syncState == .synced)
    #expect(await session.currentState?.syncBlock == nil)
  }

  @Test("an undo the server refuses does not hold back the edit after it")
  func refusedUndo() async throws {
    let context = try await opened()
    let session = context.session
    try await session.applyLocalChange(markdown: "one two", selection: nil, structural: true)
    try await session.applyLocalChange(markdown: "one two three", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    await context.server.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
    #expect(try await session.undo())
    await context.mac.sync.drainNow()
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .failed)
    let undone = try #require(await session.currentState?.head)

    try await session.applyLocalChange(markdown: "one two small", selection: nil, structural: true)
    await context.mac.sync.drainNow()

    let remote = try await context.remote()
    #expect(remote.markdown == "one two small")
    #expect(remote.wordCount == 3)
    #expect(
      await context.server.nodes[context.documentId]?
        .first { $0.nodeId == remote.currentNodeId }?.parentNodeId == undone)
    let local = try #require(try await context.mac.store.document(localId: context.localId))
    #expect(local.syncState == .synced)
    #expect(local.divergedRemoteHeadNodeId == nil)
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
  }

  @Test("a draft the server refuses holds back neither a rename nor the draft after it")
  func refusedDraft() async throws {
    let context = try await opened()
    await context.server.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
    try await context.session.applyLocalChange(markdown: "one HUGE", selection: nil)
    await context.session.writeDraft(markdown: "one HUGE", selection: nil)
    await context.mac.sync.drainNow()
    _ = try await DocumentLibrary(store: context.mac.store, sync: nil, origin: "mac")
      .renameDocument(localId: context.localId, title: "renamed")
    await context.mac.sync.drainNow()
    #expect(try await context.remote().title == "renamed")
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .failed)

    await context.session.writeDraft(markdown: "one small", selection: nil)
    for _ in 0..<100
    where try await !context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty {
      await context.mac.sync.drainNow()
      try await Task.sleep(for: .milliseconds(50))
    }
    #expect(try await context.remote().markdown == "one small")
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .synced)
  }

  @Test("a losing branch too large for one row does not hold back the kept text")
  func oversizedBranch() async throws {
    let context = try await opened()
    _ = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: try await context.remote().currentNodeId,
      markdown: "one web")
    try await context.session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    let huge = String(repeating: "x", count: 1_100_000)
    try await context.session.applyLocalChange(markdown: huge, selection: nil, structural: true)
    let hugeNode = try #require(await context.session.currentState?.head)
    try await context.session.resolveDivergenceKeepingRemote()
    try await context.session.applyLocalChange(
      markdown: "one web, mine", selection: nil, structural: true)
    await context.mac.sync.drainNow()

    #expect(try await context.remote().markdown == "one web, mine")
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
    #expect(try await context.session.markdown(at: hugeNode) == huge)
  }

  @Test("an undo back to refused text sends the text before it, with that text's word count")
  func rewrittenUndoCountsItsOwnText() async throws {
    let context = try await refused()
    try await context.session.applyLocalChange(markdown: "one b c", selection: nil, structural: true)
    #expect(try await context.session.undo())
    try await context.session.applyLocalChange(markdown: "one d", selection: nil, structural: true)
    for _ in 0..<10 where try await context.remote().pointerRevision < 3 {
      _ = await context.mac.sync.drainOneJob(localId: context.localId)
    }
    #expect(try await context.remote().markdown == "one")
    #expect(try await context.remote().wordCount == 1)
  }

  @Test("later edits reach the server in order and the refused text stays in the history")
  func laterEditsArrive() async throws {
    let context = try await refused()
    let session = context.session
    try await session.applyLocalChange(markdown: "one small", selection: nil, structural: true)
    try await session.applyLocalChange(markdown: "one small two", selection: nil, structural: true)
    #expect(try await session.undo())
    try await session.applyLocalChange(markdown: "one small three", selection: nil, structural: true)
    await context.mac.sync.drainNow()

    let remote = try await context.remote()
    #expect(remote.markdown == "one small three")
    #expect(
      try await context.server.materializeRemote(
        documentId: context.documentId, nodeId: remote.currentNodeId) == "one small three")
    let nodes = try #require(await context.server.nodes[context.documentId])
    var uploaded: [String] = []
    for node in nodes {
      uploaded.append(
        try await context.server.materializeRemote(
          documentId: context.documentId, nodeId: node.nodeId))
    }
    #expect(uploaded == ["", "one", "one small", "one small two", "one small three"])
    let local = try #require(try await context.mac.store.document(localId: context.localId))
    #expect(local.syncState == .synced)
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
    #expect(try await session.markdown(at: context.refused) == "one HUGE")
  }

  @Test("a queue stuck before this fix drains after a relaunch")
  func stuckQueueRecovers() async throws {
    let context = try await refused()
    let job = try #require(
      try await context.mac.store.pendingJobs(documentLocalId: context.localId).first)
    #expect(job.lastError == "too_large: too big")
    let offline = DocumentSession(
      documentLocalId: context.localId, store: context.mac.store, sync: nil, origin: "mac",
      schedulesTimers: false)
    try await offline.open()
    try await offline.applyLocalChange(markdown: "one small", selection: nil, structural: true)

    let relaunched = SyncEngine(
      store: context.mac.store, transport: context.server, origin: "mac")
    await relaunched.start()
    await relaunched.drainNow()
    await relaunched.stop()
    #expect(try await context.remote().markdown == "one small")
  }

  @Test("undoing the refused text frees the queue, and a jump back to it sends a new node")
  func jumpBackToRefusedText() async throws {
    let context = try await refused()
    #expect(try await context.session.undo())
    await context.mac.sync.drainNow()
    #expect(try await context.remote().markdown == "one")
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)

    try await context.session.navigate(to: context.refused)
    #expect(await context.session.currentState?.markdown == "one HUGE")
    await context.mac.sync.drainNow()
    #expect(try await context.remote().markdown == "one HUGE")
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .synced)
  }

  @Test("an edit accepted before a jump to refused text does not land on that text")
  func lateEditAfterTheJump() async throws {
    let context = try await refused()
    #expect(try await context.session.undo())
    await context.mac.sync.drainNow()
    func save(_ markdown: String) async throws -> Int {
      let revision = try await context.mac.store.document(localId: context.localId)?.draftRevision
      return try context.mac.store.saveEditorIngressSynchronously(
        documentLocalId: context.localId, markdown: markdown, selection: nil, wordCount: 1,
        clientMutationId: ulid(), draftPayload: "{}", textRevision: revision)
    }
    let late = try await save("late")
    _ = try await save("one")
    try await context.session.navigate(to: context.refused)
    _ = try await save("one HUGE step")

    try await context.session.applyPersistedLocalChange(
      markdown: "late", selection: nil, structural: true, generation: late,
      preserveAcceptedOrder: true)

    #expect(
      try await !context.mac.store.nodes(documentLocalId: context.localId)
        .contains { $0.patch.contains("late") })
    #expect(
      try await context.mac.store.document(localId: context.localId)?.displayMarkdown
        == "one HUGE step")
  }
}

extension RectoStore {
  fileprivate func pauseBetweenCalls(_ pauses: AsyncStream<DispatchSemaphore>.Continuation) {
    let pause = DispatchSemaphore(value: 0)
    guard case .enqueued = pauses.yield(pause) else { return }
    Task { self.pauseBetweenCalls(pauses) }
    pause.wait()
  }
}
