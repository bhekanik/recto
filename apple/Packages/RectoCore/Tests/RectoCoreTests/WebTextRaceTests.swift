import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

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
    arguments: [false, true])
  func editOverAnUnseenDraft(structural: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try #require(await mac.session.currentState)
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.session.open()
    #expect(await mac.session.currentState?.markdown == "one web")

    try await mac.type("one!", structural: structural, shown: shown)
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

  @Test("web text that was set aside can be opened from the history before the Mac's edit is confirmed")
  func openSetAsideText() async throws {
    let mac = try await EditorMac(markdown: "one")
    let shown = try await mac.settledState()
    try await mac.webTypes("one web")
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
    try await mac.type("one!", structural: true, shown: shown)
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

  @Test("the Mac's own draft whose reply was lost is not kept as web text", arguments: [false, true])
  func ownDraftIsNotWebText(reverted: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    await mac.server.inject([.dropAcknowledgement])
    try await mac.type("one m")
    await mac.harness.sync.drainNow()
    #expect(await mac.server.documents[mac.documentId]?.markdown == "one m")
    let text = reverted ? "one" : "one mac"
    try await mac.type(text)
    try await mac.settle()

    #expect(await mac.server.documents[mac.documentId]?.markdown == text)
    #expect(try await mac.document().displayMarkdown == text)
    #expect(try await !mac.history().contains { $0.origin == "server" && $0.text == "one m" })
  }

  @Test("a key typed after 20 unseen web versions still asks when the web went back to the first",
    arguments: [false, true])
  func manyUnseenMoves(webWentBack: Bool) async throws {
    let mac = try await EditorMac(markdown: "v0")
    let shown = try #require(await mac.session.currentState)
    var heads = [shown.head]
    for version in 1...20 {
      heads.append(
        try await mac.server.commitFromOtherClient(
          documentId: mac.documentId, parentNodeId: heads[version - 1], markdown: "v\(version)"))
      try await mac.harness.sync.reconcileHead(localId: mac.localId)
    }
    if webWentBack {
      try await mac.webMoves(to: heads[1], "v1")
      try await mac.harness.sync.reconcileHead(localId: mac.localId)
    }

    try await mac.type("v0!", shown: shown)
    try await mac.session.flush()
    await mac.harness.sync.drainNow()

    let local = try await mac.document()
    #expect(local.syncState == .diverged)
    #expect(local.divergedRemoteHeadNodeId == heads[webWentBack ? 1 : 20])
    for _ in 0..<10_000 where await mac.session.currentState?.divergence == nil {
      await Task.yield()
    }
    #expect(await mac.session.currentState?.divergence?.baseNodeId == heads[0])
  }
}
