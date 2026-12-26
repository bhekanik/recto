import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("a draft that came from the server is not local work")
struct ServerDraftTests {
  private struct Context {
    let server: InMemoryTransport
    let mac: Harness
    let localId: String
    let documentId: String
    let head: String

    func document() async throws -> DocumentRecord {
      try #require(try await mac.store.document(localId: localId))
    }

    func webDraft(_ markdown: String, on head: String? = nil) async throws {
      try await server.writeServerDraft(
        documentId: documentId, markdown: markdown, stampedHeadNodeId: head ?? self.head)
    }

    func readLibrary() async throws {
      try await mac.sync.mirrorLibrary(await server.summaries())
    }
  }

  private func seeded(_ base: String) async throws -> Context {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "server-draft")
    let head = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: base)
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    return Context(
      server: server, mac: mac,
      localId: try #require(try await mac.store.documents().first?.localId),
      documentId: seeded.documentId, head: head)
  }

  @Test("an idle Mac follows the web through a draft, a newer draft and the commit")
  func idleMacFollows() async throws {
    let context = try await seeded("one")
    for draft in ["one two", "one two three"] {
      try await context.webDraft(draft)
      try await context.readLibrary()
      #expect(try await context.document().displayMarkdown == draft)
      #expect(try await context.document().syncState == .synced)
      #expect(try await context.mac.store.unsyncedWorkCount() == 0, "sign-out has nothing to ask about")
    }

    _ = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.head, markdown: "one two three four")
    try await context.readLibrary()

    let local = try await context.document()
    #expect(local.displayMarkdown == "one two three four")
    #expect(local.syncState == .synced)
  }

  @Test("opening and closing over a web draft commits nothing, and undo keeps its text")
  func onlyAnActionCommitsTheWebDraft() async throws {
    let context = try await seeded("one")
    try await context.webDraft("one two")
    try await context.readLibrary()

    let session = try await context.mac.registry.session(for: context.localId)
    #expect(await session.currentState?.markdown == "one two")
    await context.mac.registry.release(context.localId)
    await context.mac.sync.drainNow()

    #expect(await context.server.commitAttempts.isEmpty)
    #expect(try await context.document().syncState == .synced)

    let reopened = try await context.mac.registry.session(for: context.localId)
    #expect(try await reopened.undo())
    #expect(await reopened.currentState?.markdown == "one")
    #expect(try await reopened.redo())
    #expect(await reopened.currentState?.markdown == "one two")
  }

  @Test("a move sees a web draft that arrived just before it", arguments: ["undo", "redo", "jump"])
  func moveSeesTheNewestDraft(_ move: String) async throws {
    let context = try await seeded("one")
    let session = DocumentSession(
      documentLocalId: context.localId, store: context.mac.store, sync: nil, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    try await session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    #expect(try await session.undo())
    for job in try await context.mac.store.pendingJobs(documentLocalId: context.localId) {
      try await context.mac.store.completeJob(id: try #require(job.id))
    }
    let taken = try await context.mac.store.recordServerCopy(
      documentLocalId: context.localId, headNodeId: context.head,
      body: .init(
        markdown: "one web", wordCount: 2, headNodeId: context.head,
        updatedAt: .greatestFiniteMagnitude),
      pointerRevision: .greatestFiniteMagnitude)
    #expect(taken?.holdsServerDraft == true)

    switch move {
    case "undo": #expect(try await session.undo())
    case "redo": #expect(try await session.redo())
    default:
      let root = try #require(await session.historyNodes().first { $0.parentNodeId == nil })
      try await session.navigate(to: root.nodeId)
    }
    var texts: [String] = []
    for node in await session.historyNodes() {
      texts.append(try await session.markdown(at: node.nodeId))
    }
    #expect(texts.contains("one web"))
  }

  @Test("an open window follows the web, and the first local edit makes the text local")
  func openWindowFollowsThenOwns() async throws {
    let context = try await seeded("one")
    let session = DocumentSession(
      documentLocalId: context.localId, store: context.mac.store, sync: context.mac.sync,
      origin: "mac", schedulesTimers: false)
    try await session.open()
    func shows(_ markdown: String) async throws -> Bool {
      for _ in 0..<500 {
        if await session.currentState?.markdown == markdown { return true }
        try await Task.sleep(for: .milliseconds(10))
      }
      return false
    }

    try await context.webDraft("one two")
    try await context.readLibrary()
    #expect(try await shows("one two"))
    try await context.webDraft("one two three")
    try await context.readLibrary()
    #expect(try await shows("one two three"))

    try await session.applyLocalChange(markdown: "one two three!", selection: nil)
    #expect(try await context.document().hasLocalDraft)
    #expect(try await context.mac.store.unsyncedWorkCount() == 2)
    try await context.webDraft("typed on the web meanwhile")
    try await context.readLibrary()
    #expect(try await context.document().displayMarkdown == "one two three!")

    try await session.flush()
    await context.mac.sync.drainNow()
    let remote = try #require(
      try await context.server.getDocument(documentId: context.documentId))
    #expect(remote.markdown == "one two three!")
    #expect(try await context.document().syncState == .synced)
  }

  @Test("a web commit and the draft typed on it can arrive in one read")
  func draftOnANewHeadIsShown() async throws {
    let context = try await seeded("one")
    let next = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.head, markdown: "one two")
    try await context.webDraft("one two three", on: next)
    try await context.readLibrary()

    let local = try await context.document()
    #expect(local.localHeadNodeId == next)
    #expect(local.displayMarkdown == "one two three")
    #expect(local.syncState == .synced)
  }
}
