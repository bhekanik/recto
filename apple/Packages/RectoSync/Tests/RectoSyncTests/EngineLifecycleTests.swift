import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Synchronization
import Testing

@testable import RectoSync

@Suite("one drain, one login, and nothing beside a login")
struct EngineLifecycleTests {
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

  private final class Finished: Sendable {
    let ids = Mutex<Set<String>>([])
  }

  private struct Context {
    let transport = InMemoryTransport()
    let store: RectoStore
    let engine: SyncEngine
    let documentId: String
    let localId: String

    init() async throws {
      store = try RectoStore.inMemory()
      engine = SyncEngine(store: store, transport: transport, origin: "mac")
      documentId = await transport.seedDocument(title: "lifecycle").documentId
      try await engine.mirrorLibrary(await transport.summaries())
      localId = try #require(try await store.documents().first?.localId)
    }

    func document() async throws -> DocumentRecord {
      try #require(try await store.document(localId: localId))
    }

    func enqueue(_ kind: OutboxKind, _ payload: OutboxPayload = OutboxPayload()) async throws {
      _ = try await store.enqueue(
        OutboxJob(
          documentLocalId: localId, kind: kind, clientMutationId: ulid(),
          payload: payload.encoded, createdAt: 1))
    }

    func startIntoLogin() async throws {
      await transport.delayLogin()
      await transport.inject([.tokenExpired])
      try await enqueue(.rename, OutboxPayload(title: "renamed"))
      await engine.start()
    }
  }

  @Test("a stop and a start during a login keep one login, and the new sockets open after it")
  func restartDuringLogin() async throws {
    let context = try await Context()
    let transport = context.transport
    try await context.startIntoLogin()
    try await waitFor("the login") { await transport.loginCount == 1 }
    let starts = await transport.documentStreamStarts

    let stopping = Task { await context.engine.stop() }
    try await Task.sleep(for: .milliseconds(30))
    await transport.inject([.tokenExpired])
    await context.engine.openDocument(localId: context.localId)
    await context.engine.start()
    await context.engine.requestDrain()
    try await Task.sleep(for: .milliseconds(100))
    #expect(await transport.loginCount == 1)
    #expect(await transport.documentStreamStarts == starts)

    await transport.releaseLogin()
    await stopping.value
    try await waitFor("the rename") {
      await transport.documents[context.documentId]?.title == "renamed"
    }
    try await waitFor("both sockets") { await transport.liveSubscriptionCount == 2 }
    #expect(await transport.loginCount == 2)
    #expect(await transport.callsDuringLogin == 0)
    await context.engine.stop()
    try await waitFor("the closed sockets") { await transport.liveSubscriptionCount == 0 }
  }

  @Test("work asked for during a login waits for it, and a login waits for a read in flight")
  func workDuringLoginRunsAfterIt() async throws {
    let context = try await Context()
    let transport = context.transport
    try await context.engine.beginExclusiveQueue(localId: context.localId)
    let other = await transport.seedDocument(title: "other")
    try await context.engine.mirrorLibrary(await transport.summaries())
    let otherId = try #require(try await context.store.document(convexId: other.documentId)?.localId)

    await transport.delayBodyReads()
    let reading = Task { try await context.engine.reconcileHead(localId: otherId) }
    try await waitFor("the read") { await transport.delayedBodyReadsStarted == 1 }
    await transport.delayLogin()
    await transport.inject([.tokenExpired])
    _ = try await context.store.enqueue(
      OutboxJob(
        documentLocalId: otherId, kind: .rename, clientMutationId: ulid(),
        payload: OutboxPayload(title: "renamed").encoded, createdAt: 1))
    await context.engine.start()
    try await Task.sleep(for: .milliseconds(100))
    #expect(await transport.loginCount == 0)
    await transport.releaseBodyReads()
    try await reading.value
    try await waitFor("the login") { await transport.loginCount == 1 }

    await context.engine.endExclusiveQueue(localId: context.localId)
    let asked = Task { try await context.engine.reconcileHead(localId: otherId) }
    try await Task.sleep(for: .milliseconds(100))
    #expect(try await context.document().queueBlockedReason != nil)

    await transport.releaseLogin()
    try await asked.value
    try await waitFor("the held queue") { try await context.document().queueBlockedReason == nil }
    #expect(await transport.callsDuringLogin == 0)
    await context.engine.stop()
  }

  @Test("a conflict choice waits for its own document's request, never for another's")
  func choiceWaitsForItsOwnRequest() async throws {
    let context = try await Context()
    let transport = context.transport
    let other = await transport.seedDocument(title: "other")
    try await context.engine.mirrorLibrary(await transport.summaries())
    let otherId = try #require(try await context.store.document(convexId: other.documentId)?.localId)
    try await context.enqueue(.rename, OutboxPayload(title: "renamed"))
    await transport.delayCalls()
    let draining = Task { await context.engine.drainNow() }
    try await waitFor("the open request") { await transport.delayedCallsStarted == 1 }

    let finished = Finished()
    let choices = [context.localId, otherId].map { localId in
      Task {
        try await context.engine.beginExclusiveQueue(localId: localId)
        _ = finished.ids.withLock { $0.insert(localId) }
      }
    }
    try await waitFor("the other document's choice") {
      finished.ids.withLock { $0.contains(otherId) }
    }
    #expect(finished.ids.withLock { !$0.contains(context.localId) })
    await transport.releaseDelayedCalls()
    for choice in choices { try await choice.value }
    await draining.value
  }

  @Test("a stop during a login leaves the job unmarked and no retry behind")
  func stopDuringLogin() async throws {
    let context = try await Context()
    let transport = context.transport
    try await context.startIntoLogin()
    try await waitFor("the login") { await transport.loginCount == 1 }
    let document = try await context.document()
    let queue = try await context.store.pendingJobs()

    let stopping = Task { await context.engine.stop() }
    try await Task.sleep(for: .milliseconds(30))
    await transport.releaseLogin()
    await stopping.value
    #expect(try await context.document() == document)
    #expect(try await context.store.pendingJobs() == queue)

    try await context.store.completeJob(id: try #require(queue.first?.id))
    await context.engine.start()
    try await waitFor("the library") { await transport.liveSubscriptionCount == 1 }
    await context.engine.drainNow()
    try await context.enqueue(.rename, OutboxPayload(title: "sent by an old retry"))
    try await Task.sleep(for: .milliseconds(1_500))
    #expect(try await context.store.pendingJobCount() == 1)
    await context.engine.stop()
  }

  @Test("work asked for during or after a stop does not run on the stopped engine")
  func stoppedEngineDoesNoWork() async throws {
    let context = try await Context()
    let transport = context.transport
    try await context.startIntoLogin()
    try await waitFor("the login") { await transport.loginCount == 1 }

    let stopping = Task { await context.engine.stop() }
    try await Task.sleep(for: .milliseconds(30))
    let other = await transport.seedDocument(title: "seen after the stop")
    let summaries = await transport.summaries()
    let mirroring = Task { try await context.engine.mirrorLibrary(summaries) }
    let draining = Task { await context.engine.drainNow() }
    try await Task.sleep(for: .milliseconds(30))
    await transport.releaseLogin()
    await stopping.value
    try await mirroring.value
    await draining.value
    await context.engine.drainNow()
    #expect(try await context.store.document(convexId: other.documentId) == nil)
    #expect(await transport.documents[context.documentId]?.title == "lifecycle")

    await context.engine.start()
    try await waitFor("the rename") {
      await transport.documents[context.documentId]?.title == "renamed"
    }
    await context.engine.stop()
  }

  @Test("a removed document takes its queue with it, and rows an earlier removal left go too")
  func removalClearsTheQueue() async throws {
    let context = try await Context()
    await context.transport.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
    try await context.enqueue(.draftSave, OutboxPayload(markdown: "HUGE", wordCount: 1))
    await context.engine.drainNow()
    try #require(try await context.store.parkedJobs().count == 1)
    let parked = try #require(try await context.store.parkedJobs().first)

    await context.transport.inject([.offline])
    try await context.enqueue(.remove)
    await context.engine.drainNow()
    #expect(try await context.store.parkedJobs().count == 1)
    #expect(try await context.store.document(localId: context.localId) != nil)

    try await waitFor("the removal") {
      await context.engine.drainNow()
      return await context.transport.documents[context.documentId] == nil
    }
    #expect(try await context.store.document(localId: context.localId) == nil)
    #expect(try await context.store.unsyncedWorkCount() == 0)

    var orphan = parked
    orphan.id = nil
    orphan.clientMutationId = ulid()
    _ = try await context.store.enqueue(orphan)
    await context.engine.drainNow()
    #expect(try await context.store.unsyncedWorkCount() == 0)
  }

  @Test("a document an earlier build left failed settles at the next start")
  func leftFailedSettlesAtStart() async throws {
    let context = try await Context()
    try await context.store.setSyncState(documentLocalId: context.localId, .failed)
    await context.engine.start()
    try await waitFor("the settled document") {
      try await context.document().syncState == .synced
    }
    await context.engine.stop()
  }
}
