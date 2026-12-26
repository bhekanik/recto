import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Synchronization
import Testing

@testable import RectoCore
@testable import RectoSync

@Suite("a document recovers without a relaunch")
struct RecoveryTests {
  private struct Context {
    let server = InMemoryTransport()
    let mac: Harness
    let localId: String
    let documentId: String
    let head: String

    init() async throws {
      let seeded = await server.seedDocument(title: "recovery")
      documentId = seeded.documentId
      head = try await server.commitFromOtherClient(
        documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
      mac = try Harness(directory: Harness.makeDirectory(), transport: server, origin: "mac")
      try await mac.sync.mirrorLibrary(await server.summaries())
      localId = try #require(try await mac.store.documents().first?.localId)
    }

    func session(
      schedulesTimers: Bool = false,
      countWords: @escaping @Sendable (String) -> Int = RectoWordCount.plainText
    ) async throws -> DocumentSession {
      let session = DocumentSession(
        documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
        countWords: countWords, schedulesTimers: schedulesTimers)
      try await session.open()
      return session
    }

    func document() async throws -> DocumentRecord {
      try #require(try await mac.store.document(localId: localId))
    }
  }

  @Test("a retry that succeeds clears the failure and lets a waiting web edit in",
    arguments: [OutboxKind.rename, .pointerMove, .draftSave, .appendNode])
  func retriedCallSettles(kind: OutboxKind) async throws {
    let context = try await Context()
    let patch = computePatch("one", "one lost").encoded
    let payload: OutboxPayload =
      switch kind {
      case .rename: OutboxPayload(title: "new title")
      case .pointerMove:
        OutboxPayload(nodeId: context.head, createdAt: 1, markdown: "one", wordCount: 1)
      case .appendNode:
        OutboxPayload(
          nodeId: ulid(), parentNodeId: context.head, patch: patch, origin: "mac", createdAt: 1,
          markdown: "one lost", wordCount: 2)
      default: OutboxPayload(markdown: "one", wordCount: 1)
      }
    _ = try await context.mac.store.enqueue(
      OutboxJob(
        documentLocalId: context.localId, kind: kind, clientMutationId: ulid(),
        baseHeadNodeId: kind == .draftSave ? context.head : nil,
        payload: payload.encoded, createdAt: 1))
    await context.server.inject([.offline])
    await context.mac.sync.drainNow()
    try #require(try await context.document().syncState == .failed)

    let webEdits = kind == .rename || kind == .appendNode
    if webEdits {
      _ = try await context.server.commitFromOtherClient(
        documentId: context.documentId, parentNodeId: context.head, markdown: "one web")
    }
    try await context.mac.sync.reconcileHead(localId: context.localId)
    try #require(try await context.document().syncState == .failed)
    #expect(try await context.document().localHeadNodeId == context.head)

    for _ in 0..<400
    where try await !context.mac.store.pendingJobs(documentLocalId: context.localId).isEmpty {
      await context.mac.sync.drainNow()
      try await Task.sleep(for: .milliseconds(10))
    }
    let document = try await context.document()
    #expect(document.syncState == .synced)
    #expect(document.displayMarkdown == (webEdits ? "one web" : "one"))
  }

  @Test("a sent commit does not make a newer draft look synced")
  func draftBehindACommitStaysPending() async throws {
    let context = try await Context()
    let session = try await context.session()
    try await session.applyLocalChange(markdown: "one two", selection: nil, structural: true)
    try await session.applyLocalChange(markdown: "one two unsent", selection: nil)
    await context.mac.sync.drainNow()
    #expect(await context.server.documents[context.documentId]?.markdown == "one two")
    #expect(try await context.document().syncState == .pending)
  }

  @Test("a move that keeps being overtaken gives up, and a cancelled one stops at once",
    arguments: [true, false])
  func overtakenMoveGivesUp(cancelled: Bool) async throws {
    let context = try await Context()
    let store = context.mac.store
    let localId = context.localId
    let armed = Mutex(false)
    let attempts = Mutex(0)
    let session = try await context.session(countWords: { text in
      if text == "one", armed.withLock({ $0 }), attempts.withLock({ $0 += 1; return $0 }) <= 60 {
        if cancelled { withUnsafeCurrentTask { $0?.cancel() } }
        let saved = DispatchSemaphore(value: 0)
        Task.detached {
          _ = try? await store.saveDraft(
            documentLocalId: localId, markdown: "two", selection: nil, wordCount: 1, job: nil)
          saved.signal()
        }
        saved.wait()
      }
      return RectoWordCount.plainText(text)
    })
    try await session.applyLocalChange(markdown: "two", selection: nil, structural: true)

    armed.withLock { $0 = true }
    let moving = Task { try await session.undo() }
    #expect(try await !moving.value)
    #expect(attempts.withLock { $0 } <= (cancelled ? 1 : 10))
    armed.withLock { $0 = false }
    #expect(await session.currentState?.markdown == "two")
    #expect(try await session.undo())
  }

  @Test("words typed during a conflict choice become a node by themselves",
    arguments: [true, false])
  func draftAfterAChoiceIsCommitted(raced: Bool) async throws {
    let context = try await Context()
    let store = context.mac.store
    let sync = context.mac.sync
    let localId = context.localId
    let armed = Mutex(false)
    let typed = "words typed during the choice"
    let type: @Sendable () -> Void = {
      _ = try? store.saveEditorIngressSynchronously(
        documentLocalId: localId, markdown: typed, selection: nil, wordCount: 5,
        clientMutationId: ulid(),
        draftPayload: OutboxPayload(markdown: typed, wordCount: 5).encoded)
    }
    let session = try await context.session(
      schedulesTimers: true,
      countWords: { text in
        if text == "one web", armed.withLock({ flag in defer { flag = false }; return flag }) {
          if raced {
            type()
          } else {
            let held = DispatchSemaphore(value: 0)
            let release = DispatchSemaphore(value: 0)
            Task.detached { await sync.occupy(started: held, until: release) }
            held.wait()
            Task.detached {
              while try await store.document(localId: localId)?.syncState == .diverged {
                try await Task.sleep(for: .milliseconds(1))
              }
              type()
              release.signal()
            }
          }
        }
        return RectoWordCount.plainText(text)
      })
    _ = try await context.server.commitFromOtherClient(
      documentId: context.documentId, parentNodeId: context.head, markdown: "one web")
    try await session.applyLocalChange(markdown: "one mac", selection: nil, structural: true)
    await sync.drainNow()
    try #require(try await context.document().syncState == .diverged)

    armed.withLock { $0 = true }
    if raced {
      await #expect(throws: StoreError.resolutionRaced(localId)) {
        try await session.resolveDivergenceKeepingRemote()
      }
    } else {
      try await session.resolveDivergenceKeepingRemote()
    }
    #expect(try await context.document().draftMarkdown == typed)
    for _ in 0..<300 where try await context.document().markdown != typed {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(try await context.document().markdown == typed)
  }
}

extension SyncEngine {
  fileprivate func occupy(started: DispatchSemaphore, until release: DispatchSemaphore) {
    started.signal()
    release.wait()
  }
}
