import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore
@testable import RectoSync

@Suite("a web draft the Mac could not take in yet")
struct ServerBodySeenTests {
  private struct Context {
    let server: InMemoryTransport
    let mac: Harness
    let session: DocumentSession
    let documentId: String
    let localId: String
    let one: String
    let two: String

    func webMoves(to nodeId: String, _ markdown: String) async throws {
      let revision = try #require(await server.documents[documentId]?.pointerRevision)
      let move = try await server.updateCurrentNodeId(
        documentId: documentId, currentNodeId: nodeId, markdown: markdown, wordCount: 1,
        updatedAt: 0, expectedPointerRevision: revision, title: nil, clientMutationId: nil)
      try #require(move.applied)
    }

    func webTypes(_ draft: String) async throws {
      let remote = try #require(await server.documents[documentId])
      let saved = try await server.updateMarkdown(
        documentId: documentId, markdown: draft, wordCount: 3,
        expectedUpdatedAt: remote.updatedAt, expectedHeadNodeId: remote.currentNodeId, title: nil)
      try #require(!saved.stale && !saved.headMoved)
    }

    func waitFor(_ state: SyncState) async throws {
      for _ in 0..<400 {
        if try await mac.store.document(localId: localId)?.syncState == state { return }
        try await Task.sleep(for: .milliseconds(5))
      }
      Issue.record("the document never became \(state)")
    }

    func refresh() async throws { try await mac.sync.mirrorLibrary(await server.summaries()) }

    func expectBothShow(_ draft: String, head: String) async throws {
      let local = try #require(try await mac.store.document(localId: localId))
      #expect(await server.documents[documentId]?.markdown == draft)
      #expect(local.displayMarkdown == draft)
      #expect(local.localHeadNodeId == head)
      #expect(local.syncState == .synced)
      #expect(try await mac.store.pendingJobs(documentLocalId: localId).isEmpty)
    }
  }

  private func open() async throws -> Context {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "seen")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let two = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let opened = Date().timeIntervalSince1970 * 1000
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      now: { opened }, schedulesTimers: false)
    try await session.open()
    return Context(
      server: server, mac: mac, session: session, documentId: seeded.documentId,
      localId: localId, one: one, two: two)
  }

  @Test("shows after a typed character is deleted again")
  func revertedTyping() async throws {
    let context = try await open()
    try await context.session.applyLocalChange(markdown: "two!", selection: nil)
    try await context.webTypes("two web")
    try await context.refresh()
    #expect(try await context.mac.store.document(localId: context.localId)?.displayMarkdown == "two!")
    try await context.session.applyLocalChange(markdown: "two", selection: nil)
    try await context.refresh()
    try await context.expectBothShow("two web", head: context.two)
  }

  @Test("shows when a refused undo and a redo leave the Mac on the same node")
  func undoAndRedo() async throws {
    let context = try await open()
    #expect(try await context.session.undo())
    try await context.webMoves(to: context.one, "one")
    try await context.webMoves(to: context.two, "two")
    try await context.webTypes("two web")
    try await context.refresh()
    #expect(try await context.session.redo())
    await context.mac.sync.drainNow()
    try await context.expectBothShow("two web", head: context.two)
  }

  @Test("is not overwritten by text the writer deleted before moving")
  func deletedTextIsNotSent() async throws {
    let context = try await open()
    try await context.session.applyLocalChange(markdown: "two!", selection: nil)
    await context.session.writeDraft(markdown: "two!", selection: nil)
    try await context.session.applyLocalChange(markdown: "two", selection: nil)
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
    #expect(try await context.session.undo())
    #expect(try await context.session.redo())
    try await context.webMoves(to: context.one, "one")
    try await context.webMoves(to: context.two, "two")
    try await context.webTypes("two web")
    await context.mac.sync.drainNow()
    try await context.expectBothShow("two web", head: context.two)
  }

  @Test("shows after a draft save is refused because the web moved")
  func refusedDraftSave() async throws {
    let context = try await open()
    try await context.webMoves(to: context.one, "one")
    try await context.refresh()
    try await context.session.applyLocalChange(markdown: "one!", selection: nil)
    await context.session.writeDraft(markdown: "one!", selection: nil)
    try await context.webMoves(to: context.two, "two")
    try await context.webTypes("two web")
    await context.mac.sync.drainNow()
    let held = try #require(try await context.mac.store.document(localId: context.localId))
    #expect(held.displayMarkdown == "one!")
    try await context.session.applyLocalChange(markdown: "one", selection: nil)
    try await context.refresh()
    try await context.expectBothShow("two web", head: context.two)
  }

  enum Second: CaseIterable { case click, undo, undoAndBack }

  @Test("is not overwritten by a move right after the web's version was chosen",
    arguments: Second.allCases, [true, false])
  func moveBeforeTheCheck(second: Second, throughHistory: Bool) async throws {
    let context = try await open()
    let web = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.two, markdown: "two web")
    try await context.webTypes("two web draft")
    try await context.session.applyLocalChange(markdown: "two mac", selection: nil, structural: true)
    try await context.mac.sync.reconcileHead(localId: context.localId)
    try #require(
      try await context.mac.store.document(localId: context.localId)?.syncState == .diverged)

    if throughHistory {
      #expect(try await context.session.navigate(to: web))
    } else {
      try await context.session.resolveDivergenceKeepingRemote()
    }
    switch second {
    case .click: #expect(try await context.session.navigate(to: web))
    case .undo: #expect(try await context.session.undo())
    case .undoAndBack:
      #expect(try await context.session.undo())
      #expect(try await context.session.navigate(to: web))
    }
    for _ in 0..<3 {
      await context.mac.sync.drainNow()
      try await context.mac.sync.reconcileHead(localId: context.localId)
    }
    await context.mac.sync.drainNow()
    try await context.expectBothShow("two web draft", head: web)

    #expect(try await context.session.undo())
    await context.mac.sync.drainNow()
    #expect(await context.server.documents[context.documentId]?.markdown != "two web draft")
  }

  @Test("is not overwritten by a move the queue listed before the conflict")
  func moveListedBeforeTheConflict() async throws {
    let context = try await open()
    try await context.webMoves(to: context.one, "one")
    try await context.refresh()
    #expect(try await context.session.navigate(to: context.two))
    _ = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.one, markdown: "one web")
    try await context.webTypes("one web draft")
    try await context.mac.sync.reconcileHead(localId: context.localId)
    try #require(
      try await context.mac.store.document(localId: context.localId)?.syncState == .diverged)

    #expect(await !context.mac.sync.drainOneJob(localId: context.localId))
    #expect(await context.server.documents[context.documentId]?.markdown == "one web draft")
  }

  enum Leave: CaseIterable { case resolver, history, olderBuild, bannerAfterOlderBuild }
  enum Found: CaseIterable { case byCommit, byCheck }

  @Test("survives a conflict that ends on the web's branch", arguments: Leave.allCases, Found.allCases)
  func conflict(leave: Leave, found: Found) async throws {
    let context = try await open()
    let web = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.two, markdown: "two web")
    try await context.webTypes("two web draft")
    try await context.session.applyLocalChange(
      markdown: "two mac", selection: nil, structural: true)
    let mine = try #require(await context.session.currentState?.head)
    switch found {
    case .byCommit: await context.mac.sync.drainNow()
    case .byCheck: try await context.mac.sync.reconcileHead(localId: context.localId)
    }
    try #require(
      try await context.mac.store.document(localId: context.localId)?.syncState == .diverged)

    switch leave {
    case .resolver: try await context.session.resolveDivergenceKeepingRemote()
    case .history: try await context.session.navigate(to: web)
    case .olderBuild, .bannerAfterOlderBuild:
      _ = try await context.mac.store.moveHead(
        documentLocalId: context.localId, to: web, markdown: "two web", wordCount: 2,
        expectedHeadNodeId: mine,
        job: OutboxJob(
          documentLocalId: context.localId, kind: .pointerMove, clientMutationId: ulid(),
          baseHeadNodeId: web,
          payload: OutboxPayload(
            nodeId: web, createdAt: 1, markdown: "two web", wordCount: 2
          ).encoded, createdAt: 1))
      if leave == .olderBuild {
        try await context.mac.sync.reconcileHead(localId: context.localId)
      } else {
        try await context.session.resolveDivergenceKeepingLocal()
      }
    }
    let settled = try await context.mac.store.document(localId: context.localId)
    #expect(settled?.syncState != .diverged, "the conflict is over at once")
    await context.mac.sync.drainNow()
    try await context.mac.sync.reconcileHead(localId: context.localId)
    await context.mac.sync.drainNow()
    try await context.expectBothShow("two web draft", head: web)
    let nodes = try #require(await context.server.nodes[context.documentId])
    #expect(nodes.contains { $0.nodeId == mine }, "the Mac's branch still reaches the server")
  }

  @Test("shows after a conflict ends, with no other event", arguments: [true, false])
  func resolverChecksAgain(throughHistory: Bool) async throws {
    let context = try await open()
    let web = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.two, markdown: "two web")
    try await context.webTypes("two web draft")
    try await context.session.applyLocalChange(
      markdown: "two mac", selection: nil, structural: true)
    await context.mac.sync.start()
    try await context.waitFor(.diverged)
    try await Task.sleep(for: .milliseconds(200))
    for job in try await context.mac.store.pendingJobs(documentLocalId: context.localId) {
      try await context.mac.store.completeJob(id: try #require(job.id))
    }
    if throughHistory {
      #expect(try await context.session.navigate(to: web))
    } else {
      try await context.session.resolveDivergenceKeepingRemote()
    }
    try await context.waitFor(.synced)
    await context.mac.sync.stop()
    try await context.expectBothShow("two web draft", head: web)
  }

  @Test("a draft typed after going to the web's branch is still sent")
  func typedAfterLeavingTheConflict() async throws {
    let context = try await open()
    let web = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.two, markdown: "two web")
    try await context.session.applyLocalChange(
      markdown: "two mac", selection: nil, structural: true)
    try await context.mac.sync.reconcileHead(localId: context.localId)
    try await context.session.navigate(to: web)
    try await context.session.applyLocalChange(markdown: "two web, mac", selection: nil)
    await context.session.writeDraft(markdown: "two web, mac", selection: nil)
    try await context.mac.sync.reconcileHead(localId: context.localId)
    #expect(
      try await context.mac.store.pendingJobs(documentLocalId: context.localId).map(\.kind) == [
        .appendNode, .draftSave,
      ])
    await context.mac.sync.drainNow()
    #expect(await context.server.documents[context.documentId]?.markdown == "two web, mac")
  }

  @Test("an edit after going to the web's branch reaches the web")
  func committedAfterLeavingTheConflict() async throws {
    let context = try await open()
    let web = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.two, markdown: "two web")
    try await context.session.applyLocalChange(
      markdown: "two mac", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    try await context.session.navigate(to: web)
    try await context.session.applyLocalChange(
      markdown: "two web, mac", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    let head = try #require(await context.session.currentState?.head)
    #expect(await context.server.documents[context.documentId]?.currentNodeId == head)
    try await context.expectBothShow("two web, mac", head: head)
  }

  @Test("shows when a retried commit finds the web back on the Mac's node")
  func retriedCommit() async throws {
    let context = try await open()
    await context.server.inject([.dropAcknowledgement])
    try await context.session.applyLocalChange(
      markdown: "two mac", selection: nil, structural: true)
    await context.mac.sync.drainNow()
    let mine = try #require(await context.session.currentState?.head)
    _ = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: mine, markdown: "two mac web")
    try await context.webMoves(to: mine, "two mac")
    try await context.webTypes("two mac, web draft")
    let job = try #require(
      try await context.mac.store.pendingJobs(documentLocalId: context.localId).first?.id)
    try await context.mac.store.deferJob(id: job, retryAfter: -10)
    await context.mac.sync.drainNow()
    try await context.expectBothShow("two mac, web draft", head: mine)
  }
}
