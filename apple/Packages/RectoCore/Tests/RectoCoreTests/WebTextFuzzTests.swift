import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

private struct SeededNumbers: RandomNumberGenerator {
  var state: UInt64

  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var mixed = state
    mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
    mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
    return mixed ^ (mixed >> 31)
  }
}

@Suite("random web and Mac work on one document")
struct WebTextFuzzTests {
  enum Step: CaseIterable {
    case key, twoKeys, paste, rewrite, look, pause, flush, undo, redo, jump, sync, sync2, offline, lostReply
    case webDraft, webDraft2, webCommit, webUndo, keepMine, keepTheirs, relaunch, wording, assist
    case crash, otherWindow
  }

  @Test("no word typed on either side goes without a copy in the history", arguments: 1...250)
  func keepsEveryWord(seed: Int) async throws {
    var numbers = SeededNumbers(state: UInt64(seed) &* 7919)
    var mac = try await EditorMac(markdown: "start")
    var screen = try await mac.settledState()
    var words: [String] = []
    var log: [String] = []

    for index in 0..<40 {
      let step = try #require(Step.allCases.randomElement(using: &numbers))
      let word = "w\(index)."
      log.append("\(index) \(step)")
      do {
        switch step {
        case .key, .paste:
          words.append(word)
          screen = try await mac.type(
            screen.markdown + " " + word, structural: step == .paste, shown: screen)
        case .twoKeys:
          words.append(word)
          let first = screen.markdown + " w\(index)"
          let one = try mac.save(first, typedOn: try #require(screen.textRevision))
          let two = try mac.save(first + ".", typedOn: one.generation)
          try await mac.process(first, structural: false, one)
          try await mac.process(first + ".", structural: false, two)
          screen = try await mac.settledState()
        case .rewrite:
          words.append(word)
          screen = try await mac.type(
            word, structural: try await !showsWebDraft(mac, screen), shown: screen)
        case .wording:
          let end = NSRange(location: (screen.markdown as NSString).length, length: 0)
          if try await mac.session.applyWriting(
            expectedMarkdown: screen.markdown, replacing: end, with: " " + word, writing: WritingState())
          {
            words.append(word)
            #expect(try await mac.document().displayMarkdown == screen.markdown + " " + word)
          }
          screen = try await mac.settledState()
        case .assist:
          if try await mac.session.applyRewrite(
            expectedMarkdown: screen.markdown, with: screen.markdown + " " + word, origin: "ai:x") != nil
          {
            words.append(word)
            #expect(try await mac.document().displayMarkdown == screen.markdown + " " + word)
          }
          screen = try await mac.settledState()
        case .look: screen = try await mac.settledState()
        case .pause: mac.clock.advance(by: 600)
        case .flush: try await mac.session.flush()
        case .undo: _ = try await mac.session.undo()
        case .redo: _ = try await mac.session.redo()
        case .jump:
          let node = try #require(await mac.session.historyNodes().randomElement(using: &numbers))
          _ = try await mac.session.navigate(to: node.nodeId)
        case .sync, .sync2: try await sync(mac)
        case .offline:
          await mac.server.inject([.offline])
          await mac.harness.sync.drainNow()
        case .lostReply:
          await mac.server.inject([.dropAcknowledgement])
          await mac.harness.sync.drainNow()
        case .webDraft, .webDraft2:
          words.append(word)
          try await mac.webTypes(try await webText(mac) + " " + word)
        case .webCommit:
          words.append(word)
          try await webCommits(mac, try await webText(mac) + " " + word)
        case .webUndo:
          await mac.server.inject([])
          try await webCommits(mac, try await webText(mac))
          let head = await mac.server.documents[mac.documentId]?.currentNodeId
          let nodes = await mac.server.nodes[mac.documentId] ?? []
          guard let parent = nodes.first(where: { $0.nodeId == head })?.parentNodeId else { break }
          try await mac.webMoves(
            to: parent,
            try await mac.server.materializeRemote(documentId: mac.documentId, nodeId: parent))
        case .keepMine, .keepTheirs: try await settleConflict(mac, keepingMine: step == .keepMine)
        case .relaunch: try await mac.relaunch()
        case .crash:
          words.append(word)
          let kept = try await showsWebDraft(mac, screen) ? "" : screen.markdown + " "
          _ = try mac.save(kept + word, typedOn: try #require(screen.textRevision))
          try await mac.relaunch()
        case .otherWindow:
          words.append(word)
          let kept = try await showsWebDraft(mac, screen) ? "" : screen.markdown + " "
          let text = kept + word
          let key = try mac.save(text, typedOn: try #require(screen.textRevision))
          let node = try #require(await mac.session.historyNodes().randomElement(using: &numbers))
          _ = try await mac.session.navigate(to: node.nodeId)
          try await mac.process(text, structural: numbers.next().isMultiple(of: 2), key)
        }
        if [.undo, .redo, .jump, .keepMine, .keepTheirs, .relaunch, .crash, .otherWindow]
          .contains(step)
        {
          screen = try await mac.settledState()
        }
      } catch {
        Issue.record("seed \(seed): \(error)\n\(log.joined(separator: "\n"))")
        return
      }
    }

    await mac.server.inject([])
    var agree = false
    for round in 0..<10 where !agree {
      try await mac.session.flush()
      try await sync(mac)
      try await settleConflict(mac, keepingMine: round.isMultiple(of: 2))
      try await sync(mac)
      let local = try await mac.document()
      let remote = await mac.server.documents[mac.documentId]
      agree =
        try await mac.harness.store.pendingJobs(documentLocalId: mac.localId).isEmpty
        && local.syncState == .synced && local.displayMarkdown == remote?.markdown
    }
    let end = try await mac.document()
    let remote = await mac.server.documents[mac.documentId]
    #expect(
      agree,
      "seed \(seed): \(end) differs from \(String(describing: remote))\n\(log.joined(separator: "\n"))")

    var texts = try await mac.history().map(\.text)
    texts.append(try await mac.document().displayMarkdown)
    for node in await mac.server.nodes[mac.documentId] ?? [] {
      texts.append(
        try await mac.server.materializeRemote(documentId: mac.documentId, nodeId: node.nodeId))
    }
    let lost = words.filter { word in !texts.contains { $0.contains(word) } }
    #expect(lost.isEmpty, "seed \(seed)\n\(log.joined(separator: "\n"))")
  }

  private func sync(_ mac: EditorMac) async throws {
    try await mac.settle()
    try await mac.harness.sync.mirrorLibrary(await mac.server.summaries())
  }

  private func showsWebDraft(_ mac: EditorMac, _ screen: DocumentState) async throws -> Bool {
    let document = try await mac.document()
    return document.holdsServerDraft && screen.textRevision == document.draftRevision
  }

  private func webText(_ mac: EditorMac) async throws -> String {
    try #require(await mac.server.documents[mac.documentId]?.markdown)
  }

  private func webCommits(_ mac: EditorMac, _ markdown: String) async throws {
    let head = try #require(await mac.server.documents[mac.documentId]?.currentNodeId)
    guard try await mac.server.materializeRemote(documentId: mac.documentId, nodeId: head) != markdown
    else { return }
    _ = try await mac.server.commitFromOtherClient(
      documentId: mac.documentId, parentNodeId: head, markdown: markdown)
  }

  private func settleConflict(_ mac: EditorMac, keepingMine: Bool) async throws {
    guard try await mac.document().syncState == .diverged else { return }
    if keepingMine {
      try await mac.session.resolveDivergenceKeepingLocal()
    } else {
      try await mac.session.resolveDivergenceKeepingRemote()
    }
  }
}
