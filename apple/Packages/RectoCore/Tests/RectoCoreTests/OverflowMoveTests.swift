import Foundation
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("moving text between a draft and Overflow")
struct OverflowMoveTests {
  private struct Fixture {
    let directory: URL
    let harness: Harness
    let localId: String
    let session: DocumentSession

    func draft() async throws -> String? { try await harness.store.document(localId: localId)?.markdown }
    func notes() throws -> String { try harness.store.overflow(localId: localId).markdown }
    func head() async throws -> String? { try await harness.store.document(localId: localId)?.localHeadNodeId }
    func nodeCount() async throws -> Int { try await harness.store.nodes(documentLocalId: localId).count }
    func writeNotes(_ markdown: String) throws {
      let generation = try harness.store.overflow(localId: localId).generation
      _ = try harness.store.saveOverflow(localId: localId, markdown: markdown, expectedGeneration: generation)
    }
  }

  private func open(draft: String, notes: String) async throws -> Fixture {
    let directory = Harness.makeDirectory()
    let harness = try Harness(directory: directory, transport: InMemoryTransport())
    let localId = try await harness.createLocalDocument()
    let session = DocumentSession(
      documentLocalId: localId, store: harness.store, sync: nil, origin: "test",
      schedulesTimers: false)
    try await session.open()
    try await session.applyLocalChange(markdown: draft, selection: nil, structural: true)
    let fixture = Fixture(directory: directory, harness: harness, localId: localId, session: session)
    if !notes.isEmpty { try fixture.writeNotes(notes) }
    return fixture
  }

  private func range(of text: String, in markdown: String) -> NSRange {
    (markdown as NSString).range(of: text)
  }

  @Test("stash and restore are one history step each, and undo reverses both buffers")
  func stashRestoreUndo() async throws {
    let draft = "Keep.\n\nCut.\n\nEnd."
    let f = try await open(draft: draft, notes: "note")
    defer { try? FileManager.default.removeItem(at: f.directory) }
    let beforeStash = try #require(try await f.head())
    let nodes = try await f.nodeCount()

    #expect(try await f.session.moveToOverflow(expectedMarkdown: draft, range: range(of: "Cut.\n\n", in: draft)))
    #expect(try await f.draft() == "Keep.\n\nEnd.")
    #expect(try f.notes() == "note\n\nCut.\n\n")
    #expect(try await f.nodeCount() == nodes + 1)

    let stashed = try f.harness.store.overflow(localId: f.localId)
    let notesRange = range(of: "Cut.\n\n", in: stashed.markdown)
    #expect(try await f.session.moveFromOverflow(
      expectedMarkdown: "Keep.\n\nEnd.", replacing: NSRange(location: 7, length: 0),
      notesText: "Cut.\n\n", notesLocation: notesRange.location, notesGeneration: stashed.generation))
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "note\n\n")
    let afterRestore = try #require(try await f.head())

    #expect(try await f.session.undo())
    #expect(try await f.draft() == "Keep.\n\nEnd.")
    #expect(try f.notes() == "note\n\nCut.\n\n")
    #expect(try await f.session.undo())
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "note")
    #expect(try await f.session.redo())
    #expect(try await f.draft() == "Keep.\n\nEnd.")
    #expect(try f.notes() == "note\n\nCut.\n\n")

    // A history jump crosses both moves in one transaction.
    try await f.session.navigate(to: afterRestore)
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "note\n\n")
    try await f.session.navigate(to: beforeStash)
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "note")
  }

  @Test("a stash and a restore are stored whether or not the server has the text on screen", arguments: [true, false])
  func movesAroundAcknowledgement(acknowledged: Bool) async throws {
    let f = try await open(draft: "Keep.", notes: "")
    defer { try? FileManager.default.removeItem(at: f.directory) }
    try await f.harness.type("Keep. Cut.", in: f.session, localId: f.localId, acknowledged: acknowledged)
    #expect(try await f.session.moveToOverflow(
      expectedMarkdown: "Keep. Cut.", range: range(of: " Cut.", in: "Keep. Cut.")))
    #expect(try f.notes() == " Cut.")

    #expect(try await f.harness.store.document(localId: f.localId)?.displayMarkdown == "Keep.")
    try await f.harness.type("Keep it.", in: f.session, localId: f.localId, acknowledged: acknowledged)
    let generation = try f.harness.store.overflow(localId: f.localId).generation
    #expect(try await f.session.moveFromOverflow(
      expectedMarkdown: "Keep it.", replacing: NSRange(location: 8, length: 0),
      notesText: " Cut.", notesLocation: 0, notesGeneration: generation))
    #expect(try await f.harness.store.document(localId: f.localId)?.displayMarkdown == "Keep it. Cut.")
    #expect(try f.notes().isEmpty)
  }

  @Test("notes typed after a stash survive its undo, and edited stashed text is never duplicated")
  func independentNotes() async throws {
    let draft = "Keep. Cut."
    let f = try await open(draft: draft, notes: "note")
    defer { try? FileManager.default.removeItem(at: f.directory) }

    #expect(try await f.session.moveToOverflow(expectedMarkdown: draft, range: range(of: " Cut.", in: draft)))
    #expect(try f.notes() == "note\n\n Cut.")
    try f.writeNotes("idea\nnote\n\n Cut.")

    #expect(try await f.session.undo())
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "idea\nnote")
    #expect(try await f.session.redo())
    #expect(try await f.draft() == "Keep.")
    #expect(try f.notes() == "idea\nnote\n\n Cut.")

    try f.writeNotes("idea\nnote\n\n Cut!")
    #expect(try await f.session.undo())
    #expect(try await f.draft() == draft)
    #expect(try f.notes() == "idea\nnote\n\n Cut!")
    #expect(try await f.session.redo())
    #expect(try f.notes() == "idea\nnote\n\n Cut!")
  }

  @Test("a stale selection, a changed note or a full Overflow refuses without writing")
  func refusals() async throws {
    let draft = "Keep. Cut."
    let f = try await open(draft: draft, notes: "note")
    defer { try? FileManager.default.removeItem(at: f.directory) }
    let nodes = try await f.nodeCount()

    #expect(try await f.session.moveToOverflow(expectedMarkdown: "Keep. Cut!", range: NSRange(location: 5, length: 5)) == false)
    let generation = try f.harness.store.overflow(localId: f.localId).generation
    await #expect(throws: OverflowError.self) {
      try await f.session.moveFromOverflow(
        expectedMarkdown: draft, replacing: NSRange(location: 0, length: 0),
        notesText: "note", notesLocation: 0, notesGeneration: generation - 1)
    }
    try f.writeNotes(String(repeating: "x", count: 65_530))
    await #expect(throws: OverflowError.self) {
      try await f.session.moveToOverflow(expectedMarkdown: draft, range: range(of: " Cut.", in: draft))
    }
    #expect(try await f.draft() == draft)
    #expect(try await f.nodeCount() == nodes)
    #expect(try f.notes() == String(repeating: "x", count: 65_530))
  }

  @Test("a relaunch after a stash finds both halves and both queued for sync")
  func relaunch() async throws {
    let draft = "Keep. Cut."
    let f = try await open(draft: draft, notes: "")
    defer { try? FileManager.default.removeItem(at: f.directory) }
    #expect(try await f.session.moveToOverflow(expectedMarkdown: draft, range: range(of: " Cut.", in: draft)))

    let reopened = try Harness(directory: f.directory, transport: InMemoryTransport())
    #expect(try await reopened.store.document(localId: f.localId)?.markdown == "Keep.")
    #expect(try reopened.store.overflow(localId: f.localId).markdown == " Cut.")
    #expect(try await reopened.store.documentsWithUnsyncedOverflow().map(\.localId) == [f.localId])
    #expect(try await reopened.store.pendingJobs().contains { $0.kind == .commitEdit })
  }

  @Test("ending a conflict on the web's branch loses no moved text", arguments: [false, true])
  func conflictKeepsMovedText(throughHistory: Bool) async throws {
    let directory = Harness.makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "moves")
    let base = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "Keep.")
    let harness = try Harness(directory: directory, transport: server)
    try await harness.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await harness.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: harness.store, sync: harness.sync, origin: "test",
      schedulesTimers: false)
    try await session.open()
    func notes() throws -> String { try harness.store.overflow(localId: localId).markdown }

    let empty = try harness.store.overflow(localId: localId)
    _ = try harness.store.saveOverflow(
      localId: localId, markdown: "Back.", expectedGeneration: empty.generation)
    try await session.applyLocalChange(markdown: "Keep. Cut.", selection: nil, structural: true)
    #expect(try await session.moveToOverflow(
      expectedMarkdown: "Keep. Cut.", range: range(of: " Cut.", in: "Keep. Cut.")))
    let stashed = try harness.store.overflow(localId: localId)
    #expect(try await session.moveFromOverflow(
      expectedMarkdown: "Keep.", replacing: NSRange(location: 5, length: 0),
      notesText: "Back.", notesLocation: range(of: "Back.", in: stashed.markdown).location,
      notesGeneration: stashed.generation))
    let mine = try #require(await session.currentState?.head)
    #expect(try !notes().contains("Back."))

    let web = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: base, markdown: "Web.")
    try await harness.sync.reconcileHead(localId: localId)
    try #require(try await harness.store.document(localId: localId)?.syncState == .diverged)
    if throughHistory {
      try await session.navigate(to: web)
    } else {
      try await session.resolveDivergenceKeepingRemote()
    }

    #expect(try await harness.store.document(localId: localId)?.markdown == "Web.")
    #expect(try notes().components(separatedBy: "Back.").count == 2)
    #expect(try notes().components(separatedBy: "Cut.").count == 2)

    try await session.navigate(to: mine)
    #expect(try !notes().contains("Back."))
    #expect(try notes().components(separatedBy: "Cut.").count == 2)
  }
}
