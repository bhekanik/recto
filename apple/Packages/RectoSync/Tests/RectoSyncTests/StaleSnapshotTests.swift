import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoSync

@Suite("an answer that is late, empty or cancelled changes nothing")
struct StaleSnapshotTests {
  private func waitFor(
    _ description: String, timeout: Duration = .seconds(4), _ condition: () async throws -> Bool
  ) async throws {
    let deadline = ContinuousClock.now.advanced(by: timeout)
    while ContinuousClock.now < deadline {
      if try await condition() { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("timed out waiting for \(description)")
  }

  private struct Context {
    let transport = InMemoryTransport()
    let store: RectoStore
    let engine: SyncEngine
    let documentId: String
    let localId: String
    let head: String

    init() async throws {
      store = try RectoStore.inMemory()
      engine = SyncEngine(store: store, transport: transport, origin: "mac")
      let seeded = await transport.seedDocument(title: "stale")
      documentId = seeded.documentId
      head = try await transport.commitFromOtherClient(
        documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
      try await engine.mirrorLibrary(await transport.summaries())
      localId = try #require(try await store.documents().first?.localId)
    }

    func document() async throws -> DocumentRecord {
      try #require(try await store.document(localId: localId))
    }

    func commitLocally(_ markdown: String) async throws -> String {
      let nodeId = ulid()
      let patch = computePatch("one", markdown).encoded
      _ = try await store.commit(
        documentLocalId: localId,
        node: DocNodeRecord(
          documentLocalId: localId, nodeId: nodeId, parentNodeId: head, patch: patch,
          origin: "mac", createdAt: 1),
        markdown: markdown, wordCount: 2, expectedHeadNodeId: head,
        job: OutboxJob(
          documentLocalId: localId, kind: .commitEdit, clientMutationId: ulid(),
          baseHeadNodeId: head,
          payload: OutboxPayload(
            nodeId: nodeId, parentNodeId: head, patch: patch, origin: "mac", createdAt: 1,
            markdown: markdown, wordCount: 2
          ).encoded, createdAt: 1))
      return nodeId
    }
  }

  @Test("a one-shot read that ends without a value throws, and only a delivered null means gone")
  func emptyReadThrows() async throws {
    await #expect(throws: RemoteCallError.self) {
      _ = try await ConvexTransport.firstValue(AsyncThrowingStream<[Int], any Error> { $0.finish() })
    }
    let (silent, continuation) = AsyncThrowingStream<String?, any Error>.makeStream()
    let reading = Task { try await ConvexTransport.firstValue(silent) }
    reading.cancel()
    await #expect(throws: CancellationError.self) { _ = try await reading.value }
    continuation.finish()

    let null = AsyncThrowingStream<String?, any Error> { $0.yield(nil) }
    #expect(try await ConvexTransport.firstValue(null) == nil)
  }

  @Test("a removal check cancelled by a newer list deletes nothing")
  func cancelledRemovalCheck() async throws {
    let context = try await Context()
    let transport = context.transport
    await context.engine.start()
    try await waitFor("the library") { await transport.liveSubscriptionCount == 1 }
    await transport.failBodyReads(documentId: context.documentId, count: 1)
    await transport.delayBodyReads()
    try await transport.remove(documentId: context.documentId)
    try await waitFor("the first check") { await transport.delayedBodyReadsStarted == 1 }
    await transport.releaseBodyReads()
    await transport.delayBodyReads()
    try await waitFor("the retried check") { await transport.delayedBodyReadsStarted == 2 }

    await transport.seedDocument(id: context.documentId, title: "restored")
    try await waitFor("the cancelled check") { await transport.cancelledBodyReads == 1 }
    await transport.releaseBodyReads()
    try await waitFor("the newer list") {
      try await context.store.documents().first?.title == "restored"
    }
    #expect(try await context.store.documents().map(\.localId) == [context.localId])
    await context.engine.stop()
  }

  @Test("an older answer never erases a conflict recorded while it was on its way",
    arguments: [true, false])
  func olderAnswerKeepsTheConflict(reconciling: Bool) async throws {
    let context = try await Context()
    await context.transport.delayBodyReads(count: 1)
    let reading = Task {
      if reconciling {
        try await context.engine.reconcileHead(localId: context.localId)
      } else {
        try await context.engine.adoptServerBodyIfTrusted(localId: context.localId, generation: 0)
      }
    }
    try await waitFor("the read") { await context.transport.delayedBodyReadsStarted == 1 }
    let theirs = try await context.transport.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.head, markdown: "one web")
    _ = try await context.commitLocally("one mac")
    #expect(await context.engine.drainOneJob(localId: context.localId))
    let conflict = try await context.document()
    try #require(conflict.syncState == .diverged)

    await context.transport.releaseBodyReads()
    try await reading.value
    let document = try await context.document()
    #expect(document.syncState == .diverged)
    #expect(document.divergedRemoteHeadNodeId == theirs)
    #expect(document.queueBlockedReason == QueueBlockReason.diverged.rawValue)
    #expect(document.remotePointerRevision == conflict.remotePointerRevision)
  }

  @Test("a conflict answer that names no head keeps the commit queued")
  func headlessConflict() async throws {
    let context = try await Context()
    let nodeId = try await context.commitLocally("one mac")
    await context.transport.inject([.headlessDivergence])
    #expect(await !context.engine.drainOneJob(localId: context.localId))

    let queued = try await context.store.pendingJobs(documentLocalId: context.localId)
    #expect(queued.map(\.kind) == [.commitEdit])
    #expect(try await context.document().queueBlockedReason == nil)
    #expect(
      try await context.store.node(documentLocalId: context.localId, nodeId: nodeId)?.synced
        == false)
    try await waitFor("the retry") {
      _ = await context.engine.drainOneJob(localId: context.localId)
      return try await context.store.pendingJobs(documentLocalId: context.localId).isEmpty
    }
    #expect(await context.transport.documents[context.documentId]?.markdown == "one mac")
  }

  @Test("a document created on this Mac is followed live once the server knows it")
  func createdDocumentIsFollowed() async throws {
    let transport = InMemoryTransport()
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    await engine.start()
    let localId = UUID().uuidString
    _ = try await store.createLocalDocument(
      DocumentRecord(
        localId: localId, title: "new", markdown: "", wordCount: 0, localHeadNodeId: "local-root",
        syncState: .pending, updatedAt: 1, createdAt: 1),
      rootNode: DocNodeRecord(
        documentLocalId: localId, nodeId: "local-root", parentNodeId: nil, patch: "{}",
        snapshot: "", origin: "mac", createdAt: 1),
      createJob: OutboxJob(
        documentLocalId: localId, kind: .createDocument, clientMutationId: ulid(),
        payload: OutboxPayload(title: "new").encoded, createdAt: 1))
    await engine.openDocument(localId: localId)
    try await Task.sleep(for: .milliseconds(50))
    await engine.drainNow()

    try await waitFor("the library and the document") { await transport.liveSubscriptionCount == 2 }
    #expect(await transport.liveSubscriptionCount == 2)
    await engine.stop()
  }

  @Test("stop() waits for the task of a document that was just closed")
  func stopWaitsForAClosedDocument() async throws {
    let context = try await Context()
    await context.engine.start()
    try await waitFor("the library") { await context.transport.liveSubscriptionCount == 1 }
    try await Task.sleep(for: .milliseconds(50))
    await context.transport.delayBodyReads()
    await context.engine.openDocument(localId: context.localId)
    try await waitFor("the reconcile") { await context.transport.delayedBodyReadsStarted == 1 }

    await context.engine.closeDocument(localId: context.localId)
    let stopped = StopFlag()
    let stopping = Task {
      await context.engine.stop()
      await stopped.mark()
    }
    try await Task.sleep(for: .milliseconds(120))
    #expect(await !stopped.isSet, "stop() returned while the closed document still had a task")
    _ = try await context.transport.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.head, markdown: "one web")
    let before = try await context.document()
    await context.transport.releaseBodyReads()
    await stopping.value
    #expect(try await context.document() == before)
  }

  @Test("a second start() opens no second set of subscriptions")
  func startTwice() async throws {
    let context = try await Context()
    await context.engine.start()
    try await waitFor("the library") { await context.transport.documentStreamStarts == 1 }
    await context.engine.start()
    try await Task.sleep(for: .milliseconds(100))
    #expect(await context.transport.documentStreamStarts == 1)
    await context.engine.stop()
  }

  @Test("no document socket opens while the auth bridge is replaced")
  func openWaitsForReauthentication() async throws {
    let context = try await Context()
    let transport = context.transport
    await transport.delayLogin()
    await transport.inject([.tokenExpired])
    _ = try await context.commitLocally("one mac")
    await context.engine.start()
    try await waitFor("the login") { await transport.loginCount == 1 }

    await context.engine.openDocument(localId: context.localId)
    try await Task.sleep(for: .milliseconds(50))
    #expect(await transport.liveSubscriptionCount == 0)

    await transport.releaseLogin()
    try await waitFor("both subscriptions") { await transport.liveSubscriptionCount == 2 }
    #expect(await transport.liveSubscriptionCount == 2)
    await context.engine.stop()
  }
}
