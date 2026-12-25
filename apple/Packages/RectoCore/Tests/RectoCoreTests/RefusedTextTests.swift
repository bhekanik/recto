import Foundation
import RectoHistory
import RectoStore
import RectoSync
import RectoSyncTesting
import Testing

@testable import RectoCore

@Suite("text the server refuses as too large")
struct RefusedTextTests {
  private struct Context {
    let server: InMemoryTransport
    let mac: Harness
    let session: DocumentSession
    let localId: String
    let documentId: String
    let refused: String

    func remote() async throws -> InMemoryTransport.Document {
      try #require(await server.documents[documentId])
    }
  }

  private func refused() async throws -> Context {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "refused")
    _ = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      schedulesTimers: false)
    try await session.open()
    await server.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
    try await session.applyLocalChange(markdown: "one HUGE", selection: nil, structural: true)
    await mac.sync.drainNow()
    #expect(try await mac.store.document(localId: localId)?.syncState == .failed)
    return Context(
      server: server, mac: mac, session: session, localId: localId,
      documentId: seeded.documentId, refused: try #require(await session.currentState?.head))
  }

  @Test("later edits reach the server in order and the refused text stays in the history")
  func laterEditsArrive() async throws {
    let context = try await refused()
    let session = context.session
    try await session.applyLocalChange(markdown: "one small", selection: nil, structural: true)
    try await session.applyLocalChange(markdown: "one small two", selection: nil, structural: true)
    #expect(try await session.undo())
    try await session.applyLocalChange(markdown: "one small three", selection: nil, structural: true)
    await context.mac.sync.drainNow()

    let remote = try await context.remote()
    #expect(remote.markdown == "one small three")
    #expect(
      try await context.server.materializeRemote(
        documentId: context.documentId, nodeId: remote.currentNodeId) == "one small three")
    let nodes = try #require(await context.server.nodes[context.documentId])
    var uploaded: [String] = []
    for node in nodes {
      uploaded.append(
        try await context.server.materializeRemote(
          documentId: context.documentId, nodeId: node.nodeId))
    }
    #expect(uploaded == ["", "one", "one small", "one small two", "one small three"])
    let local = try #require(try await context.mac.store.document(localId: context.localId))
    #expect(local.syncState == .synced)
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)
    #expect(try await session.markdown(at: context.refused) == "one HUGE")
  }

  @Test("a queue stuck before this fix drains after a relaunch")
  func stuckQueueRecovers() async throws {
    let context = try await refused()
    let job = try #require(
      try await context.mac.store.pendingJobs(documentLocalId: context.localId).first)
    #expect(job.lastError == "too_large: too big")
    let offline = DocumentSession(
      documentLocalId: context.localId, store: context.mac.store, sync: nil, origin: "mac",
      schedulesTimers: false)
    try await offline.open()
    try await offline.applyLocalChange(markdown: "one small", selection: nil, structural: true)

    let relaunched = SyncEngine(
      store: context.mac.store, transport: context.server, origin: "mac")
    await relaunched.start()
    await relaunched.drainNow()
    await relaunched.stop()
    #expect(try await context.remote().markdown == "one small")
  }

  @Test("undoing the refused text frees the queue, and a jump back to it sends a new node")
  func jumpBackToRefusedText() async throws {
    let context = try await refused()
    #expect(try await context.session.undo())
    await context.mac.sync.drainNow()
    #expect(try await context.remote().markdown == "one")
    #expect(try await context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty)

    try await context.session.navigate(to: context.refused)
    #expect(await context.session.currentState?.markdown == "one HUGE")
    await context.mac.sync.drainNow()
    #expect(try await context.remote().markdown == "one HUGE")
    #expect(try await context.mac.store.document(localId: context.localId)?.syncState == .synced)
  }
}
