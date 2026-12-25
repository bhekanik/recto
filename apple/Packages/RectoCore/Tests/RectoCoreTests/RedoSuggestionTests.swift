import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("redo stays out of suggestions")
struct RedoSuggestionTests {
  private func openWithNewerChild(origin: String) async throws -> (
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
    try await mac.store.mergeRemoteNodes(documentLocalId: localId, nodes: [suggestion, onTop])
    try await session.open()
    return (session, suggestion.nodeId)
  }

  @Test("a newer suggestion is never the redo target, and the owner's own edits still are",
    arguments: ["review:user_1", "ai:review:m"])
  func skipsSuggestions(origin: String) async throws {
    for own in ["review-accept", "ai:rewrite", "restore"] {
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
  }
}
