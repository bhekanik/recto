import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Synchronization
import Testing

@testable import RectoSync

/// Flows a one-shot fake could not reach: a remote update arriving mid-session,
/// a subscription dying the way Convex kills one on a server error, and the
/// re-subscribe that has to follow an auth transition.
@Suite("live subscription flows")
struct LiveFlowTests {
  private func waitFor(
    _ description: String, timeout: Duration = .seconds(2), _ condition: () async -> Bool
  ) async throws {
    let deadline = ContinuousClock.now.advanced(by: timeout)
    while ContinuousClock.now < deadline {
      if await condition() { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("timed out waiting for \(description)")
  }

  @Test("a document created elsewhere arrives over the live subscription")
  func remoteDocumentArrivesLive() async throws {
    let transport = InMemoryTransport()
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")

    await engine.start()
    // Wait for the subscription to exist FIRST: seeding before it attaches would
    // only prove the initial snapshot works, not that a mutation invalidates.
    try await waitFor("the document subscription") { await transport.liveSubscriptionCount >= 1 }
    _ = await transport.seedDocument(title: "native-spike-live")

    try await waitFor("the document to be mirrored") {
      ((try? await store.documents().count) ?? 0) == 1
    }
    let document = try #require(try await store.documents().first)
    #expect(document.title == "native-spike-live")
    #expect(document.syncState == .synced)
    await engine.stop()
  }

  @Test("an edit from another client arrives while the document is open")
  func remoteEditArrivesLive() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-live-edit")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")

    await engine.start()
    try await waitFor("hydration") { ((try? await store.documents().count) ?? 0) == 1 }
    let localId = try #require(try await store.documents().first?.localId)
    await engine.openDocument(localId: localId)

    _ = try await transport.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "typed elsewhere")

    // No local work, so §4.4 says adopt when idle — and it has to happen without
    // anyone calling reconcile by hand.
    try await waitFor("the remote head to be adopted") {
      ((try? await store.document(localId: localId))?.markdown) == "typed elsewhere"
    }
    await engine.stop()
  }

  @Test("a subscription killed by a server error is rebuilt by resume()")
  func subscriptionsAreRebuiltOnResume() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-resub")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")

    await engine.start()
    try await waitFor("hydration") { ((try? await store.documents().count) ?? 0) == 1 }
    let localId = try #require(try await store.documents().first?.localId)
    await engine.openDocument(localId: localId)
    try await waitFor("subscriptions") { await transport.liveSubscriptionCount >= 2 }

    // Convex terminates a subscription permanently on a server error. Resume
    // must not wait for the engine's own resubscribe backoff.
    await transport.failAllSubscriptions()
    try await waitFor("the streams to end") { await transport.liveSubscriptionCount == 0 }

    // An edit made while the client is deaf.
    _ = try await transport.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "missed this")

    await engine.resume()
    try await waitFor("the resubscribed client to catch up") {
      ((try? await store.document(localId: localId))?.markdown) == "missed this"
    }
    // And it did NOT replace the auth bridge to do it. `loginFromCache` swaps
    // the FFI callback while the Rust worker may still be executing the old one
    // (convex-swift #26); the existing bridge refreshes an expired token by
    // itself, so a foreground resume needs sockets, not credentials.
    #expect(await transport.loginCount == 0, "resume must not replace the auth bridge")
    await engine.stop()
  }

  @Test("a library list from before a document existed does not delete it")
  func staleListDeletesNothing() async throws {
    let transport = InMemoryTransport()
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    let stale = await transport.summaries()
    let seeded = await transport.seedDocument(title: "newer than the list")
    try await engine.mirrorLibrary(await transport.summaries())
    let localId = try #require(try await store.documents().first?.localId)

    try await engine.mirrorLibrary(stale)
    #expect(try await store.documents().map(\.localId) == [localId])

    try await transport.remove(documentId: seeded.documentId)
    try await engine.mirrorLibrary(await transport.summaries())
    #expect(try await store.documents().isEmpty, "a real removal still arrives")
  }

  @Test("a document whose read fails holds up no other document and arrives without a new change")
  func failedReadIsRetried() async throws {
    let transport = InMemoryTransport()
    let first = await transport.seedDocument(title: "first")
    let second = await transport.seedDocument(title: "second")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.mirrorLibrary(await transport.summaries())
    func shown(_ documentId: String) async -> String? {
      try? await store.documents().first { $0.convexId == documentId }?.markdown
    }

    for (index, failing) in [first, second].enumerated() {
      let other = index == 0 ? second : first
      for seeded in [first, second] {
        _ = try await transport.commitFromOtherClient(
          documentId: seeded.documentId,
          parentNodeId: try #require(await transport.documents[seeded.documentId]?.currentNodeId),
          markdown: "round \(index)")
      }
      await transport.failBodyReads(documentId: failing.documentId, count: 1)
      await #expect(throws: InMemoryTransport.TransportFault.offline) {
        try await engine.mirrorLibrary(await transport.summaries())
      }
      #expect(await shown(other.documentId) == "round \(index)")
      try await engine.mirrorLibrary(await transport.summaries())
    }

    await transport.failBodyReads(documentId: first.documentId, count: 1)
    _ = try await transport.commitFromOtherClient(
      documentId: first.documentId,
      parentNodeId: try #require(await transport.documents[first.documentId]?.currentNodeId),
      markdown: "arrives by itself")
    await engine.start()
    try await waitFor("the failed read to be retried", timeout: .seconds(10)) {
      await shown(first.documentId) == "arrives by itself"
    }
    await engine.stop()
  }

  @Test("an ended subscription reopens by itself, but never after a stop")
  func endedSubscriptionsReopen() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-reopen")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    await engine.start()
    try await waitFor("hydration") { ((try? await store.documents().count) ?? 0) == 1 }
    let localId = try #require(try await store.documents().first?.localId)
    await engine.openDocument(localId: localId)
    try await waitFor("subscriptions") { await transport.liveSubscriptionCount == 2 }

    await transport.failAllSubscriptions()
    _ = try await transport.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "while deaf")
    try await waitFor("both subscriptions to reopen", timeout: .seconds(10)) {
      await transport.liveSubscriptionCount == 2
    }
    try await waitFor("the missed edit") {
      ((try? await store.document(localId: localId))?.markdown) == "while deaf"
    }

    await transport.failAllSubscriptions()
    await engine.stop()
    let starts = await transport.documentStreamStarts
    try await Task.sleep(for: .milliseconds(1_500))
    #expect(await transport.liveSubscriptionCount == 0)
    #expect(await transport.documentStreamStarts == starts)
  }

  @Test("a queue held for a reconcile that failed is released without a relaunch")
  func failedReconcileReleasesTheQueue() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-barrier")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    await engine.start()
    try await waitFor("hydration") { ((try? await store.documents().count) ?? 0) == 1 }
    let localId = try #require(try await store.documents().first?.localId)

    await transport.failBodyReads(documentId: seeded.documentId, count: 2)
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: localId, kind: .draftSave, clientMutationId: ulid(),
        baseHeadNodeId: "a head the server left",
        payload: OutboxPayload(markdown: "draft", wordCount: 1).encoded, createdAt: 0))
    await engine.requestDrain()
    try await waitFor("the queue to be held") {
      ((try? await store.document(localId: localId))?.queueBlockedReason) != nil
    }
    try await waitFor("the queue to be released", timeout: .seconds(10)) {
      ((try? await store.document(localId: localId))?.queueBlockedReason) == nil
    }
    await engine.stop()
  }

  @Test("a stop that overtakes resume keeps the newer lifecycle stopped")
  func stopOvertakesResume() async throws {
    let transport = InMemoryTransport()
    _ = await transport.seedDocument(title: "native-spike-resume-race")
    await transport.delayBodyReads()
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")

    await engine.start()
    try await waitFor("the suspended body read") {
      await transport.delayedBodyReadsStarted == 1
    }
    let resuming = Task { await engine.resume() }
    try await waitFor("resume to cancel the body read") {
      await transport.cancelledBodyReads == 1
    }

    let returned = Mutex(false)
    let stopping = Task {
      await engine.stop()
      returned.withLock { $0 = true }
    }
    try await Task.sleep(for: .milliseconds(50))
    #expect(!returned.withLock { $0 })
    await transport.releaseBodyReads()
    await resuming.value
    await stopping.value

    #expect(await transport.documentStreamStarts == 1)
    #expect(await transport.liveSubscriptionCount == 0)
  }

  @Test("a persisted backoff wakes itself after a restart")
  func backoffWakesAfterRestart() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-backoff")
    let store = try RectoStore.inMemory()

    // A job left backed off by a previous process.
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.mirrorLibrary(await transport.summaries())
    let localId = try #require(try await store.documents().first?.localId)
    let job = try await store.enqueue(
      OutboxJob(
        documentLocalId: localId, kind: .rename, clientMutationId: ulid(),
        payload: OutboxPayload(title: "native-spike-renamed").encoded, createdAt: 0))
    try await store.failJob(
      id: try #require(job.id), error: "offline", retryAfter: 0.05,
      now: Date().timeIntervalSince1970 * 1000)
    #expect(try await store.pendingJobCount() == 1)

    // start() alone drains once and finds the job ineligible; the wake is what
    // makes retry-until-acknowledged survive a relaunch.
    await engine.start()
    try await waitFor("the backed-off job to be retried") {
      ((try? await store.pendingJobCount()) ?? 1) == 0
    }
    #expect(try await transport.getDocument(documentId: seeded.documentId)?.title
      == "native-spike-renamed")
    await engine.stop()
  }

  @Test("one busy document does not starve the others")
  func roundRobinDrain() async throws {
    let transport = InMemoryTransport()
    let busy = await transport.seedDocument(title: "native-spike-busy")
    let quiet = await transport.seedDocument(title: "native-spike-quiet")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.mirrorLibrary(await transport.summaries())

    let busyId = try #require(
      try await store.documents().first { $0.convexId == busy.documentId }?.localId)
    let quietId = try #require(
      try await store.documents().first { $0.convexId == quiet.documentId }?.localId)

    for index in 0..<20 {
      _ = try await store.enqueue(
        OutboxJob(
          documentLocalId: busyId, kind: .rename, clientMutationId: ulid(),
          payload: OutboxPayload(title: "busy-\(index)").encoded, createdAt: Double(index)))
    }
    // Queued last, and behind twenty jobs on another document.
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: quietId, kind: .rename, clientMutationId: ulid(),
        payload: OutboxPayload(title: "native-spike-quiet-renamed").encoded, createdAt: 99))

    await engine.drainNow()

    #expect(try await store.pendingJobCount() == 0)
    #expect(
      try await transport.getDocument(documentId: quiet.documentId)?.title
        == "native-spike-quiet-renamed")

    // The point is the ORDER: the quiet document's single job must be served
    // during the first sweep, not after all twenty of the busy one's.
    let order = await transport.renameOrder
    let quietPosition = try #require(order.firstIndex(of: "native-spike-quiet-renamed"))
    #expect(
      quietPosition <= 1,
      "the quiet document waited behind \(quietPosition) busy jobs")
  }

  @Test("concurrent drain requests share one in-flight job")
  func concurrentDrainsDoNotDuplicate() async throws {
    let transport = InMemoryTransport()
    let seeded = await transport.seedDocument(title: "native-spike-concurrent")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.mirrorLibrary(await transport.summaries())
    let localId = try #require(try await store.documents().first?.localId)

    let nodeId = ulid()
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: localId, kind: .commitEdit, clientMutationId: "MUT-ONCE",
        baseHeadNodeId: seeded.rootNodeId,
        payload: OutboxPayload(
          nodeId: nodeId, parentNodeId: seeded.rootNodeId,
          patch: computePatch("", "once").encoded, origin: "mac", createdAt: 1,
          markdown: "once", wordCount: 1
        ).encoded,
        createdAt: 1))

    // Two callers, one queue. A second loop would re-read the same head job and
    // the server would answer the slower replay with a false divergence.
    async let first: Void = engine.drainNow()
    async let second: Void = engine.drainNow()
    _ = await (first, second)

    #expect(await transport.commitAttempts == ["MUT-ONCE"])
    #expect(try await store.pendingJobCount() == 0)
  }

  @Test("stop() does not return while a call is still in flight")
  func stopAwaitsInFlightWork() async throws {
    let transport = InMemoryTransport()
    _ = await transport.seedDocument(title: "native-spike-before-switch")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.mirrorLibrary(await transport.summaries())
    let localId = try #require(try await store.documents().first?.localId)

    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: localId, kind: .rename, clientMutationId: ulid(),
        payload: OutboxPayload(title: "native-spike-renamed").encoded, createdAt: 0))

    // Park the rename mid-flight.
    await transport.delayCalls()
    await engine.start()
    try await waitFor("the drain to reach the transport") {
      await transport.delayedCallsStarted >= 1
    }

    // Cancellation does not abort a network call. `stop()` must WAIT for it —
    // returning early is what let the old task resume after an account switch
    // and write the previous account's data into the new one's store.
    let finished = StopFlag()
    let stopping = Task {
      await engine.stop()
      await finished.mark()
    }

    try await Task.sleep(for: .milliseconds(120))
    #expect(
      await finished.isSet == false,
      "stop() returned while a transport call was still in flight")

    await transport.releaseDelayedCalls()
    await stopping.value
    #expect(await finished.isSet)
    #expect(await transport.liveSubscriptionCount == 0)
  }

  @Test("work from a stopped lifecycle does not write into the next one")
  func staleTaskDoesNotWriteAfterRestart() async throws {
    let transport = InMemoryTransport()
    _ = await transport.seedDocument(title: "native-spike-lifecycle")
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")

    await engine.start()
    try await waitFor("hydration") { ((try? await store.documents().count) ?? 0) == 1 }
    await engine.stop()

    // A new account's store: anything the old lifecycle resumes into must not
    // land here.
    try await store.purgeEverything()
    await engine.start()
    try await Task.sleep(for: .milliseconds(50))
    await engine.stop()

    // Re-hydrating the SAME server is expected; the point is that the count is
    // driven by the current lifecycle, not by a leftover task racing it.
    #expect(try await store.documents().count <= 1)
  }
}

/// One-shot flag, so a test can observe whether an `await` has returned yet.
actor StopFlag {
  private(set) var isSet = false
  func mark() { isSet = true }
}
