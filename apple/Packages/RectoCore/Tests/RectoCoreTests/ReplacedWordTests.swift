import Foundation
import RectoHistory
import RectoStore
import RectoSyncTesting
import Synchronization
import Testing

@testable import RectoCore
@testable import RectoSync

@Suite("a typed word that a newer text replaces while a command starts")
struct ReplacedWordTests {
  enum Command: CaseIterable, Sendable { case history, wording, undo }

  private static let start = "Start."
  private static let base = "Start. Base"
  private static let typed = "Start. Base KEEP"

  private final class NextKey: Sendable {
    private let key = Mutex<(typed: String, press: @Sendable () -> Void)?>(nil)

    func arm(whenCounting typed: String, _ press: @escaping @Sendable () -> Void) {
      key.withLock { $0 = (typed, press) }
    }

    func count(_ text: String) -> Int {
      let press = key.withLock { key -> (@Sendable () -> Void)? in
        guard let armed = key, armed.typed == text else { return nil }
        key = nil
        return armed.press
      }
      press?()
      return RectoWordCount.plainText(text)
    }
  }

  private struct Draft {
    let store: RectoStore
    let session: DocumentSession
    let localId: String
    let nextKey: NextKey

    @discardableResult
    func press(_ markdown: String) throws -> Int {
      try store.saveEditorIngressSynchronously(
        documentLocalId: localId, markdown: markdown, selection: nil, wordCount: 1,
        clientMutationId: ulid(), draftPayload: OutboxPayload(markdown: markdown, wordCount: 1).encoded)
    }

    func take(_ markdown: String, _ generation: Int, structural: Bool = false) async throws {
      try await session.applyPersistedLocalChange(
        markdown: markdown, selection: nil, structural: structural, generation: generation,
        preserveAcceptedOrder: true)
    }

    func document() async throws -> DocumentRecord {
      try #require(try await store.document(localId: localId))
    }

    func texts() async throws -> [String] {
      var texts: [String] = []
      for node in try await store.nodes(documentLocalId: localId) {
        texts.append(try await store.materializedMarkdown(documentLocalId: localId, nodeId: node.nodeId))
      }
      return texts
    }
  }

  private func open() async throws -> (draft: Draft, startNode: String) {
    let store = try RectoStore.inMemory()
    let library = DocumentLibrary(store: store, sync: nil, origin: "test")
    let localId = try await library.createDocument(title: "Replaced").localId
    let nextKey = NextKey()
    let session = DocumentSession(
      documentLocalId: localId, store: store, sync: nil, origin: "test",
      countWords: nextKey.count, schedulesTimers: false)
    try await session.open()
    let draft = Draft(store: store, session: session, localId: localId, nextKey: nextKey)
    try await draft.take(Self.start, draft.press(Self.start), structural: true)
    let startNode = try await draft.document().localHeadNodeId
    try await draft.take(Self.base, draft.press(Self.base), structural: true)
    try await draft.take(Self.typed, draft.press(Self.typed))
    return (draft, startNode)
  }

  private func run(_ command: Command, on draft: Draft, to node: String) async throws -> Bool {
    switch command {
    case .history: try await draft.session.navigate(to: node)
    case .undo: try await draft.session.undo()
    case .wording:
      try await draft.session.applyWriting(
        expectedMarkdown: Self.typed,
        writing: WritingState(ghosts: [GhostSpan(id: "g", location: 0, length: 6)]))
    }
  }

  private final class AfterCommit: TaskExecutor {
    let check: @Sendable () -> Void
    let queue = DispatchQueue(label: "after-commit")

    init(_ check: @escaping @Sendable () -> Void) { self.check = check }

    func enqueue(_ job: consuming ExecutorJob) {
      let job = UnownedJob(job)
      queue.async { [self] in
        check()
        job.runSynchronously(on: asUnownedTaskExecutor())
      }
    }
  }

  @Test("History keeps a web draft received after committing the pending word",
    .timeLimit(.minutes(1)), arguments: [false, true])
  func serverDraftAfterCommit(localCopy: Bool) async throws {
    let mac = try await EditorMac(markdown: "one")
    let store = mac.harness.store
    let sync = mac.harness.sync
    let target: String
    if localCopy {
      await mac.server.inject([.refused(ServerRefusal(code: .tooLarge, message: "too big"))])
      target = try await mac.type("one HUGE", structural: true).head
      await sync.drainNow()
      try #require(try await mac.session.undo())
      await sync.drainNow()
      try #require(try await store.node(documentLocalId: mac.localId, nodeId: target)?.synced == false)
    } else {
      target = mac.rootNodeId
    }

    await mac.server.delayCalls()
    defer { Task { await mac.server.releaseDelayedCalls() } }
    _ = try await DocumentLibrary(store: store, sync: sync, origin: "mac")
      .renameDocument(localId: mac.localId, title: "slow")
    let drain = Task { await sync.drainNow() }
    while await mac.server.delayedCallsStarted == 0 {
      try Task.checkCancellation()
      await Task.yield()
    }
    try await mac.type("one mac")
    try #require(try await mac.document().hasLocalDraft)

    let (commits, signal) = AsyncThrowingStream.makeStream(of: Void.self)
    let resume = DispatchSemaphore(value: 0)
    let executor = AfterCommit {
      do {
        guard try store.documentSynchronously(localId: mac.localId)?.markdown == "one mac",
          case .enqueued = signal.yield(())
        else { return }
        signal.finish()
        resume.wait()
      } catch {
        signal.finish(throwing: error)
      }
    }
    let navigation = Task {
      defer { signal.finish() }
      return try await withTaskExecutorPreference(executor) {
        try await mac.session.navigate(to: target)
      }
    }
    do {
      defer { resume.signal() }
      var iterator = commits.makeAsyncIterator()
      try #require(try await iterator.next() != nil)
      let jobs = try await store.pendingJobs(documentLocalId: mac.localId)
      #expect(jobs.map(\.kind) == [.rename, .commitEdit, .draftSave])
      await mac.server.releaseDelayedCalls()
      await drain.value
      try #require(try await store.pendingJobs(documentLocalId: mac.localId).isEmpty)
      let head = try #require(await mac.server.documents[mac.documentId])
      try #require(head.markdown == "one mac")
      let saved = try await mac.server.updateMarkdown(
        documentId: mac.documentId, markdown: "one mac web", wordCount: 3,
        expectedUpdatedAt: head.updatedAt, expectedHeadNodeId: head.currentNodeId, title: nil)
      try #require(!saved.stale)
      try await sync.mirrorLibrary(await mac.server.summaries())
      let adopted = try await mac.document()
      try #require(adopted.holdsServerDraft && adopted.serverBodySeenAt == saved.updatedAt)
    }

    #expect(try await navigation.value)
    await sync.drainNow()
    let sent = try await mac.sentTexts()
    let expected = ["one mac", "one mac web"] + (localCopy ? ["one HUGE"] : [])
    #expect(sent == expected)
    #expect(try await mac.history().filter { $0.text == "one mac web" }.count == 1)
    #expect(await mac.server.documents[mac.documentId]?.markdown == (localCopy ? "one HUGE" : ""))
  }

  enum HistoryMove: CaseIterable, Sendable { case jump, localCopy, undo }

  @Test("a History move stops when the editor saves a key after the pending word commits",
    arguments: HistoryMove.allCases, [ReplacedWordTests.typed + "x", ReplacedWordTests.base, ""])
  func keyAfterCommit(move: HistoryMove, newer: String) async throws {
    let (draft, startNode) = try await open()
    if move == .localCopy {
      let jobs = try await draft.store.pendingJobs(documentLocalId: draft.localId)
      let job = try #require(jobs.first { (try? OutboxPayload.decode($0.payload))?.nodeId == startNode })
      try await draft.store.completeJob(id: try #require(job.id))
    }
    let generation = Mutex<Result<Int, Error>?>(nil)
    let executor = AfterCommit {
      generation.withLock { result in
        guard result == nil else { return }
        do {
          let saved = try draft.store.documentSynchronously(localId: draft.localId)
          if saved?.markdown == Self.typed { result = .success(try draft.press(newer)) }
        } catch {
          result = .failure(error)
        }
      }
    }
    let moved = try await withTaskExecutorPreference(executor) {
      try await run(move == .undo ? .undo : .history, on: draft, to: startNode)
    }

    let revision = try #require(generation.withLock { $0 }).get()
    let stored = try await draft.document()
    #expect(!moved)
    #expect(stored.markdown == Self.typed)
    #expect(stored.draftRevision == revision)
    #expect(stored.displayMarkdown == newer)
    #expect(await draft.session.currentState?.markdown == newer)

    try await draft.take(newer, revision)
    try await draft.session.flush()
    #expect(try await draft.document().markdown == newer)
    #expect(try await draft.session.undo())
    #expect(await draft.session.currentState?.markdown == Self.typed)
  }

  @Test("stays in History, and the newer text is not lost",
    arguments: Command.allCases, [ReplacedWordTests.base, "", "Start. Base other"])
  func replacedBeforeTheCommand(command: Command, newer: String) async throws {
    let (draft, startNode) = try await open()
    let generation = try draft.press(newer)
    let ran = try await run(command, on: draft, to: startNode)

    #expect(try await draft.texts().filter { $0 == Self.typed }.count == 1)
    switch command {
    case .history:
      #expect(ran)
      #expect(await draft.session.currentState?.markdown == Self.start)
      #expect(try await draft.texts().last { $0 != Self.typed } == newer)
    case .undo:
      #expect(ran)
      #expect(await draft.session.currentState?.markdown == Self.typed)
      #expect(try await draft.texts().last { $0 != Self.typed } == newer)
    case .wording:
      #expect(!ran)
      #expect(await draft.session.currentState?.markdown == newer)
      #expect(try await draft.document().displayMarkdown == newer)
    }

    let shown = await draft.session.currentState?.markdown
    try await draft.take(newer, generation)
    try await draft.session.flush()
    #expect(await draft.session.currentState?.markdown == shown)
    #expect(try await draft.texts().filter { $0 == Self.typed }.count == 1)
  }

  @Test("stays in History, and the command stops, when the newer text lands while the word is written",
    arguments: Command.allCases, [ReplacedWordTests.base, "", "Start. Base other"])
  func replacedWhileTheWordIsWritten(command: Command, newer: String) async throws {
    let (draft, startNode) = try await open()
    let generation = Mutex(0)
    draft.nextKey.arm(whenCounting: Self.typed) {
      generation.withLock { $0 = (try? draft.press(newer)) ?? -1 }
    }
    #expect(try await !run(command, on: draft, to: startNode))

    #expect(await draft.session.currentState?.markdown == newer)
    #expect(try await draft.document().displayMarkdown == newer)
    #expect(try await draft.texts().filter { $0 == Self.typed }.count == 1)

    try await draft.take(newer, generation.withLock { $0 })
    try await draft.session.flush()
    #expect(await draft.session.currentState?.markdown == newer)
    #expect(try await draft.session.undo())
    #expect(await draft.session.currentState?.markdown == Self.typed)
    #expect(try await draft.session.undo())
    #expect(await draft.session.currentState?.markdown == Self.base)
  }

  @Test("does not come back after a reset that returns to the same step",
    arguments: Command.allCases, [false, true])
  func resetDropsTheWord(command: Command, seenFirst: Bool) async throws {
    let (draft, startNode) = try await open()
    let head = try await draft.document().localHeadNodeId
    _ = try await draft.store.moveHead(
      documentLocalId: draft.localId, to: startNode, markdown: Self.start, wordCount: 1,
      expectedHeadNodeId: head, job: nil)
    _ = try await draft.store.moveHead(
      documentLocalId: draft.localId, to: head, markdown: Self.base, wordCount: 2,
      expectedHeadNodeId: startNode, job: nil)
    let generation = try draft.press("Start. Base fresh")
    if seenFirst { try await draft.session.open() }

    _ = try await run(command, on: draft, to: startNode)
    try await draft.take("Start. Base fresh", generation)
    try await draft.session.flush()
    #expect(try await !draft.texts().contains(Self.typed))
    #expect(try await draft.texts().contains("Start. Base fresh"))
  }

  @Test("a word typed after a reset stays in History")
  func wordAfterAReset() async throws {
    let (draft, startNode) = try await open()
    let head = try await draft.document().localHeadNodeId
    _ = try await draft.store.moveHead(
      documentLocalId: draft.localId, to: startNode, markdown: Self.start, wordCount: 1,
      expectedHeadNodeId: head, job: nil)
    try draft.press("Start. After")
    #expect(try await !run(.wording, on: draft, to: startNode))
    try draft.press(Self.start)
    #expect(try await !run(.wording, on: draft, to: startNode))
    #expect(try await draft.texts().contains("Start. After"))
    #expect(try await !draft.texts().contains(Self.typed))
    #expect(await draft.session.currentState?.markdown == Self.start)
  }

  enum ConflictMoment: CaseIterable, Sendable { case beforeTheClick, whileTheQueueIsBusy, whileTheWordIsWritten }

  @Test("stays in History when the click ends a conflict, and the web text is not changed",
    arguments: ConflictMoment.allCases)
  func clickOnTheOtherVersion(moment: ConflictMoment) async throws {
    let server = InMemoryTransport()
    let seeded = await server.seedDocument(title: "replaced")
    let root = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: seeded.rootNodeId, markdown: "one")
    let directory = Harness.makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let mac = try Harness(directory: directory, transport: server, origin: "mac")
    try await mac.sync.mirrorLibrary(await server.summaries())
    let localId = try #require(try await mac.store.documents().first?.localId)
    let nextKey = NextKey()
    let session = DocumentSession(
      documentLocalId: localId, store: mac.store, sync: mac.sync, origin: "mac",
      countWords: nextKey.count, schedulesTimers: false)
    try await session.open()
    let draft = Draft(store: mac.store, session: session, localId: localId, nextKey: nextKey)
    let web = try await server.commitFromOtherClient(
      documentId: seeded.documentId, parentNodeId: root, markdown: "one web")
    try await draft.take("one mac", draft.press("one mac"), structural: true)
    await mac.sync.drainNow()
    try #require(try await draft.document().divergedRemoteHeadNodeId == web)
    try await draft.take("one mac KEEP", draft.press("one mac KEEP"))

    let moved: Bool
    switch moment {
    case .beforeTheClick:
      try draft.press("one mac")
      moved = try await session.navigate(to: web)
    case .whileTheWordIsWritten:
      nextKey.arm(whenCounting: "one mac KEEP") { _ = try? draft.press("one mac") }
      moved = try await session.navigate(to: web)
    case .whileTheQueueIsBusy:
      let started = DispatchSemaphore(value: 0)
      let release = DispatchSemaphore(value: 0)
      let sync = mac.sync
      Task.detached { await sync.hold(started: started, until: release) }
      await withCheckedContinuation { continuation in
        DispatchQueue.global().async { started.wait(); continuation.resume() }
      }
      let click = Task { try await session.navigate(to: web) }
      try await Task.sleep(for: .milliseconds(200))
      try draft.press("one mac")
      release.signal()
      moved = try await click.value
    }

    #expect(try await draft.texts().filter { $0 == "one mac KEEP" }.count == 1)
    let remote = try #require(await server.documents[seeded.documentId])
    #expect(remote.currentNodeId == web)
    #expect(remote.markdown == "one web")
    if moment == .whileTheWordIsWritten {
      #expect(!moved)
      #expect(await session.currentState?.markdown == "one mac")
      #expect(try await draft.document().divergedRemoteHeadNodeId == web)
    } else {
      #expect(moved)
      #expect(await session.currentState?.markdown == "one web")
      await mac.sync.drainNow()
      let sent = try await server.history(documentId: seeded.documentId).nodes
      let index = indexNodes(sent.map { $0.record(documentLocalId: "").docNode })
      #expect(try index.keys.contains { try materialize($0, index) == "one mac KEEP" })
      #expect(await server.documents[seeded.documentId]?.currentNodeId == web)
    }
  }
}

extension SyncEngine {
  fileprivate func hold(started: DispatchSemaphore, until release: DispatchSemaphore) {
    started.signal()
    release.wait()
  }
}
