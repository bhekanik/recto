import ClerkKit
import Foundation
import RectoAuth
import RectoHistory
import RectoStore
import RectoSync
import Testing

@testable import RectoCore

/// Live tests against the dev Convex deployment.
///
/// The suite is *skipped*, not failed, unless the environment supplies a
/// deployment and a Clerk publishable key — a plain `swift test` on this package
/// has to stay green. Sign-in uses Clerk's `+clerk_test` address and the fixed
/// `424242` code, which needs no mailbox and no `CLERK_SECRET_KEY`.
///
///   RECTO_CONVEX_URL=https://<deployment>.convex.cloud \
///   RECTO_CLERK_PUBLISHABLE_KEY=pk_test_… \
///   swift test --filter LiveConvex
///
/// Every document it creates is titled `native-spike-…` and deleted in the same
/// test, so a failure leaves at most one row behind on a shared deployment.
struct LiveConfig {
  let convexURL: String
  let publishableKey: String
  let email: String
  let code: String

  static func fromEnvironment() -> LiveConfig? {
    let environment = ProcessInfo.processInfo.environment
    guard let convexURL = environment["RECTO_CONVEX_URL"],
      let publishableKey = environment["RECTO_CLERK_PUBLISHABLE_KEY"]
    else { return nil }
    return LiveConfig(
      convexURL: convexURL,
      publishableKey: publishableKey,
      email: environment["RECTO_TEST_EMAIL"] ?? "recto-e2e+clerk_test@example.com",
      code: environment["RECTO_TEST_CODE"] ?? "424242")
  }
}

/// Gate for the suite's `.enabled(if:)` trait.
enum LiveConvexEnvironment {
  static var isConfigured: Bool { LiveConfig.fromEnvironment() != nil }
}

/// One signed-in transport, shared by every test in the suite: Clerk refuses to
/// be configured twice in a process. Each call still gets its own local mirror.
actor LiveClient {
  static let shared = LiveClient()

  private var sharedClient: (auth: RectoAuth, transport: ConvexTransport)?

  func connect(_ config: LiveConfig, directory: URL) async throws -> (
    store: RectoStore, sync: SyncEngine, transport: ConvexTransport
  ) {
    let transport: ConvexTransport
    if let sharedClient {
      transport = sharedClient.transport
    } else {
      await MainActor.run { RectoAuth.configureClerk(publishableKey: config.publishableKey) }
      let auth = await RectoAuth(store: try RectoStore.inMemory(), features: .current)
      await auth.start()

      if await auth.status.userId == nil {
        var challenge = try await auth.signInWithEmailCode(emailAddress: config.email)
        try await challenge.verify(code: config.code)
        // The session takes a moment to become active after verification.
        for _ in 0..<50 where await auth.status.userId == nil {
          try await Task.sleep(for: .milliseconds(100))
        }
      }

      transport = await ConvexTransport(
        deploymentURL: config.convexURL, authProvider: await auth.convexAuthProvider)
      guard await transport.loginFromCache() else {
        throw LiveError.convexLoginFailed
      }
      sharedClient = (auth, transport)
    }

    let store = try RectoStore(url: directory.appending(path: "recto.sqlite"))
    let sync = SyncEngine(store: store, transport: transport, origin: "integration-test")
    return (store, sync, transport)
  }

  enum LiveError: Error { case convexLoginFailed }
}

@Suite(
  "LiveConvex", .serialized,
  .enabled(
    if: LiveConvexEnvironment.isConfigured,
    "set RECTO_CONVEX_URL and RECTO_CLERK_PUBLISHABLE_KEY to run the live Convex tests"))
struct LiveConvexTests {
  @Test("an offline library document reaches Convex with exact Markdown")
  func offlineLibraryJourney() async throws {
    let config = try #require(LiveConfig.fromEnvironment())
    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
      .appending(path: "recto-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }
    let (store, sync, transport) = try await LiveClient.shared.connect(
      config, directory: directory)

    let library = DocumentLibrary(store: store, sync: nil, origin: "integration-test")
    let title = "native-spike-\(UUID().uuidString.prefix(8))"
    let local = try await library.createDocument(title: title)
    let session = DocumentSession(
      documentLocalId: local.localId, store: store, sync: nil, origin: "integration-test",
      schedulesTimers: false)
    try await session.open()
    let markdown = "# Offline → online\n\nUnicode: café · 中文 · 🚀\n"
    try await session.applyLocalChange(markdown: markdown, selection: nil, structural: true)
    await session.close()

    await sync.drainNow()
    let mirrored = try #require(try await store.document(localId: local.localId))
    let convexId = try #require(mirrored.convexId)
    defer { Task { try? await transport.remove(documentId: convexId) } }
    let remote = try #require(try await transport.getDocument(documentId: convexId))
    #expect(remote.markdown == markdown)
    #expect(try await store.pendingJobs(documentLocalId: local.localId).isEmpty)
  }

  @Test("create, commit, undo and delete a document against the dev deployment")
  func roundTrip() async throws {
    let config = try #require(LiveConfig.fromEnvironment())

    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
      .appending(path: "recto-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }

    let (store, sync, transport) = try await LiveClient.shared.connect(
      config, directory: directory)

    let title = "native-spike-\(UUID().uuidString.prefix(8))"
    let documentUuid = UUID().uuidString
    let created = try await transport.createDocument(
      title: title, documentUuid: documentUuid)
    defer {
      Task { try? await transport.remove(documentId: created.documentId) }
    }

    let _: ConvexVoid = try await transport.mutation(
      ConvexFunction.documentsCreate, args: ["documentUuid": .string(documentUuid)])

    let appended = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "off-head").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "off-head", wordCount: 1, expectedHeadNodeId: created.rootNodeId,
      clientMutationId: ulid())
    try await transport.appendNode(documentId: created.documentId, node: appended)
    try await transport.rename(documentId: created.documentId, title: "\(title)-renamed")
    #expect(try await transport.getDocument(documentId: created.documentId)?.title == "\(title)-renamed")
    try await transport.recordWritingStat(date: "2026-12-27", words: 12)

    // Mirror it, then edit through the real session/outbox path.
    try await sync.mirrorLibrary([
      RemoteDocumentSummary(id: created.documentId, title: title, wordCount: 0, updatedAt: 0)
    ])
    let local = try #require(
      try await store.documents().first { $0.convexId == created.documentId })

    let session = DocumentSession(
      documentLocalId: local.localId, store: store, sync: sync, origin: "integration-test",
      schedulesTimers: false)
    try await session.open()
    try await session.applyLocalChange(
      markdown: "Live round trip 😀", selection: NodeSelection(anchor: 3, head: 3),
      structural: true)
    try await session.applyLocalChange(
      markdown: "Live round trip 😀 with more", selection: nil, structural: true)
    await sync.drainNow()

    let remote = try #require(try await transport.getDocument(documentId: created.documentId))
    #expect(remote.markdown == "Live round trip 😀 with more")
    #expect(try await store.pendingJobs(documentLocalId: local.localId).isEmpty)

    // Undo is a pointer move; the server head follows.
    #expect(try await session.undo())
    await sync.drainNow()
    let afterUndo = try #require(try await transport.getDocument(documentId: created.documentId))
    #expect(afterUndo.markdown == "Live round trip 😀")

    // The whole DAG is on the server, including the branch we undid past.
    let nodes = try await transport.history(documentId: created.documentId).nodes
    #expect(nodes.count == 4)
    #expect(nodes.contains { $0.nodeId == appended.nodeId })

    let _: ConvexVoid = try await transport.mutation(
      ConvexFunction.documentsRemove, args: ["documentId": .string(created.documentId)])
    #expect(try await transport.getDocument(documentId: created.documentId) == nil)
  }

  @Test("a stale expectedHeadNodeId is answered with a divergence, not a lost node")
  func divergenceAgainstTheRealServer() async throws {
    let config = try #require(LiveConfig.fromEnvironment())

    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
      .appending(path: "recto-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }
    let (_, _, transport) = try await LiveClient.shared.connect(config, directory: directory)

    let title = "native-spike-\(UUID().uuidString.prefix(8))"
    let created = try await transport.createDocument(
      title: title, documentUuid: UUID().uuidString)
    defer { Task { try? await transport.remove(documentId: created.documentId) } }

    let first = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "first").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "first", wordCount: 1, expectedHeadNodeId: created.rootNodeId,
      clientMutationId: ulid())
    let firstResponse = try await transport.commitEdit(first)
    #expect(
      firstResponse.outcome
        == .committed(
          headNodeId: first.nodeId, updatedAt: firstResponse.updatedAt ?? 0,
          pointerRevision: firstResponse.pointerRevision, isReplay: false))
    // The deployed backend carries a monotonic pointer revision (PR #1).
    #expect((firstResponse.pointerRevision ?? 0) > 0)

    // A second client that still thinks the root is the head.
    let stale = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "second").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "second", wordCount: 1, expectedHeadNodeId: created.rootNodeId,
      clientMutationId: ulid())
    let staleResponse = try await transport.commitEdit(stale)
    #expect(
      staleResponse.outcome
        == .diverged(
          remoteHeadNodeId: first.nodeId,
          remotePointerRevision: staleResponse.remotePointerRevision))

    // The rejected commit's NODE still landed — that is what makes losing text
    // impossible; only the pointer was contended.
    let nodes = try await transport.history(documentId: created.documentId).nodes
    #expect(nodes.contains { $0.nodeId == stale.nodeId })

    // Replaying the first commit's key returns its original answer.
    let replay = try await transport.commitEdit(first)
    #expect(replay.committed)
    #expect(replay.headNodeId == first.nodeId)

    try await transport.remove(documentId: created.documentId)
  }

  @Test("the deployed server refuses a mis-parented node")
  func liveMisparentedCommitIsRefused() async throws {
    let config = try #require(LiveConfig.fromEnvironment())
    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
      .appending(path: "recto-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }
    let (_, _, transport) = try await LiveClient.shared.connect(config, directory: directory)

    let title = "native-spike-\(UUID().uuidString.prefix(8))"
    let created = try await transport.createDocument(
      title: title, documentUuid: UUID().uuidString)
    defer { Task { try? await transport.remove(documentId: created.documentId) } }

    let first = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "first").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "first", wordCount: 1, expectedHeadNodeId: created.rootNodeId,
      clientMutationId: ulid())
    #expect(try await transport.commitEdit(first).committed)

    // Parent says root, expected head says the node that landed. PR #11 throws
    // rather than inserting a node nothing could ever materialize.
    let misparented = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "confused").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "confused", wordCount: 1, expectedHeadNodeId: first.nodeId,
      clientMutationId: ulid())
    // The rule lives in convex/documents.ts ("node.parentNodeId must equal
    // expectedHeadNodeId"); the deployed server refuses the node outright.
    await #expect(throws: (any Error).self) { _ = try await transport.commitEdit(misparented) }

    let nodes = try await transport.history(documentId: created.documentId).nodes
    #expect(!nodes.contains { $0.nodeId == misparented.nodeId })
    #expect(nodes.count == 2)

    try await transport.remove(documentId: created.documentId)
  }

  @Test("the deployed server replays an already-head commit as a success")
  func liveAlreadyHeadReplay() async throws {
    let config = try #require(LiveConfig.fromEnvironment())
    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
      .appending(path: "recto-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }
    let (_, _, transport) = try await LiveClient.shared.connect(config, directory: directory)

    let title = "native-spike-\(UUID().uuidString.prefix(8))"
    let created = try await transport.createDocument(
      title: title, documentUuid: UUID().uuidString)
    defer { Task { try? await transport.remove(documentId: created.documentId) } }

    let commit = CommitEditRequest(
      documentId: created.documentId, nodeId: ulid(), parentNodeId: created.rootNodeId,
      patch: computePatch("", "landed").encoded, snapshot: nil, selection: nil,
      origin: "integration-test", createdAt: Date().timeIntervalSince1970 * 1000,
      markdown: "landed", wordCount: 1, expectedHeadNodeId: created.rootNodeId,
      clientMutationId: ulid())
    #expect(try await transport.commitEdit(commit).committed)

    // A pointer move in between advances the revision without changing the head
    // — the case that used to turn a lost answer into a spurious divergence.
    // It goes through the deployed compare-and-set, with the revision the commit
    // just handed back, and with a timestamp the WALL-CLOCK rule would refuse:
    // that is what proves the deployment reads the revision and not the clock.
    let afterCommit = try #require(
      try await transport.getDocument(documentId: created.documentId))
    let move = try await transport.updateCurrentNodeId(
      documentId: created.documentId, currentNodeId: commit.nodeId, markdown: "landed",
      wordCount: 1, updatedAt: afterCommit.updatedAt - 600_000,
      expectedPointerRevision: afterCommit.pointerRevision)
    #expect(move.applied, "the deployment compares revisions, not clocks")

    // And a revision the server has moved past is refused, with the head that won.
    let stale = try await transport.updateCurrentNodeId(
      documentId: created.documentId, currentNodeId: created.rootNodeId, markdown: "",
      wordCount: 0, updatedAt: Date().timeIntervalSince1970 * 1000,
      expectedPointerRevision: afterCommit.pointerRevision)
    #expect(stale.applied == false)
    #expect(stale.currentNodeId == commit.nodeId)

    let replay = try await transport.commitEdit(commit)
    #expect(replay.committed, "a lost answer replays as the success it already was")
    #expect(replay.headNodeId == commit.nodeId)

    let nodes = try await transport.history(documentId: created.documentId).nodes
    #expect(nodes.count == 2, "the replay did not duplicate the node")

    // And the body's provenance is stamped with the node that committed it.
    let document = try #require(try await transport.getDocument(documentId: created.documentId))
    #expect(document.markdownHeadNodeId == commit.nodeId)
    #expect(document.pointerRevision > 0)

    try await transport.remove(documentId: created.documentId)
  }
}
