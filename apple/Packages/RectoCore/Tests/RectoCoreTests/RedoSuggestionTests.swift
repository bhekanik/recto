import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("undo and redo stay out of suggestions and kept drafts")
struct RedoSuggestionTests {
  private func openWithNewerChild(origin: String, isContinued: Bool = true) async throws -> (
    session: DocumentSession, suggestion: String
  ) {
    let mac = try Harness(
      directory: Harness.makeDirectory(), transport: InMemoryTransport(), origin: "mac")
    let localId = try await mac.createLocalDocument(title: "redo")
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: nil, origin: "mac", schedulesTimers: false)
    try await session.open()
    try await session.applyLocalChange(markdown: "mine", selection: nil, structural: true)
    let head = try #require(await session.currentState?.head)
    let suggestion = DocNodeRecord(
      documentLocalId: localId, nodeId: ulid(), parentNodeId: head,
      patch: computePatch("mine", "theirs").encoded, origin: origin,
      createdAt: Date().timeIntervalSince1970 * 1000 + 60_000)
    let onTop = DocNodeRecord(
      documentLocalId: localId, nodeId: ulid(), parentNodeId: suggestion.nodeId,
      patch: computePatch("theirs", "theirs, then more").encoded, origin: "mac",
      createdAt: suggestion.createdAt + 1)
    try await mac.store.mergeRemoteNodes(
      documentLocalId: localId, nodes: isContinued ? [suggestion, onTop] : [suggestion])
    try await session.open()
    return (session, suggestion.nodeId)
  }

  @Test("a newer suggestion is never the redo target, and the owner's own edits still are",
    arguments: ["review:user_1", "ai:review:m"])
  func skipsSuggestions(origin: String) async throws {
    for own in ["review-accept", "ai:rewrite", "restore", "ai:review: x"] {
      let (session, _) = try await openWithNewerChild(origin: own)
      #expect(try await session.redo())
      #expect(await session.currentState?.markdown == "theirs")
    }

    let (session, suggestion) = try await openWithNewerChild(origin: origin)
    #expect(await session.currentState?.canRedo == false)
    #expect(try await !session.redo())

    try await session.applyLocalChange(markdown: "mine, more", selection: nil, structural: true)
    #expect(try await session.undo())
    #expect(await session.currentState?.canRedo == true)
    #expect(try await session.redo())
    #expect(await session.currentState?.markdown == "mine, more")

    try await session.navigate(to: suggestion)
    #expect(await session.currentState?.canRedo == false)
    #expect(try await !session.redo(), "a suggestion's descendants are out of reach too")

    let onTop = try #require(await session.historyNodes().first { $0.parentNodeId == suggestion })
    try await session.navigate(to: onTop.nodeId)
    #expect(await session.currentState?.canUndo == true)
    #expect(try await session.undo())
    #expect(await session.currentState?.markdown == "mine", "undo steps past the suggestion")
  }

  @Test("redo goes to the writer's own step, never to a later draft that the server kept")
  func skipsKeptDrafts() async throws {
    let (session, kept) = try await openWithNewerChild(origin: "server", isContinued: false)
    #expect(await session.currentState?.canRedo == false)
    #expect(try await !session.redo())
    try await session.applyLocalChange(markdown: "mine, more", selection: nil, structural: true)
    #expect(try await session.undo())
    #expect(try await session.redo())
    #expect(await session.currentState?.markdown == "mine, more")
    try await session.navigate(to: kept)
    #expect(await session.currentState?.markdown == "theirs")

    let (continued, _) = try await openWithNewerChild(origin: "server")
    #expect(try await continued.redo())
    #expect(await continued.currentState?.markdown == "theirs, then more")
  }

  @Test("the owner's rewrite is undone and redone whatever its instruction says",
    arguments: ["ai:review: x", "ai:review:x", "review:x"])
  func rewriteLabelledReview(origin: String) async throws {
    let mac = try Harness(
      directory: Harness.makeDirectory(), transport: InMemoryTransport(), origin: "mac")
    let localId = try await mac.createLocalDocument(title: "rewrite")
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: nil, origin: "mac", schedulesTimers: false)
    try await session.open()
    try await session.applyLocalChange(markdown: "Very wordy.", selection: nil, structural: true)
    let node = try #require(try await session.applyRewrite(
      expectedMarkdown: "Very wordy.", with: "Wordy.", origin: origin))
    let state = try #require(await session.currentState)
    #expect(state.head == node)
    #expect(state.markdown == "Wordy.")
    #expect(try await session.undo(only: node))
    #expect(await session.currentState?.markdown == "Very wordy.")
    #expect(try await session.redo())
    #expect(await session.currentState?.markdown == "Wordy.")
  }

  @Test("undo has nothing to offer when only suggestions are below")
  func canUndoAgrees() async throws {
    let mac = try Harness(
      directory: Harness.makeDirectory(), transport: InMemoryTransport(), origin: "mac")
    let localId = "only-suggestions"
    try await mac.store.save(
      DocumentRecord(
        localId: localId, title: "t", markdown: "mine", wordCount: 1, localHeadNodeId: "head",
        updatedAt: 1, createdAt: 1))
    try await mac.store.mergeRemoteNodes(
      documentLocalId: localId,
      nodes: [
        DocNodeRecord(
          documentLocalId: localId, nodeId: "root", parentNodeId: nil, patch: "{}",
          snapshot: "theirs", origin: "review:user_1", createdAt: 1),
        DocNodeRecord(
          documentLocalId: localId, nodeId: "head", parentNodeId: "root",
          patch: computePatch("theirs", "mine").encoded, origin: "mac", createdAt: 2),
      ])
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: nil, origin: "mac", schedulesTimers: false)
    try await session.open()
    #expect(await session.currentState?.canUndo == false)
    #expect(try await !session.undo())
  }
}
