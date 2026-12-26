import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore
@testable import RectoSync

@Suite("web text and Mac typing that meet")
struct WebTextRaceTests {
  enum Choice: CaseIterable { case mine, theirs, theirsFromHistory }

  @Test("a web draft that was never on screen can be reached after every conflict choice",
    arguments: Choice.allCases, [false, true])
  func conflictOverAnUnseenDraft(_ choice: Choice, draftReadLater: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try #require(await mac.session.currentState)
    let web = try await mac.server.commitFromOtherClient(
      documentId: mac.documentId, parentNodeId: shown.head, markdown: "one web")
    if draftReadLater { try await mac.harness.sync.reconcileHead(localId: mac.localId) }
    try await mac.webTypes("one web draft")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    #expect(try await mac.document().displayMarkdown == "one web draft")

    try await mac.type("one!", shown: shown)
    try await mac.session.flush()
    await mac.harness.sync.drainNow()
    #expect(try await mac.document().divergedRemoteHeadNodeId == web)

    switch choice {
    case .mine: try await mac.session.resolveDivergenceKeepingLocal()
    case .theirs: try await mac.session.resolveDivergenceKeepingRemote()
    case .theirsFromHistory: #expect(try await mac.session.navigate(to: web))
    }
    try await mac.settle()

    let kept = choice == .mine ? "one!" : "one web draft"
    #expect(try await mac.document().displayMarkdown == kept)
    #expect(try await mac.document().syncState == .synced)
    #expect(await mac.server.documents[mac.documentId]?.markdown == kept)
    let texts = try await mac.history().map(\.text)
    #expect(texts.contains("one!"))
    #expect(texts.filter { $0 == "one web draft" }.count == (choice == .mine ? 1 : 0))
  }

  @Test("an edit over a web draft that was never on screen does not send the web's text as the Mac's",
    arguments: [false, true], [false, true])
  func editOverAnUnseenDraft(structural: Bool, knowsItsRevision: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try #require(await mac.session.currentState)
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.session.open()
    #expect(await mac.session.currentState?.markdown == "one web")

    let key = try mac.save("one!", typedOn: knowsItsRevision ? shown.textRevision : nil)
    try await mac.process("one!", structural: structural, key)
    try await mac.session.flush()
    try await mac.settle()

    #expect(try await mac.history().filter { $0.text == "one web" }.map(\.origin) == ["server"])
    #expect(try await mac.sentTexts() == ["one!"])
    #expect(try await mac.session.undo())
    #expect(await mac.session.currentState?.markdown == "one")
  }

  @Test("an edit over a web draft that was on screen keeps the web's text as its own step",
    arguments: [false, true])
  func editOverASeenDraft(structural: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.session.open()

    try await mac.type("rewritten", structural: structural)
    try await mac.session.flush()
    try await mac.settle()

    #expect(try await mac.sentTexts() == ["one web", "rewritten"])
    #expect(try await mac.session.undo())
    #expect(await mac.session.currentState?.markdown == "one web")
    #expect(try await mac.session.undo())
    #expect(await mac.session.currentState?.markdown == "one")
  }

  @Test("a web draft written after a commit whose reply was lost is kept when the next commit replaces it")
  func webDraftBehindALostReply() async throws {
    let mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    let landed = try await mac.type("one mac", structural: true).head
    await mac.harness.sync.drainNow()
    #expect(await mac.server.documents[mac.documentId]?.currentNodeId == landed)
    try await mac.type("one mac 2", structural: true)

    _ = try await mac.server.commitFromOtherClient(
      documentId: mac.documentId, parentNodeId: landed, markdown: "one web")
    try await mac.harness.sync.reconcileHead(localId: mac.localId)
    #expect(try await mac.document().syncState == .diverged)
    try await mac.webMoves(to: landed, "one mac")
    try await mac.webTypes("one web draft")
    try await mac.harness.sync.reconcileHead(localId: mac.localId)
    #expect(try await mac.document().queueBlockedReason == nil)
    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.markdown == "one mac 2")
    #expect(
      try await mac.history().filter { $0.text == "one web draft" }.map(\.origin) == ["server"])
  }

  @Test("a change that the store has not saved keeps a web draft the session has not heard of")
  func changeOverAnUnannouncedDraft() async throws {
    let mac = try await EditorMac(markdown: "one")
    try await mac.webTypes("one web")
    let remote = try #require(await mac.server.getDocument(documentId: mac.documentId))
    _ = try await mac.harness.store.recordServerCopy(
      documentLocalId: mac.localId, headNodeId: remote.currentNodeId, body: remote.body,
      pointerRevision: remote.pointerRevision)

    try await mac.session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.markdown == "one mac")
    #expect(try await mac.history().contains { $0.text == "one web" })
  }

  enum Interruption: CaseIterable { case crash, otherWindowNavigates }

  @Test("a web draft that was typed over survives a crash and another window's move",
    arguments: Interruption.allCases, ["rewritten", "one"])
  func seenDraftSurvives(_ interruption: Interruption, typed: String) async throws {
    var mac = try await EditorMac(markdown: "one")
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.session.open()
    let shown = try await mac.settledState()
    #expect(shown.markdown == "one web")

    let key = try mac.save(typed, typedOn: shown.textRevision)
    switch interruption {
    case .crash:
      try await mac.relaunch()
    case .otherWindowNavigates:
      #expect(try await mac.session.navigate(to: mac.rootNodeId))
      try await mac.process(typed, structural: true, key)
    }
    try await mac.session.flush()
    try await mac.settle()

    #expect(try await mac.sentTexts() == ["one web", typed])
    let kept = interruption == .crash ? typed : ""
    #expect(try await mac.document().displayMarkdown == kept)
    #expect(await mac.server.documents[mac.documentId]?.markdown == kept)
  }

  @Test("redo goes to the writer's own step, not to web text that the step replaced",
    .timeLimit(.minutes(1)))
  func redoAfterReplacedWebText() async throws {
    let mac = try await EditorMac(markdown: "one")
    try await mac.type("one mac", structural: true)
    try await mac.webTypes("one web")
    await mac.harness.sync.start()
    let known = await mac.session.historyNodes().map(\.nodeId)
    var copy: DocNode?
    while copy == nil {
      try Task.checkCancellation()
      await Task.yield()
      copy = await mac.session.historyNodes().first { !known.contains($0.nodeId) }
    }
    let kept = try #require(copy)
    #expect(try await mac.session.markdown(at: kept.nodeId) == "one web")

    #expect(try await mac.session.undo())
    #expect(await mac.session.currentState?.markdown == "one")
    #expect(try await mac.session.redo())
    #expect(await mac.session.currentState?.markdown == "one mac")

    try await mac.session.navigate(to: kept.nodeId)
    #expect(await mac.session.currentState?.markdown == "one web")
    #expect(try await mac.session.undo())
    #expect(try await mac.session.redo())
    #expect(await mac.session.currentState?.markdown == "one mac")
    await mac.harness.sync.stop()
  }

  @Test("a commit is sent without a read of the document before it")
  func commitNeedsNoRead() async throws {
    let mac = try await EditorMac(markdown: "one")
    try await mac.webTypes("one web")
    try await mac.type("one mac", structural: true)
    await mac.server.failBodyReads(documentId: mac.documentId, count: 1)
    #expect(await mac.harness.sync.drainOneJob(localId: mac.localId))

    #expect(await mac.server.documents[mac.documentId]?.markdown == "one mac")
    #expect(try await mac.history().filter { $0.text == "one web" }.map(\.origin) == ["server"])
  }

  @Test("server text of an unknown or other version does not stop a new title or enter the history",
    arguments: [false, true])
  func textOfAnotherVersion(isKnown: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let key = try mac.save("# Two", typedOn: try await mac.settledState().textRevision)
    try await mac.session.applyPersistedLocalChange(
      markdown: "# Two", selection: nil, structural: true, generation: key.generation,
      preserveAcceptedOrder: true)
    try mac.harness.store.completeOrderedEditorReceipt(
      documentLocalId: mac.localId, receipt: key.receipt)
    await mac.harness.sync.drainNow()
    try await mac.server.writeServerDraft(
      documentId: mac.documentId, markdown: "not this version",
      stampedHeadNodeId: isKnown ? mac.rootNodeId : nil)

    #expect(try await mac.publishTitle("Two", of: "# Two", key))
    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.title == "Two")
    #expect(try await mac.document().displayMarkdown == "# Two")
    #expect(try await mac.document().syncState == .synced)
    #expect(try await !mac.history().contains { $0.text == "not this version" })
  }

  @Test("work behind a refused draft goes on when the document was deleted meanwhile",
    .timeLimit(.minutes(1)))
  func deletedBehindABarrier() async throws {
    let mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    _ = try await mac.type("one mac", structural: true)
    await mac.harness.sync.drainNow()
    try await mac.webTypes("one mac web draft")
    _ = try await mac.harness.store.renameDocument(
      documentLocalId: mac.localId, title: "My Title",
      job: OutboxJob(
        documentLocalId: mac.localId, kind: .rename, clientMutationId: ulid(),
        payload: OutboxPayload(title: "My Title").encoded, createdAt: 0))
    for job in try await mac.harness.store.pendingJobs(documentLocalId: mac.localId) {
      try await mac.harness.store.deferJob(id: try #require(job.id), retryAfter: -10)
    }
    #expect(await mac.harness.sync.drainOneJob(localId: mac.localId))

    await mac.server.delayBodyReads(count: 1)
    let sync = mac.harness.sync
    let sending = Task { await sync.drainOneJob(localId: mac.localId) }
    while await mac.server.delayedBodyReadsStarted == 0 { await Task.yield() }
    try await mac.server.remove(documentId: mac.documentId)
    await mac.server.releaseBodyReads()
    _ = await sending.value

    #expect(try await mac.document().queueBlockedReason == nil)
    await sync.drainNow()
    #expect(try await mac.harness.store.pendingJobs(documentLocalId: mac.localId).isEmpty)
  }

  @Test("a save that only repeats the head's text never replaces a newer web draft",
    arguments: [false, true])
  func repeatedHeadText(webMovedAwayAndBack: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    let sent = try await mac.type("one mac", structural: true)
    await mac.harness.sync.drainNow()
    #expect(await mac.server.documents[mac.documentId]?.currentNodeId == sent.head)
    if webMovedAwayAndBack {
      _ = try await mac.server.commitFromOtherClient(
        documentId: mac.documentId, parentNodeId: sent.head, markdown: "one mac web")
      try await mac.webMoves(to: sent.head, "one mac")
    }
    try await mac.webTypes("one mac web draft")

    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.markdown == "one mac web draft")
    #expect(try await mac.document().displayMarkdown == "one mac web draft")
    #expect(try await mac.document().syncState == .synced)
  }

  @Test("web text that was set aside can be opened from the history")
  func openSetAsideText() async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try await mac.settledState()
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.type("one!", structural: true, shown: shown)
    try await mac.settle()
    #expect(try await mac.history().contains { $0.text == "one web" })
    try await mac.session.open()
    #expect(try await mac.session.navigate(to: mac.rootNodeId))
    var kept: String?
    for node in try await mac.harness.store.nodes(documentLocalId: mac.localId) {
      if try await mac.session.markdown(at: node.nodeId) == "one web" { kept = node.nodeId }
    }

    #expect(try await mac.session.navigate(to: try #require(kept)))
    #expect(try await mac.document().displayMarkdown == "one web")
    try await mac.settle()
    #expect(await mac.server.documents[mac.documentId]?.markdown == "one web")
  }

  @Test("the session hears when a confirmed title gives the text a new revision")
  func confirmedTitleReachesTheSession() async throws {
    let mac = try await EditorMac(markdown: "one")
    let key = try mac.save("# Two", typedOn: try #require(try await mac.settledState().textRevision))
    try await mac.session.applyPersistedLocalChange(
      markdown: "# Two", selection: nil, structural: true, generation: key.generation,
      preserveAcceptedOrder: true)
    try mac.harness.store.completeOrderedEditorReceipt(
      documentLocalId: mac.localId, receipt: key.receipt)
    try await mac.settle()
    #expect(try await mac.document().syncState == .synced)

    #expect(try await mac.publishTitle("Two", of: "# Two", key))
    try await mac.settle()
    let revision = try await mac.document().draftRevision
    #expect(revision > key.generation)
    for _ in 0..<10_000 where await mac.session.currentState?.textRevision != revision {
      await Task.yield()
    }
    #expect(await mac.session.currentState?.textRevision == revision)
  }

  enum Overwrite: CaseIterable { case draft, commit, undo }

  @Test("a web draft that the Mac's own text replaces on the server stays in the history",
    arguments: Overwrite.allCases, [false, true])
  func replacedOnTheServer(_ overwrite: Overwrite, noticedFirst: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    if overwrite != .undo { try await mac.type("one m") }
    await mac.harness.sync.drainNow()
    try await mac.webTypes("one web")
    if noticedFirst, overwrite != .undo {
      try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
      #expect(try await mac.document().displayMarkdown == "one m")
    }
    switch overwrite {
    case .draft: try await mac.type("one mac")
    case .commit: try await mac.type("one mac", structural: true)
    case .undo: #expect(try await mac.session.undo())
    }
    try await mac.settle()

    let kept = overwrite == .undo ? "" : "one mac"
    #expect(await mac.server.documents[mac.documentId]?.markdown == kept)
    #expect(try await mac.document().displayMarkdown == kept)
    #expect(try await mac.history().filter { $0.text == "one web" }.map(\.origin) == ["server"])
  }

  @Test("newer text of the Mac replaces the Mac's own draft whose reply was lost",
    arguments: [false, true], [false, true])
  func ownDraftIsReplaced(reverted: Bool, relaunched: Bool) async throws {
    var mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    try await mac.type("one!")
    await mac.harness.sync.drainNow()
    #expect(await mac.server.documents[mac.documentId]?.markdown == "one!")
    let text = reverted ? "one" : "one!?"
    try await mac.type(text)
    if relaunched { try await mac.relaunch() }
    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.markdown == text)
    #expect(try await mac.document().displayMarkdown == text)
    #expect(try await !mac.document().holdsServerDraft)
    #expect(try await mac.document().syncState == .synced)
  }

  enum LastSeen: CaseIterable { case start, firstMove, afterOwnMove }

  @Test("a key typed after 20 unseen web versions belongs to the version that was on screen",
    arguments: LastSeen.allCases, [false, true])
  func manyUnseenMoves(_ lastSeen: LastSeen, webWentBack: Bool) async throws {
    let mac = try await EditorMac(markdown: "v0")
    var shown = try await mac.settledState()
    var heads = [shown.head]
    for version in 1...20 {
      heads.append(
        try await mac.server.commitFromOtherClient(
          documentId: mac.documentId, parentNodeId: heads[version - 1], markdown: "v\(version)"))
      try await mac.harness.sync.reconcileHead(localId: mac.localId)
      if lastSeen == .firstMove && version == 1 || lastSeen == .afterOwnMove && version == 2 {
        try await mac.session.open()
        if lastSeen == .afterOwnMove {
          #expect(try await mac.session.navigate(to: heads[1]))
          try await mac.settle()
          heads[2] = heads[1]
        }
        shown = try await mac.settledState()
        #expect(shown.markdown == "v1")
      }
    }
    if webWentBack {
      let first = lastSeen == .start ? 1 : 0
      try await mac.webMoves(to: heads[first], "v\(first)")
      try await mac.harness.sync.reconcileHead(localId: mac.localId)
    }

    try await mac.type(shown.markdown + "!", shown: shown)
    try await mac.session.flush()
    await mac.harness.sync.drainNow()

    let local = try await mac.document()
    let typed = try await mac.harness.store.node(
      documentLocalId: mac.localId, nodeId: local.localHeadNodeId)
    #expect(typed?.parentNodeId == shown.head)
    #expect(local.syncState == .diverged)
    #expect(local.divergedRemoteHeadNodeId == heads[webWentBack ? (lastSeen == .start ? 1 : 0) : 20])
  }
}
