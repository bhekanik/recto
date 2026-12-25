import Foundation
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("a lost reply followed by a web edit")
struct LostReplyTests {
  @Test("is an accepted commit, and a queued undo does not overwrite the web edit",
    arguments: [false, true])
  func fastForwards(undoQueued: Bool) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "lost-reply")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()

    await server.inject([.dropAcknowledgement])
    try await session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    await mac.sync.drainNow()
    let sent = try #require(await session.currentState?.head)
    #expect(await server.documents[seeded.documentId]?.currentNodeId == sent)
    if undoQueued { #expect(try await session.undo()) }
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: sent, markdown: "one mac web")

    let job = try #require(try await mac.store.pendingJobs(documentLocalId: localId).first?.id)
    try await mac.store.deferJob(id: job, retryAfter: -10)
    await mac.sync.drainNow()

    let local = try #require(try await mac.store.document(localId: localId))
    #expect(local.syncState == .synced)
    #expect(local.displayMarkdown == "one mac web")
    #expect(await server.documents[seeded.documentId]?.markdown == "one mac web")
    #expect(try await mac.store.pendingJobs(documentLocalId: localId).isEmpty)
  }

  @Test("of an undo keeps the moves queued behind it", arguments: [false, true])
  func undoLands(redo: Bool) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "lost-undo")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let two = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    #expect(try await session.undo())
    if redo {
      #expect(try await session.redo())
    } else {
      #expect(try await session.undo())
    }

    await server.inject([.dropAcknowledgement])
    await mac.sync.drainNow()
    #expect(await server.documents[seeded.documentId]?.currentNodeId == one)
    let job = try #require(try await mac.store.pendingJobs(documentLocalId: localId).first?.id)
    try await mac.store.deferJob(id: job, retryAfter: -10)
    await mac.sync.drainNow()

    let chosen = redo ? two : seeded.rootNodeId
    #expect(await server.documents[seeded.documentId]?.currentNodeId == chosen)
    let local = try #require(try await mac.store.document(localId: localId))
    #expect(local.localHeadNodeId == chosen)
    #expect(local.syncState == .synced)
  }

  @Test("does not claim the same undo made on the web")
  func webUndoIsNotOurs() async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "web-undo")
    let one = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: one, markdown: "two")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    #expect(try await session.undo())
    #expect(try await session.redo())

    let revision = try #require(await server.documents[seeded.documentId]?.pointerRevision)
    let web = try await server.updateCurrentNodeId(
      documentId: seeded.documentId, currentNodeId: one, markdown: "one", wordCount: 1,
      updatedAt: 0, expectedPointerRevision: revision)
    #expect(web.applied)
    _ = try await server.updateMarkdown(
      documentId: seeded.documentId, markdown: "one, and a web draft", wordCount: 5,
      expectedUpdatedAt: try #require(web.updatedAt), expectedHeadNodeId: one, title: nil)

    await mac.sync.drainNow()
    #expect(await server.documents[seeded.documentId]?.currentNodeId == one)
    #expect(await server.documents[seeded.documentId]?.markdown == "one, and a web draft")
  }
}
