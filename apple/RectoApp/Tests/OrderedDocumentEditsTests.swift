import Foundation
import RectoCore
import RectoEditor
import RectoHistory
@testable import RectoStore
import RectoSync
import Testing

@testable import Recto

private actor EditGate {
    private var started = false
    private var released = false
    private var startWaiters: [CheckedContinuation<Void, Never>] = []
    private var releaseWaiters: [CheckedContinuation<Void, Never>] = []

    func suspendFirstWrite() async {
        started = true
        startWaiters.forEach { $0.resume() }
        startWaiters.removeAll()
        guard !released else { return }
        await withCheckedContinuation { releaseWaiters.append($0) }
    }

    func waitUntilStarted() async {
        guard !started else { return }
        await withCheckedContinuation { startWaiters.append($0) }
    }

    func release() {
        released = true
        releaseWaiters.forEach { $0.resume() }
        releaseWaiters.removeAll()
    }

}

private actor SubmissionRecorder {
    private(set) var markdown: [String] = []
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func record(_ value: String) {
        markdown.append(value)
        waiters.forEach { $0.resume() }
        waiters.removeAll()
    }

    func waitForCount(_ expected: Int) async {
        while markdown.count < expected {
            await withCheckedContinuation { waiters.append($0) }
        }
    }
}

private final class SessionTitleCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var storedCount = 0

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedCount
    }

    func derive(_ markdown: String) -> String {
        lock.lock()
        storedCount += 1
        lock.unlock()
        return markdown
    }
}

private final class SessionTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 1_000.0

    var read: @Sendable () -> Double {
        { [self] in
            lock.lock()
            defer { lock.unlock() }
            return value
        }
    }

    func advance(by milliseconds: Double) {
        lock.lock()
        value += milliseconds
        lock.unlock()
    }
}

private actor TitlePublisher {
    private var shouldFail = true

    func publish(_: OrderedDocumentEdits.Change, _: String) throws {
        guard shouldFail else { return }
        shouldFail = false
        struct Failure: Error {}
        throw Failure()
    }
}

private actor TitleGate {
    private var started: [String] = []
    private var released = false
    private var startWaiters: [CheckedContinuation<Void, Never>] = []
    private var releaseWaiters: [CheckedContinuation<Void, Never>] = []

    func derive(_ markdown: String) async -> String {
        started.append(markdown)
        startWaiters.forEach { $0.resume() }
        startWaiters.removeAll()
        guard !released else { return markdown }
        await withCheckedContinuation { releaseWaiters.append($0) }
        return markdown
    }

    func waitUntilStarted() async {
        guard !started.isEmpty else {
            await withCheckedContinuation { startWaiters.append($0) }
            return
        }
    }

    func release() {
        released = true
        releaseWaiters.forEach { $0.resume() }
        releaseWaiters.removeAll()
    }

    var count: Int { started.count }
}

private actor ChangeLog {
    private var values: [OrderedDocumentEdits.Change] = []

    func append(_ change: OrderedDocumentEdits.Change) { values.append(change) }
    var changes: [OrderedDocumentEdits.Change] { values }
}

@Suite("ordered editor changes")
struct OrderedDocumentEditsTests {
    enum CommitBoundary: CaseIterable {
        case structural
        case idle
        case flush
    }

#if !DEBUG
    @MainActor
    @Test("release editor ingress stays off the title parser path")
    func releaseIngressLatency() async throws {
        let samples = [
            ("50 kB heading", "# Heading\n" + String(repeating: "body ", count: 9_998), Duration.milliseconds(8)),
            ("50 kB paragraph", String(repeating: "body ", count: 10_000), Duration.milliseconds(8)),
            ("950 kB heading", "# Heading\n" + String(repeating: "body ", count: 189_998), Duration.milliseconds(60)),
            ("950 kB paragraph", String(repeating: "body ", count: 190_000), Duration.milliseconds(60)),
        ]

        for (name, markdown, budget) in samples {
            let store = try RectoStore.inMemory()
            let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
            let document = try await library.createDocument(title: name)
            let queue = OrderedDocumentEdits(
                store: store,
                documentLocalId: document.localId,
                deriveTitle: { _ in "" },
                publishTitle: { _, _ in }
            ) { _ in }
            let clock = ContinuousClock()

            #expect(queue.accept(markdown: markdown))
            let durations = (0..<7).map { _ in
                let start = clock.now
                #expect(queue.accept(markdown: markdown))
                return start.duration(to: clock.now)
            }.sorted()
            let median = durations[durations.count / 2]
            print("EDITOR_INGRESS_LATENCY \(name): samples=\(durations) p50=\(median)")
            #expect(median < budget)
            queue.invalidate()
        }
    }
#endif

    @MainActor
    @Test("production editor boundaries never rederive a title", arguments: CommitBoundary.allCases)
    func productionSessionUsesAsyncTitleLane(boundary: CommitBoundary) async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Before")
        let sessionDerivations = SessionTitleCounter()
        let clock = SessionTestClock()
        let session = DocumentSession(
            documentLocalId: document.localId,
            store: store,
            sync: nil,
            origin: "mac",
            deriveTitle: { sessionDerivations.derive($0) },
            now: clock.read,
            schedulesTimers: false
        )
        try await session.open()
        let titleGate = TitleGate()
        let submissions = SubmissionRecorder()
        let markdown = "# Exact \(String(describing: boundary)) title"
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await titleGate.derive($0) }
        ) { change in
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: change.structural,
                generation: change.generation
            )
            await submissions.record(change.markdown)
        }

        #expect(queue.accept(markdown: markdown, structural: boundary == .structural))
        await titleGate.waitUntilStarted()
        await submissions.waitForCount(1)
        switch boundary {
        case .structural:
            break
        case .idle:
            clock.advance(by: 1_000)
            try await session.tickIdle()
        case .flush:
            try await session.flush()
        }

        #expect(sessionDerivations.count == 0)
        let bodyJobs = try await store.pendingJobs(documentLocalId: document.localId)
        #expect(bodyJobs.contains { $0.kind == .commitEdit })

        await titleGate.release()
        await queue.waitUntilDrained()

        let settled = try #require(try await store.document(localId: document.localId))
        #expect(settled.displayMarkdown == markdown)
        #expect(settled.title == markdown)
        let jobs = try await store.pendingJobs(documentLocalId: document.localId)
        let titleRepair = try #require(jobs.last { $0.kind == .draftSave })
        let payload = try OutboxPayload.decode(titleRepair.payload)
        #expect(payload.markdown == markdown)
        #expect(payload.title == markdown)
        #expect(sessionDerivations.count == 0)
    }

    @MainActor
    @Test("a title published before its body commit remains queued after it")
    func titleBeforeBodyCommitRemainsExact() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Before")
        let sessionDerivations = SessionTitleCounter()
        let session = DocumentSession(
            documentLocalId: document.localId,
            store: store,
            sync: nil,
            origin: "mac",
            deriveTitle: { sessionDerivations.derive($0) },
            schedulesTimers: false
        )
        try await session.open()
        let bodyGate = EditGate()
        let titleGate = TitleGate()
        await titleGate.release()
        let markdown = "# Title lands first"
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await titleGate.derive($0) }
        ) { change in
            await bodyGate.suspendFirstWrite()
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: true,
                generation: change.generation
            )
        }

        #expect(queue.accept(markdown: markdown, structural: true))
        await bodyGate.waitUntilStarted()
        for _ in 0..<100 {
            if try await store.document(localId: document.localId)?.title == markdown { break }
            await Task.yield()
        }
        #expect(try await store.document(localId: document.localId)?.title == markdown)

        await bodyGate.release()
        await queue.waitUntilDrained()

        let jobs = try await store.pendingJobs(documentLocalId: document.localId)
        #expect(jobs.map(\.kind) == [.createDocument, .commitEdit, .draftSave])
        let titlePayload = try OutboxPayload.decode(try #require(jobs.last).payload)
        #expect(titlePayload.markdown == markdown)
        #expect(titlePayload.title == markdown)
        #expect(sessionDerivations.count == 0)
    }

    @MainActor
    @Test("accept returns while title derivation is blocked")
    func titleDerivationIsOffTheSynchronousIngress() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Latency")
        let gate = TitleGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await gate.derive($0) }
        ) { _ in }

        #expect(queue.accept(markdown: String(repeating: "body ", count: 10_000)))
        await gate.waitUntilStarted()
        #expect(try await store.document(localId: document.localId)?.draftMarkdown != nil)

        await gate.release()
        await queue.waitUntilDrained()
    }

    @MainActor
    @Test("continuous edits coalesce title work to the latest snapshot")
    func titleLaneIsSingleFlightLatestWins() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Coalesce")
        let gate = TitleGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await gate.derive($0) }
        ) { _ in }

        queue.accept(markdown: "edit 0")
        await gate.waitUntilStarted()
        for index in 1..<100 { queue.accept(markdown: "edit \(index)") }
        await gate.release()
        await queue.waitUntilDrained()

        #expect(await gate.count == 2)
        #expect(try await store.document(localId: document.localId)?.title == "edit 99")
    }

    @MainActor
    @Test("waiting ends only when an edit that arrives during the wait is in the history")
    func waitCoversLaterEdits() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Later")
        let title = TitleGate()
        let write = EditGate()
        let published = EditGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await title.derive($0) },
            publishTitle: { change, _ in
                if change.markdown == "second" {
                    await published.release()
                    await published.suspendFirstWrite()
                }
            }
        ) { if $0.markdown == "second" { await write.suspendFirstWrite() } }

        await withCheckedContinuation { drained in
            queue.onDrained = { drained.resume() }
            queue.accept(markdown: "first")
        }
        queue.onDrained = nil
        await title.waitUntilStarted()
        let leftOver = Task {
            await queue.waitUntilDrained()
            return queue.pendingCount
        }
        await Task.yield()
        queue.accept(markdown: "second")
        await write.waitUntilStarted()
        await title.release()
        await published.waitUntilStarted()
        for _ in 0..<100 { await Task.yield() }
        await write.release()

        #expect(await leftOver.value == 0)
    }

    @MainActor
    @Test("a fast body acknowledgement does not discard its delayed title")
    func acknowledgedBodyStillPublishesTitle() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Before")
        let gate = TitleGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { _ in await gate.derive("After") }
        ) { change in
            try await store.acknowledgeEditorIngress(
                documentLocalId: document.localId,
                markdown: change.markdown,
                title: nil
            )
        }

        queue.accept(markdown: "")
        await gate.waitUntilStarted()
        for _ in 0..<20 { await Task.yield() }
        #expect(try await store.document(localId: document.localId)?.editorIngressRevision != nil)
        await gate.release()
        await queue.waitUntilDrained()

        #expect(try await store.document(localId: document.localId)?.title == "After")
    }

    @MainActor
    @Test("title publication failure cannot suppress body submission")
    func titleFailureDoesNotSuppressBodySubmit() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Failure")
        let recorder = SubmissionRecorder()
        let publisher = TitlePublisher()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { _ in "Derived" },
            publishTitle: { change, title in
                try await publisher.publish(change, title)
                try await store.finishEditorIngressTitle(
                    documentLocalId: document.localId, markdown: change.markdown, expectedDraftRevision: change.generation, title: title,
                    job: OutboxJob(
                        documentLocalId: document.localId, kind: .draftSave, clientMutationId: ulid(),
                        payload: OutboxPayload(title: title, markdown: change.markdown).encoded, createdAt: 0))
            }
        ) { change in
            await recorder.record(change.markdown)
        }

        queue.accept(markdown: "body survives")
        await queue.waitUntilDrained()

        #expect(await recorder.markdown == ["body survives"])
        #expect(queue.lastError == nil)
        #expect(queue.lastTitleError != nil)

        queue.accept(markdown: "next body")
        await queue.waitUntilDrained()
        #expect(queue.lastTitleError == nil)
        #expect(await recorder.markdown == ["body survives", "next body"])
    }

    @MainActor
    @Test("a delayed derived title cannot overtake a newer accepted body")
    func delayedTitleIsFencedByGenerationAndMarkdown() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Original")
        let gate = TitleGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await gate.derive($0) }
        ) { _ in }

        queue.accept(markdown: "first")
        await gate.waitUntilStarted()
        queue.accept(markdown: "second")
        await gate.release()
        await queue.waitUntilDrained()

        let settled = try #require(try await store.document(localId: document.localId))
        #expect(settled.displayMarkdown == "second")
        #expect(settled.title == "second")
        let draft = try #require(
            try await store.pendingJobs(documentLocalId: document.localId)
                .last { $0.kind == .draftSave })
        let payload = try OutboxPayload.decode(draft.payload)
        #expect(payload.markdown == "second")
        #expect(payload.title == "second")
    }

    @MainActor
    @Test("a same-value manual rename wins over delayed title derivation")
    func manualRenameWinsDelayedTitle() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Same title")
        let sessionDerivations = SessionTitleCounter()
        let session = DocumentSession(
            documentLocalId: document.localId,
            store: store,
            sync: nil,
            origin: "mac",
            deriveTitle: { sessionDerivations.derive($0) },
            schedulesTimers: false
        )
        try await session.open()
        let gate = TitleGate()
        let submissions = SubmissionRecorder()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await gate.derive($0) }
        ) { change in
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: true,
                generation: change.generation
            )
            await submissions.record(change.markdown)
        }

        queue.accept(markdown: "would derive", structural: true)
        await gate.waitUntilStarted()
        await submissions.waitForCount(1)
        _ = try await library.renameDocument(localId: document.localId, title: "Same title")
        await gate.release()
        await queue.waitUntilDrained()

        let settled = try #require(try await store.document(localId: document.localId))
        #expect(settled.title == "Same title")
        #expect(settled.titleMode == .manual)
        #expect(sessionDerivations.count == 0)
    }

    @MainActor
    @Test("invalidating ingress cancels delayed title publication")
    func invalidationCancelsDelayedTitle() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Original")
        let gate = TitleGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId,
            deriveTitle: { await gate.derive($0) }
        ) { _ in }

        queue.accept(markdown: "delayed")
        await gate.waitUntilStarted()
        queue.invalidate()
        await gate.release()
        await queue.waitUntilDrained()

        #expect(try await store.document(localId: document.localId)?.title == "Original")
    }

    @MainActor
    @Test("a writing command stays a structural history boundary")
    func preservesStructuralBoundary() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Formatting")
        let log = ChangeLog()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: document.localId
        ) { change in
            await log.append(change)
        }

        #expect(queue.accept(markdown: "**formatted**", structural: true))
        await queue.waitUntilDrained()

        let change = try #require(await log.changes.first)
        #expect(change.markdown == "**formatted**")
        #expect(change.structural)
    }

    @MainActor
    @Test("a suspended first write cannot be overtaken by the next editor snapshot")
    func preservesAcceptedOrder() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "mac")
        let document = try await library.createDocument(title: "Queue test")
        let session = DocumentSession(
            documentLocalId: document.localId,
            store: store,
            sync: nil,
            origin: "mac",
            schedulesTimers: false
        )
        try await session.open()
        let gate = EditGate()
        let first = "first"
        let second = "second wins · 中文 · 🚀"
        let queue = OrderedDocumentEdits(store: store, documentLocalId: document.localId) { change in
            if change.markdown == first {
                await gate.suspendFirstWrite()
            }
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: change.structural,
                generation: change.generation
            )
        }

        queue.accept(markdown: first)
        queue.accept(markdown: second)
        await gate.waitUntilStarted()
        #expect(try await store.document(localId: document.localId)?.displayMarkdown == second)

        await gate.release()
        await queue.waitUntilDrained()

        #expect(queue.lastError == nil)
        #expect(queue.pendingCount == 0)
        #expect(try await store.document(localId: document.localId)?.displayMarkdown == second)
        #expect(await session.currentState?.markdown == second)
        #expect(await session.currentState?.title == second)
    }

    @MainActor
    @Test("a clean revert stays durable while an older submit is suspended")
    func suspendedCleanRevert() async throws {
        let store = try RectoStore.inMemory()
        let localId = "clean-revert"
        try await store.save(DocumentRecord(
            localId: localId,
            title: "Clean revert",
            markdown: "clean",
            wordCount: 1,
            localHeadNodeId: "root",
            remoteHeadNodeId: "root",
            syncState: .synced,
            updatedAt: 0,
            createdAt: 0
        ))
        try await store.mergeRemoteNodes(
            documentLocalId: localId,
            nodes: [DocNodeRecord(
                documentLocalId: localId,
                nodeId: "root",
                parentNodeId: nil,
                patch: TextPatch(from: 0, to: 0, insert: "clean").encoded,
                snapshot: "clean",
                origin: "server",
                createdAt: 0
            )]
        )
        let session = DocumentSession(
            documentLocalId: localId,
            store: store,
            sync: nil,
            origin: "mac",
            schedulesTimers: false
        )
        try await session.open()
        let gate = EditGate()
        let queue = OrderedDocumentEdits(
            store: store,
            documentLocalId: localId,
            initialMarkdown: "clean"
        ) { change in
            if change.markdown == "A" { await gate.suspendFirstWrite() }
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: change.structural,
                generation: change.generation
            )
        }

        queue.accept(markdown: "A")
        await gate.waitUntilStarted()
        queue.accept(markdown: "clean")

        let reverted = try #require(try await store.document(localId: localId))
        #expect(reverted.draftMarkdown == "clean")
        #expect(reverted.editorIngressRevision != nil)
        #expect(reverted.syncState == .pending)
        #expect(try await store.pendingJobs(documentLocalId: localId).count == 1)

        await gate.release()
        await queue.waitUntilDrained()

        let settled = try #require(try await store.document(localId: localId))
        #expect(settled.displayMarkdown == "clean")
        #expect(settled.editorIngressRevision != nil)
        #expect(settled.syncState == .pending)
        #expect(try await store.pendingJobs(documentLocalId: localId).count == 1)
        #expect(await session.currentState?.markdown == "clean")
    }
    @MainActor
    @Test("delayed title publication survives immediate ordered structural boundaries")
    func titleAfterStructuralHistory() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "test")
        let document = try await library.createDocument(title: "Initial")
        let session = DocumentSession(documentLocalId: document.localId, store: store, sync: nil, origin: "test", schedulesTimers: false)
        try await session.open()
        let titleGate = TitleGate()
        let submissions = SubmissionRecorder()
        let queue = OrderedDocumentEdits(store: store, documentLocalId: document.localId,
                                        deriveTitle: { await titleGate.derive($0) }, tracksHistoryReceipts: true) { change in
            try await session.applyPersistedLocalChange(markdown: change.markdown, selection: nil, structural: change.structural, generation: change.generation, preserveAcceptedOrder: true)
            await submissions.record(change.markdown)
        }
        #expect(queue.accept(markdown: "Before"))
        await titleGate.waitUntilStarted()
        #expect(queue.accept(markdown: "Before drop", structural: true))
        #expect(queue.accept(markdown: "Before drop after"))
        await submissions.waitForCount(3)
        try await session.flush()
        await titleGate.release()
        await queue.waitUntilDrained()
        let stored = try #require(try await store.document(localId: document.localId))
        #expect(stored.displayMarkdown == "Before drop after")
        #expect(stored.title == "Before drop after")
        let latestTitleJob = try #require(try await store.pendingJobs(documentLocalId: document.localId).last { $0.kind == .draftSave })
        #expect(latestTitleJob.payload.contains("Before drop after"))
        try await store.acknowledgeEditorIngress(documentLocalId: document.localId, markdown: stored.displayMarkdown, title: stored.title)
        #expect(try await store.document(localId: document.localId)?.editorIngressRevision == nil)
    }

    @MainActor
    @Test("a key typed before the editor shows the web's text keeps both", arguments: [false, true])
    func keyOverUnseenWebText(isDraft: Bool) async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "test")
        let document = try await library.createDocument(title: "Unseen")
        for job in try await store.pendingJobs() { try await store.completeJob(id: try #require(job.id)) }
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        let root = document.localHeadNodeId
        if isDraft {
            _ = try await store.recordServerCopy(
                documentLocalId: document.localId, headNodeId: root,
                body: .init(markdown: "web", wordCount: 1, headNodeId: root, updatedAt: .greatestFiniteMagnitude),
                pointerRevision: 1)
        } else {
            try await store.mergeRemoteNodes(
                documentLocalId: document.localId,
                nodes: [DocNodeRecord(
                    documentLocalId: document.localId, nodeId: "web", parentNodeId: root,
                    patch: computePatch("", "web").encoded, origin: "web", createdAt: 1)])
            #expect(try await store.adoptRemoteHead(
                documentLocalId: document.localId, observedLocalHeadNodeId: root, remoteHeadNodeId: "web",
                markdown: "web", wordCount: 1, remoteUpdatedAt: 1, remotePointerRevision: 1))
        }
        #expect(try await store.document(localId: document.localId)?.displayMarkdown == "web")
        #expect(model.storage.markdown == "")

        model.accept("k")
        await model.save()

        let stored = try #require(try await store.document(localId: document.localId))
        #expect(stored.displayMarkdown == "k")
        #expect(model.storage.markdown == "k")
        #expect(try await store.node(documentLocalId: document.localId, nodeId: stored.localHeadNodeId)?.parentNodeId == root)
        if isDraft {
            #expect(try #require(stored.serverBodySeenAt) < .greatestFiniteMagnitude)
        } else {
            #expect(try await store.materializedMarkdown(documentLocalId: document.localId, nodeId: "web") == "web")
        }
        await model.close()
    }

    @MainActor
    @Test("web text that arrives while the last key is still queued is shown")
    func webTextBehindTheLastKey() async throws {
        let store = try RectoStore.inMemory()
        let (model, registry) = try await Self.open(store, markdown: "mac")
        let localId = model.localId
        model.storage.markdown = "mac!"
        model.accept(RectoEditorEdit(markdown: "mac!", structural: false))
        model.storage.markdown = "mac"
        model.accept(RectoEditorEdit(markdown: "mac", structural: false))
        AlternativesTests.holdMain {
            do {
                for job in try await store.pendingJobs() { try await store.completeJob(id: job.id ?? 0) }
                let head = try await store.document(localId: localId)?.localHeadNodeId ?? ""
                try await store.mergeRemoteNodes(
                    documentLocalId: localId,
                    nodes: [DocNodeRecord(
                        documentLocalId: localId, nodeId: "web", parentNodeId: head,
                        patch: computePatch("mac", "mac web").encoded, origin: "web", createdAt: 1)])
                #expect(try await store.adoptRemoteHead(
                    documentLocalId: localId, observedLocalHeadNodeId: head, remoteHeadNodeId: "web",
                    markdown: "mac web", wordCount: 2, remoteUpdatedAt: 1, remotePointerRevision: 1))
            } catch {
                Issue.record(error)
            }
        }
        #expect(model.pendingEditCount == 2)
        await model.save()

        #expect(model.state.markdown == "mac web")
        #expect(model.storage.markdown == "mac web")
        await model.close()
        _ = registry
    }

    @MainActor
    private static func open(_ store: RectoStore, markdown: String) async throws
        -> (CloudDocumentModel, DocumentSessionRegistry)
    {
        let library = DocumentLibrary(store: store, sync: nil, origin: "test")
        let document = try await library.createDocument(title: "Race")
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        model.storage.markdown = markdown
        model.accept(RectoEditorEdit(markdown: markdown, structural: true))
        await model.save()
        return (model, registry)
    }

    private static func holdActor(of store: RectoStore) -> DispatchSemaphore {
        let isHeld = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        Task.detached { await store.hold(until: release, holding: isHeld) }
        isHeld.wait()
        return release
    }

    @MainActor
    @Test("a version restored right after a key replaces the key")
    func restoreRightAfterAKey() async throws {
        let store = try RectoStore.inMemory()
        let (model, registry) = try await Self.open(store, markdown: "one")
        let release = Self.holdActor(of: store)
        model.storage.markdown = "one!"
        model.accept(RectoEditorEdit(markdown: "one!", structural: false))
        let head = model.state.head
        let restoring = Task { await model.restore(head) }
        for _ in 0..<200 where model.pendingEditCount < 2 { try await Task.sleep(for: .milliseconds(5)) }
        #expect(model.pendingEditCount == 2)
        release.signal()
        await restoring.value

        #expect(try await store.document(localId: model.localId)?.displayMarkdown == "one")
        #expect(model.storage.markdown == "one")
        await model.close()
        _ = registry
    }

    @MainActor
    @Test("a key and Backspace typed at once leave nothing of the key after a relaunch", arguments: [1, 2])
    func keyAndBackspaceAtOnce(panes: Int) async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "recto-backspace-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: "recto.sqlite")
        let store = try RectoStore(url: url)
        let (model, registry) = try await Self.open(store, markdown: "one")

        let second = panes == 1 ? model.storage : model.makeMirror()
        model.storage.markdown = "one!"
        model.accept(RectoEditorEdit(markdown: "one!", structural: false), from: model.storage)
        second.markdown = "one"
        model.accept(RectoEditorEdit(markdown: "one", structural: false), from: second)

        #expect(try await RectoStore(url: url).document(localId: model.localId)?.displayMarkdown == "one")
        await model.save()
        #expect(model.storage.markdown == "one")
        #expect(second.markdown == "one")
        await model.close()
        _ = registry
    }

    @MainActor
    @Test("canceling an ordered queue releases only its own pending acknowledgements")
    func cancelledReceipts() async throws {
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "test")
        let document = try await library.createDocument(title: "Cancel")
        let gate = EditGate()
        let titleGate = TitleGate()
        let queue = OrderedDocumentEdits(store: store, documentLocalId: document.localId, deriveTitle: { await titleGate.derive($0) }, tracksHistoryReceipts: true) { _ in await gate.suspendFirstWrite() }
        #expect(queue.accept(markdown: ""))
        await gate.waitUntilStarted()
        await titleGate.waitUntilStarted()
        #expect(queue.accept(markdown: ""))
        try await store.acknowledgeEditorIngress(documentLocalId: document.localId, markdown: "", title: document.title)
        #expect(try await store.document(localId: document.localId)?.editorIngressRevision != nil)
        queue.invalidate()
        #expect(try await store.document(localId: document.localId)?.editorIngressRevision == nil)
        await gate.release()
        await titleGate.release()
    }

}

extension RectoStore {
    fileprivate func hold(until release: DispatchSemaphore, holding: DispatchSemaphore) {
        holding.signal()
        release.wait()
    }
}
