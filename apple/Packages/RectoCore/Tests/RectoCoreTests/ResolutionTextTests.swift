import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("a conflict choice keeps every accepted keystroke")
struct ResolutionTextTests {
  private func diverged() async throws -> (
    server: InMemoryTransport, mac: Harness, session: DocumentSession, localId: String
  ) {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "resolution-text")
    let head = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: head, markdown: "one web")
    try await session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    await mac.sync.drainNow()
    try #require(try await mac.store.document(localId: localId)?.syncState == .diverged)
    return (server, mac, session, localId)
  }

  private func resolve(_ session: DocumentSession, keepingLocal: Bool) async throws {
    if keepingLocal {
      try await session.resolveDivergenceKeepingLocal()
    } else {
      try await session.resolveDivergenceKeepingRemote()
    }
  }

  private func historyTexts(_ store: RectoStore, _ localId: String) async throws -> [String] {
    var texts: [String] = []
    for node in try await store.nodes(documentLocalId: localId) {
      texts.append(
        try await store.materializedMarkdown(documentLocalId: localId, nodeId: node.nodeId))
    }
    return texts
  }

  @Test("words still in the draft survive either choice", arguments: [true, false])
  func draftSurvives(keepingLocal: Bool) async throws {
    let (_, mac, session, localId) = try await diverged()
    try await session.applyLocalChange(markdown: "one mac last words", selection: nil)

    try await resolve(session, keepingLocal: keepingLocal)

    #expect(try await historyTexts(mac.store, localId).contains("one mac last words"))
    #expect(
      await session.currentState?.markdown == (keepingLocal ? "one mac last words" : "one web"))
  }

  @Test("words typed while the choice waits for the network survive it", arguments: [true, false])
  func typingWhileWaitingSurvives(keepingLocal: Bool) async throws {
    let (server, mac, session, localId) = try await diverged()
    let other = try await mac.createLocalDocument(title: "other")
    await mac.sync.drainNow()
    await server.delayCalls()
    _ = try await DocumentLibrary(store: mac.store, sync: nil, origin: "mac")
      .renameDocument(localId: other, title: "slow")
    let draining = Task { await mac.sync.drainNow() }
    for _ in 0..<1_000 where await server.delayedCallsStarted == 0 {
      try await Task.sleep(for: .milliseconds(5))
    }
    try #require(await server.delayedCallsStarted == 1)

    let resolving = Task { try await resolve(session, keepingLocal: keepingLocal) }
    for _ in 0..<1_000
    where try await mac.store.document(localId: localId)?.queueBlockedReason != "resolving" {
      try await Task.sleep(for: .milliseconds(5))
    }
    try #require(try await mac.store.document(localId: localId)?.queueBlockedReason == "resolving")
    let typed = "one mac and a whole new sentence"
    let generation = try mac.store.saveEditorIngressSynchronously(
      documentLocalId: localId, markdown: typed, selection: nil, wordCount: 7,
      clientMutationId: ulid(),
      draftPayload: OutboxPayload(markdown: typed, wordCount: 7).encoded)
    let submitted = Task {
      try await session.applyPersistedLocalChange(
        markdown: typed, selection: nil, generation: generation, preserveAcceptedOrder: true)
    }
    await server.releaseDelayedCalls()
    await draining.value
    try await resolving.value
    try await submitted.value

    #expect(try await historyTexts(mac.store, localId).contains(typed))
    #expect(await session.currentState?.markdown == (keepingLocal ? typed : "one web"))
    #expect(try await mac.store.document(localId: localId)?.syncState != .diverged)
  }

  @Test("a choice overtaken by a newer conflict leaves the draft and the queue as they were",
    arguments: [true, false])
  func overtakenChoice(keepingLocal: Bool) async throws {
    let (server, mac, session, localId) = try await diverged()
    try await session.applyLocalChange(markdown: "one mac last words", selection: nil)
    let queue = try await mac.store.pendingJobs(documentLocalId: localId)
    let other = try await mac.createLocalDocument(title: "other")
    await mac.sync.drainNow()
    await server.delayCalls()
    _ = try await DocumentLibrary(store: mac.store, sync: nil, origin: "mac")
      .renameDocument(localId: other, title: "slow")
    let draining = Task { await mac.sync.drainNow() }
    for _ in 0..<1_000 where await server.delayedCallsStarted == 0 {
      try await Task.sleep(for: .milliseconds(5))
    }

    let resolving = Task { try await resolve(session, keepingLocal: keepingLocal) }
    for _ in 0..<1_000
    where try await mac.store.document(localId: localId)?.queueBlockedReason != "resolving" {
      try await Task.sleep(for: .milliseconds(5))
    }
    let seen = try #require(try await mac.store.document(localId: localId))
    let newer = try await server.commitFromOtherClient(
      documentId: try #require(seen.convexId),
      parentNodeId: try #require(seen.divergedRemoteHeadNodeId), markdown: "one web again")
    try await mac.sync.reconcileHead(localId: localId)
    await server.releaseDelayedCalls()
    await draining.value
    await #expect(throws: StoreError.resolutionRaced(localId)) { try await resolving.value }

    let after = try #require(try await mac.store.document(localId: localId))
    #expect(after.draftMarkdown == "one mac last words")
    #expect(after.localHeadNodeId == seen.localHeadNodeId)
    #expect(after.queueBlockedReason == QueueBlockReason.diverged.rawValue)
    #expect(after.divergedRemoteHeadNodeId == newer)
    #expect(try await mac.store.pendingJobs(documentLocalId: localId) == queue)

    try await resolve(session, keepingLocal: keepingLocal)
    #expect(
      await session.currentState?.markdown
        == (keepingLocal ? "one mac last words" : "one web again"))
  }

  @Test("a choice cut off by a crash asks again after the relaunch, or lets the queue go",
    arguments: [true, false])
  func abandonedChoiceRecovers(conflictStands: Bool) async throws {
    let (server, mac, session, localId) = try await diverged()
    if !conflictStands {
      try await resolve(session, keepingLocal: true)
      await mac.sync.drainNow()
      try await session.applyLocalChange(markdown: "one mac later", selection: nil, structural: true)
    }
    try await mac.store.setQueueBlocked(documentLocalId: localId, reason: "resolving")

    let relaunched = SyncEngine(store: mac.store, transport: server, origin: "mac")
    await relaunched.start()
    for _ in 0..<400
    where try await mac.store.document(localId: localId)?.queueBlockedReason == "resolving" {
      try await Task.sleep(for: .milliseconds(5))
    }
    let document = try #require(try await mac.store.document(localId: localId))
    #expect(
      document.queueBlockedReason == (conflictStands ? QueueBlockReason.diverged.rawValue : nil))
    if !conflictStands {
      await relaunched.drainNow()
      #expect(
        await server.documents[try #require(document.convexId)]?.markdown == "one mac later")
    }
    await relaunched.stop()
  }

  @Test("a choice made against text that has moved on changes nothing and says so")
  func racedChoiceChangesNothing() async throws {
    let (_, mac, _, localId) = try await diverged()
    let seen = try #require(try await mac.store.document(localId: localId))
    let expectation = RectoStore.ResolutionExpectation(
      localHeadNodeId: seen.localHeadNodeId, draftRevision: seen.draftRevision,
      divergedRemoteHeadNodeId: try #require(seen.divergedRemoteHeadNodeId),
      remotePointerRevision: seen.remotePointerRevision)
    _ = try await mac.store.saveDraft(
      documentLocalId: localId, markdown: "typed after the choice", selection: nil, wordCount: 4,
      job: nil)
    let before = try await mac.store.document(localId: localId)

    let error = await #expect(throws: StoreError.self) {
      try await mac.store.resolveKeepingRemote(
        documentLocalId: localId, expecting: expectation, markdown: "one web", wordCount: 2)
    }
    #expect(error == .resolutionRaced(localId))
    #expect(error?.localizedDescription.contains("choose again") == true)
    #expect(try await mac.store.document(localId: localId) == before)
  }
}
