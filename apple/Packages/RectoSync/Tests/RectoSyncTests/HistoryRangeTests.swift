import Foundation
import RectoStore
import RectoSyncTesting
import Testing

@testable import RectoSync

/// History in pages (ADR-44): the web's rules, plus a place to start again from.
@Suite("history in pages")
struct HistoryRangeTests {
  private struct Open {
    let transport: InMemoryTransport
    let store: RectoStore
    let engine: SyncEngine
    let documentId: String
    let localId: String
    let nodeIds: [String]
  }

  private func waitFor(_ what: String, _ condition: () async throws -> Bool) async throws {
    for _ in 0..<400 {
      if try await condition() { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("timed out waiting for \(what)")
  }

  /// A document of 41 nodes, read in pages of 10 and 4, open and settled.
  private func openLongDocument() async throws -> Open {
    let transport = InMemoryTransport()
    await transport.setPageLimits(settled: 10, open: 4)
    let seeded = await transport.seedDocument(title: "long")
    var nodeIds = [seeded.rootNodeId]
    for index in 1...40 {
      nodeIds.append(
        try await transport.commitFromOtherClient(
          documentId: seeded.documentId, parentNodeId: nodeIds[index - 1],
          markdown: String(repeating: "w ", count: index)))
    }
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    await engine.start()
    try await waitFor("the document") { try await store.documents().count == 1 }
    let localId = try #require(try await store.documents().first?.localId)
    #expect(try await store.nodes(documentLocalId: localId).count == 41)
    await engine.openDocument(localId: localId)
    try await waitFor("the subscription") { await transport.liveSubscriptionCount == 2 }
    return Open(
      transport: transport, store: store, engine: engine, documentId: seeded.documentId,
      localId: localId, nodeIds: nodeIds)
  }

  private func text(_ open: Open) async throws -> String? {
    try await open.store.document(localId: open.localId)?.markdown
  }

  @Test("an open document reads only the new nodes, however long its history is")
  func savesReadTheEnd() async throws {
    let open = try await openLongDocument()
    var head = open.nodeIds[40]
    let before = await open.transport.nodesSent
    for index in 1...12 {
      let markdown = "edit \(index)"
      head = try await open.transport.commitFromOtherClient(
        documentId: open.documentId, parentNodeId: head, markdown: markdown)
      try await waitFor(markdown) { try await text(open) == markdown }
    }
    #expect(await open.transport.nodesSent - before < 12 * 41 / 2)
    #expect(try await open.store.nodes(documentLocalId: open.localId).count == 53)
    await open.engine.stop()
  }

  @Test("opening again starts near the place already read")
  func reopeningReadsTheEnd() async throws {
    let open = try await openLongDocument()
    await open.engine.stop()
    let before = await open.transport.nodesSent

    _ = try await open.transport.commitFromOtherClient(
      documentId: open.documentId, parentNodeId: open.nodeIds[40], markdown: "while away")
    await open.engine.start()
    try await waitFor("the new text") { try await text(open) == "while away" }
    #expect(await open.transport.nodesSent - before < 41)
    await open.engine.stop()
  }

  @Test("a node that lands behind the place already read is not taken for a conflict")
  func lateParentIsFound() async throws {
    let open = try await openLongDocument()
    await open.engine.stop()

    let late = try await open.transport.commitLate(
      documentId: open.documentId, parentNodeId: open.nodeIds[40], markdown: "late",
      justBefore: open.nodeIds[5])
    _ = try await open.transport.commitFromOtherClient(
      documentId: open.documentId, parentNodeId: late, markdown: "late, and more")
    await open.engine.start()
    try await waitFor("the new text") { try await text(open) == "late, and more" }
    #expect(try await open.store.document(localId: open.localId)?.syncState == .synced)
    await open.engine.stop()
  }

  @Test("a late node arrives while its document is open")
  func lateNodeArrivesLive() async throws {
    let open = try await openLongDocument()
    let late = try await open.transport.commitLate(
      documentId: open.documentId, parentNodeId: open.nodeIds[2], markdown: "aside",
      justBefore: open.nodeIds[40])
    try await waitFor("the late node") {
      try await open.store.node(documentLocalId: open.localId, nodeId: late) != nil
    }
    await open.engine.stop()
  }

  @Test("a first download that misses a parent between two pages reads again")
  func downloadFindsLateParent() async throws {
    let transport = InMemoryTransport()
    await transport.setPageLimits(settled: 10, open: 4)
    let seeded = await transport.seedDocument(title: "long")
    var nodeIds = [seeded.rootNodeId]
    for index in 1...20 {
      nodeIds.append(
        try await transport.commitFromOtherClient(
          documentId: seeded.documentId, parentNodeId: nodeIds[index - 1],
          markdown: "edit \(index)"))
    }
    let (early, head) = (nodeIds[5], nodeIds[20])
    await transport.afterNextPage { transport in
      let late = try transport.commitLate(
        documentId: seeded.documentId, parentNodeId: head, markdown: "late", justBefore: early)
      _ = try transport.commitFromOtherClient(
        documentId: seeded.documentId, parentNodeId: late, markdown: "late, and more")
    }
    let store = try RectoStore.inMemory()
    let engine = SyncEngine(store: store, transport: transport, origin: "mac")
    try await engine.hydrate(convexId: seeded.documentId)
    #expect(try await store.documents().first?.markdown == "edit 20")

    try await engine.mirrorLibrary(await transport.summaries())
    let document = try #require(try await store.documents().first)
    #expect(document.syncState == .synced)
    #expect(document.markdown == "late, and more")
    #expect(try await store.nodes(documentLocalId: document.localId).count == 23)
  }
}
