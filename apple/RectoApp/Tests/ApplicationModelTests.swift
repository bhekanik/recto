import AppKit
import Foundation
import SwiftUI
import RectoCore
import RectoCoreJS
import RectoEditor
import RectoHistory
import RectoStore
import RectoSync
import Testing

@testable import Recto
@testable import RectoAuth

private actor TestTransport: RectoTransport {
    enum Failure: Error { case unexpectedCall }
    private(set) var documentStreamStarts = 0

    func createDocument(title: String, documentUuid: String) async throws
        -> CreateDocumentResponse { throw Failure.unexpectedCall }
    func commitEdit(_ request: CommitEditRequest) async throws
        -> CommitEditResponse { throw Failure.unexpectedCall }
    func updateCurrentNodeId(
        documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
        updatedAt: Double, expectedPointerRevision: Double?, title: String?,
        clientMutationId: String?, textSeenAt: Double?
    ) async throws -> UpdateCurrentNodeResponse { throw Failure.unexpectedCall }
    func updateMarkdown(
        documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
        expectedHeadNodeId: String?, title: String?, textSeenAt: Double?
    ) async throws -> UpdateMarkdownResponse { throw Failure.unexpectedCall }
    func appendNode(documentId: String, node: CommitEditRequest) async throws {
        throw Failure.unexpectedCall
    }
    func rename(documentId: String, title: String) async throws { throw Failure.unexpectedCall }
    func remove(documentId: String) async throws { throw Failure.unexpectedCall }
    func recordWritingStat(date: String, words: Int) async throws { throw Failure.unexpectedCall }
    func newestNodePosition(documentId: String) async throws -> Double { 0 }
    func getDocument(documentId: String) async throws -> RemoteDocument? { nil }
    func documentsStream() -> AsyncThrowingStream<[RemoteDocumentSummary], any Error> {
        documentStreamStarts += 1
        return AsyncThrowingStream<[RemoteDocumentSummary], any Error> { $0.finish() }
    }
    func nodePages(documentId: String, range: NodeRange) -> AsyncThrowingStream<NodePage, any Error> {
        AsyncThrowingStream { $0.finish() }
    }
    func loginFromCache() async -> Bool { false }

    func resetDocumentStreamStarts() { documentStreamStarts = 0 }
}

private actor SuspendedTransition: SyncControlling {
    private var stopWaiter: CheckedContinuation<Void, Never>?
    private var stopObservers: [CheckedContinuation<Void, Never>] = []
    private(set) var startCount = 0
    private var stopStarted = false

    func stop() async {
        stopStarted = true
        let observers = stopObservers
        stopObservers.removeAll()
        observers.forEach { $0.resume() }
        await withCheckedContinuation { stopWaiter = $0 }
    }

    func start() { startCount += 1 }

    func waitUntilStopStarts() async {
        guard !stopStarted else { return }
        await withCheckedContinuation { stopObservers.append($0) }
    }

    func releaseStop() {
        stopWaiter?.resume()
        stopWaiter = nil
    }
}

private actor AuthConsumerGate {
    private var isReleased = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        guard !isReleased else { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        isReleased = true
        let suspended = waiters
        waiters.removeAll()
        suspended.forEach { $0.resume() }
    }
}

private actor DocumentOpenGate {
    private var isReached = false
    private var releaseContinuation: CheckedContinuation<Void, Never>?
    private var observers: [CheckedContinuation<Void, Never>] = []

    func pauseIgnoringCancellation() async {
        isReached = true
        let waiting = observers
        observers.removeAll()
        for observer in waiting { observer.resume() }
        await withCheckedContinuation { releaseContinuation = $0 }
    }

    func waitUntilReached() async {
        guard !isReached else { return }
        await withCheckedContinuation { observers.append($0) }
    }

    func release() {
        releaseContinuation?.resume()
        releaseContinuation = nil
    }
}

@MainActor
private func makeComponents(
    store: RectoStore? = nil,
    transport: any RectoTransport = TestTransport(),
    api: (any RectoAPI)? = nil,
    unsentReviewsDirectory: URL = FileManager.default.temporaryDirectory
        .appending(path: "recto-unsent-reviews-\(UUID().uuidString)"),
    beforeAuthConsumption: (@MainActor @Sendable () async -> Void)? = nil
) async throws -> RectoApplicationModel.Components {
    let store = try store ?? RectoStore.inMemory()
    let origin = try await SyncEngine.resolveOrigin(store: store)
    let sync = SyncEngine(store: store, transport: transport, origin: origin)
    let registry = DocumentSessionRegistry(store: store, sync: sync, origin: origin)
    let library = DocumentLibrary(store: store, sync: sync, origin: origin)
    let auth = RectoAuth(store: store)
    auth.attach(sync: sync)
    auth.attach(sessions: registry)
    return .init(
        store: store,
        auth: auth,
        sync: sync,
        registry: registry,
        library: library,
        api: api,
        beforeAuthConsumption: beforeAuthConsumption,
        unsentReviewsDirectory: unsentReviewsDirectory
    )
}

@MainActor
private func waitForAuthStatus(
    _ expected: AuthStatus,
    in model: RectoApplicationModel
) async {
    for _ in 0..<100 where model.authStatus != expected { await Task.yield() }
}

@Suite("application composition")
struct ApplicationModelTests {
    @MainActor
    private func signedInModel(
        transport: TestTransport
    ) async throws -> (RectoApplicationModel, RectoApplicationModel.Components) {
        let components = try await makeComponents(transport: transport)
        let model = RectoApplicationModel(components: components)
        await model.start()
        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLogin = { true }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await components.sync.stop()
        await transport.resetDocumentStreamStarts()
        return (model, components)
    }

    @MainActor
    @Test("offline rename queues a manual title and a stale prompt cannot change it")
    func offlineRename() async throws {
        let (model, components) = try await signedInModel(transport: TestTransport())
        await waitForAuthStatus(.signedIn(userId: "user-A"), in: model)
        await model.networkChanged(satisfied: false)
        await model.createDocument()
        let document = try #require(model.documents.first)
        model.present(.rename(document))
        let prompt = try #require(model.libraryPrompt)
        let failure = await model.submit(prompt, text: "  Notes  ")
        #expect(failure == nil)
        #expect(model.documents.first?.title == "Notes")
        #expect(model.documents.first?.titleMode == .manual)
        #expect(try await components.store.pendingJobs().contains { $0.kind == .rename })
        model.present(.deleteAccount)
        let deletion = try #require(model.libraryPrompt)
        let refused = await model.submit(deletion, text: "delete my account")
        #expect(refused != nil)
        await model.receiveAuthStatus(.signedOut)
        #expect(model.libraryPrompt == nil)
        let stale = await model.submit(prompt, text: "Lost")
        #expect(stale != nil)
        #expect(try await components.store.document(localId: document.localId)?.title == "Notes")
    }

    @MainActor
    @Test("confirmed removal retires the open session and leaves other editors usable")
    func removeOpenDocument() async throws {
        let (model, components) = try await signedInModel(transport: TestTransport())
        await waitForAuthStatus(.signedIn(userId: "user-A"), in: model)
        for id in ["remove", "keep"] {
            let document = DocumentRecord(
                localId: id, convexId: id, title: id, markdown: "", wordCount: 0,
                localHeadNodeId: "root", remoteHeadNodeId: "root", syncState: .synced,
                updatedAt: 1, createdAt: 1)
            let root = DocNodeRecord(
                documentLocalId: id, nodeId: "root", parentNodeId: nil,
                patch: TextPatch(from: 0, to: 0, insert: "").encoded,
                snapshot: "", origin: "test", createdAt: 1, materialized: "")
            try await components.store.hydrate(document: document, nodes: [root])
        }
        await model.refreshDocuments()
        model.selectedDocumentId = "remove"
        let removed = try await CloudDocumentModel.open(localId: "remove", registry: components.registry)
        let kept = try await CloudDocumentModel.open(localId: "keep", registry: components.registry)
        try await components.auth.delete(.document(localId: "remove", convexId: "remove"), owner: "user-A") {
            #expect(!removed.isEditable)
            #expect(!kept.isEditable)
        }
        await model.refreshDocuments()
        #expect(model.selectedDocumentId == "keep")
        #expect(!removed.isEditable)
        #expect(kept.isEditable)
        #expect(await components.registry.openDocumentIds == ["keep"])
        await removed.close()
        await kept.close()
        await components.sync.stop()
    }

    @MainActor
    @Test("startup publishes auth state and signed-in library creation")
    func startupAndLibraryRouting() async throws {
        let components = try await makeComponents()
        let model = RectoApplicationModel(components: components)

        await model.start()
        await waitForAuthStatus(.signedOut, in: model)
        await model.receiveAuthStatus(.signedIn(userId: "test-user"))
        await model.createDocument()

        #expect(model.startupState == .ready)
        #expect(model.authStatus == .signedIn(userId: "test-user"))
        #expect(model.documents.count == 1)
        #expect(model.selectedDocumentId == model.documents.first?.localId)
    }

    @MainActor
    @Test("the first auth transition is buffered before its consumer runs")
    func bufferedInitialAuthTransition() async throws {
        let gate = AuthConsumerGate()
        let components = try await makeComponents { await gate.wait() }
        let model = RectoApplicationModel(components: components)

        await model.start()

        #expect(components.auth.status == .signedOut)
        #expect(model.authStatus == .loading)
        await gate.release()
        await waitForAuthStatus(.signedOut, in: model)
        #expect(model.authStatus == .signedOut)
        #expect(
            RectoCloudRootView.route(startup: model.startupState, auth: model.authStatus)
                == .signedOut)
    }

    @MainActor
    @Test("foreground policy never starts sockets for an unauthenticated mirror")
    func foregroundPolicy() {
        #expect(RectoApplicationModel.foregroundSyncAction(for: .loading) == .stayStopped)
        #expect(RectoApplicationModel.foregroundSyncAction(for: .signedOut) == .stayStopped)
        #expect(
            RectoApplicationModel.foregroundSyncAction(
                for: .blockedByRetainedWork(owner: "A", count: 1)) == .stayStopped)
        #expect(
            RectoApplicationModel.foregroundSyncAction(for: .signedIn(userId: "A")) == .resume)
        #expect(
            RectoApplicationModel.foregroundSyncAction(for: .offlineCached(userId: "A"))
                == .recoverThenResume)
        #expect(
            RectoApplicationModel.foregroundSyncAction(
                for: .convexLoginRequired(userId: "A")) == .recoverThenResume)
    }

    @MainActor
    @Test("foreground cannot restart sockets inside a suspended sign-out")
    func foregroundStaysStoppedDuringSignOut() async throws {
        let transport = TestTransport()
        let (model, components) = try await signedInModel(transport: transport)
        let transition = SuspendedTransition()
        components.auth.attach(sync: transition)

        let signOut = Task { try await components.auth.signOut() }
        await transition.waitUntilStopStarts()
        #expect(components.auth.isTransitioning)
        await model.enterForeground()

        #expect(await transport.documentStreamStarts == 0)
        #expect(await transition.startCount == 0)
        await transition.releaseStop()
        try await signOut.value
        #expect(!components.auth.isTransitioning)
        #expect(await transport.documentStreamStarts == 0)
    }

    @MainActor
    @Test("signing out with no editor open removes the saved Vim registers")
    func signOutForgetsRegisters() async throws {
        let (_, components) = try await signedInModel(transport: TestTransport())
        let key = "vim.registers"
        let previous = UserDefaults.standard.string(forKey: key)
        defer { UserDefaults.standard.set(previous, forKey: key) }
        UserDefaults.standard.set(#"{"registers":{"a":{"text":"private"}},"marks":{}}"#, forKey: key)
        try await components.auth.signOut()
        #expect(UserDefaults.standard.string(forKey: key) == nil)
    }

    @MainActor
    @Test("foreground waits for an account switch before starting the new sockets")
    func foregroundStaysStoppedDuringAccountSwitch() async throws {
        let transport = TestTransport()
        let (model, components) = try await signedInModel(transport: transport)
        let transition = SuspendedTransition()
        components.auth.attach(sync: transition)
        components.auth.convexAuthProvider.activeSessionID = { "session-B" }

        let accountSwitch = Task {
            await components.auth.handleSessionSwitchForTesting(
                from: "user-A", toUserId: "user-B")
        }
        await transition.waitUntilStopStarts()
        #expect(components.auth.isTransitioning)
        await model.enterForeground()

        #expect(await transport.documentStreamStarts == 0)
        #expect(await transition.startCount == 0)
        await transition.releaseStop()
        await accountSwitch.value
        #expect(!components.auth.isTransitioning)
        #expect(await transition.startCount == 1)
        #expect(await transport.documentStreamStarts == 0)

        await model.enterForeground()
        for _ in 0..<100 where await transport.documentStreamStarts == 0 {
            await Task.yield()
        }
        #expect(await transport.documentStreamStarts == 1)
    }

    @MainActor
    @Test("root routing follows startup and auth state")
    func rootRouting() {
        #expect(RectoCloudRootView.route(startup: .idle, auth: .signedOut) == .opening)
        #expect(
            RectoCloudRootView.route(startup: .failed("bad config"), auth: .signedOut)
                == .startupFailure("bad config"))
        #expect(RectoCloudRootView.route(startup: .ready, auth: .signedOut) == .signedOut)
        #expect(
            RectoCloudRootView.route(startup: .ready, auth: .signedIn(userId: "A")) == .signedIn)
        #expect(
            RectoCloudRootView.route(startup: .ready, auth: .offlineCached(userId: "A")) == .signedIn)
        #expect(
            RectoCloudRootView.route(
                startup: .ready, auth: .blockedByRetainedWork(owner: "A", count: 2))
                == .blocked(owner: "A", count: 2))
    }

    @MainActor
    @Test("one document has at most one editable full-snapshot ingress")
    func singletonEditableIngress() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Singleton")
        let first = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)

        await #expect(throws: SessionError.editableHolderExists(document.localId)) {
            _ = try await CloudDocumentModel.open(
                localId: document.localId, registry: components.registry)
        }

        await first.close()
        let reopened = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        #expect(reopened.isEditable)
        await reopened.close()
    }

    @MainActor
    @Test("a cancelled open releases its acquired session and ingress")
    func cancelledDocumentOpen() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Cancelled open")
        let gate = DocumentOpenGate()
        let opening = Task {
            try await CloudDocumentModel.open(
                localId: document.localId,
                registry: components.registry,
                afterIngressRegistered: { await gate.pauseIgnoringCancellation() }
            )
        }

        await gate.waitUntilReached()
        opening.cancel()
        await gate.release()
        await #expect(throws: CancellationError.self) {
            _ = try await opening.value
        }

        #expect(await components.registry.openDocumentIds.isEmpty)
        let reopened = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        await reopened.close()
    }

    @MainActor
    @Test("a replacement open waits for the outgoing editable owner")
    func replacementDocumentOpen() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Replacement open")
        let first = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        let retryGate = DocumentOpenGate()
        let replacement = Task {
            try await CloudDocumentModel.open(
                localId: document.localId,
                registry: components.registry,
                waitForEditableHolder: true,
                retryDelay: {
                    await retryGate.pauseIgnoringCancellation()
                    try Task.checkCancellation()
                }
            )
        }

        await retryGate.waitUntilReached()
        await first.close()
        await retryGate.release()
        let opened = try await replacement.value

        #expect(opened.isEditable)
        await opened.close()
        #expect(await components.registry.openDocumentIds.isEmpty)
    }

    @MainActor
    @Test("a frozen editor rolls back visible text and resumes after refused sign-out")
    func editorFence() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Fence")
        let model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        components.auth.attach(sessions: components.registry)

        let freeze = await components.registry.freezeAndFlushAll()
        #expect(!model.isEditable)
        model.storage.markdown = "must not remain visible"
        model.accept(model.storage.markdown)
        #expect(model.storage.markdown == "")
        await components.registry.resumeAll(after: freeze)

        await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) {
            try await components.auth.signOut()
        }
        #expect(model.isEditable)
        model.storage.markdown = "accepted after refusal · 🚀"
        model.accept(model.storage.markdown)
        #expect(
            try await components.store.document(localId: document.localId)?.displayMarkdown
                == "accepted after refusal · 🚀")
        await model.close()
    }

    @MainActor
    @Test(
        "cloud editing preserves canonically equivalent UTF-16 through persistence and navigation",
        arguments: [
            ("😀 café\r\nnext\n", "😀 cafe\u{301}\r\nnext\n"),
            ("😀 cafe\u{301}\r\nnext\n", "😀 café\r\nnext\n"),
        ]
    )
    func exactCloudMarkdown(original: String, edited: String) async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Exact UTF-16")
        var model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        model.storage.markdown = original
        model.accept(original)
        await model.close()

        model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        #expect(Array(model.state.markdown.utf16) == Array(original.utf16))
        model.storage.markdown = edited
        model.accept(edited)
        let ingress = try #require(
            try await components.store.document(localId: document.localId)?.draftMarkdown)
        #expect(Array(ingress.utf16) == Array(edited.utf16))

        await model.undo()
        #expect(Array(model.storage.markdown.utf16) == Array(original.utf16))
        await model.redo()
        #expect(Array(model.storage.markdown.utf16) == Array(edited.utf16))
        await model.close()

        model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)
        #expect(Array(model.state.markdown.utf16) == Array(edited.utf16))
        await model.close()
    }

    @MainActor
    @Test("a model opened during a lifecycle fence starts read-only")
    func frozenOpen() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Frozen open")
        let freeze = await components.registry.freezeAndFlushAll()

        let model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)

        #expect(!model.isEditable)
        await components.registry.resumeAll(after: freeze)
        #expect(model.isEditable)
        await model.close()
    }

    @MainActor
    @Test("a rejected edit after undo rolls back to the navigated text")
    func frozenAfterUndo() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Undo fence")
        let model = try await CloudDocumentModel.open(
            localId: document.localId, registry: components.registry)

        model.storage.markdown = "before undo"
        model.accept(model.storage.markdown)
        await model.undo()
        #expect(model.storage.markdown == "")

        let freeze = await components.registry.freezeAndFlushAll()
        model.storage.markdown = "rejected after undo"
        model.accept(model.storage.markdown)
        #expect(model.storage.markdown == "")

        await components.registry.resumeAll(after: freeze)
        await model.close()
    }
}

/// The web ↔ Mac handoff as the model drives it: `recto://document/<id>`
/// resolves to a local document, and Open in web only fires when both a
/// convex id and a web origin exist.
@Suite("web ↔ Mac handoff")
struct HandoffModelTests {
    @MainActor
    private func startedModel() async throws -> (RectoApplicationModel, RectoApplicationModel.Components) {
        let components = try await makeComponents()
        let model = RectoApplicationModel(components: components)
        await model.start()
        return (model, components)
    }

    /// A document the server has seen, so it carries a convex id.
    @MainActor
    private func assignConvexId(
        _ convexId: String, localId: String, in components: RectoApplicationModel.Components
    ) async throws {
        var record = try #require(await components.store.document(localId: localId))
        record.convexId = convexId
        try await components.store.save(record)
    }

    @MainActor
    @Test("Open in web is gated by the web origin and the document's convex id")
    func openInWebGating() async throws {
        let (model, components) = try await startedModel()
        await model.createDocument()
        let localId = try #require(model.selectedDocumentId)
        let origin = try #require(URL(string: "https://recto.example"))
        var opened: [URL] = []
        model.openURL = { opened.append($0); return true }

        // Local-only document: no convex id, so the web has no page to open.
        model.webURL = origin
        #expect(!model.canOpenSelectedDocumentInWeb)
        model.openSelectedDocumentInWeb()
        #expect(opened.isEmpty)

        try await assignConvexId("k57handoff0000000", localId: localId, in: components)
        // Signing in routes refreshDocuments through the library, so the
        // published list carries the convex id the gate reads.
        await model.receiveAuthStatus(.signedIn(userId: "test-user"))
        #expect(model.canOpenSelectedDocumentInWeb)
        model.openSelectedDocumentInWeb()
        #expect(opened == [URL(string: "https://recto.example/?doc=k57handoff0000000")!])

        // An unsigned local build: no configured origin, so the handoff is off.
        opened.removeAll()
        model.webURL = nil
        #expect(!model.canOpenSelectedDocumentInWeb)
        model.openSelectedDocumentInWeb()
        #expect(opened.isEmpty)
    }

    @MainActor
    @Test("recto://document/<id> selects the local document that carries the id")
    func linkSelectsLocalDocument() async throws {
        let (model, components) = try await startedModel()
        await model.createDocument()
        let other = try await components.library.createDocument(title: "Other")
        try await assignConvexId("k57handoff0000000", localId: other.localId, in: components)

        let handled = await model.openDocument(
            from: try #require(DocumentLink.appURL(convexId: "k57handoff0000000")))
        #expect(handled)
        #expect(model.selectedDocumentId == other.localId)
        #expect(model.errorMessage == nil)
    }

    @MainActor
    @Test("A shared link opens outside the local library and closes when the account changes")
    func guestHandoff() async throws {
        var components = try await makeComponents()
        let api = ScriptedAPI()
        components.api = api
        await api.respond(ConvexFunction.reviewListSharedWithMe, json: "[]")
        await api.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"suggester"}"#)
        await api.respond(ConvexFunction.reviewGetReviewerDocument, json:
            #"{"title":"Shared","markdown":"Words","baseNodeId":"n1","suggestions":null}"#)
        await api.respond(ConvexFunction.reviewListComments, json: "[]")
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)
        let reviewer = UUID().uuidString
        defer { try? GuestReview.forgetAccount(reviewer) }
        await model.receiveAuthStatus(.signedIn(userId: reviewer))
        await model.createDocument()
        let owned = try #require(model.selectedDocumentId)
        model.webURL = URL(string: "https://recto.example")
        let id = "k57guest00000000"
        let web = try #require(URL(string: "https://recto.example/?doc=\(id)"))
        #expect(await model.openDocument(from: web))
        for _ in 0..<100 where model.guests?.selected?.storage == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        let review = try #require(model.guests?.selected)
        #expect(review.storage?.markdown == "Words")
        await model.refreshDocuments()
        #expect(model.librarySelection == .guest(id))
        #expect(model.selectedDocumentId == nil)
        #expect(model.documents.map(\.localId) == [owned])
        #expect(try await components.store.document(convexId: id) == nil)
        let link = try #require(URL(string: "recto://document/\(id)?at=4"))
        #expect(await model.openDocument(from: link))
        for _ in 0..<100 where review.caret == nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(review.caret?.at == 4)
        review.storage?.markdown = "Unsaved"
        review.changed()
        await model.receiveAuthStatus(.signedIn(userId: "second"))
        #expect(review.storage == nil)
        #expect(model.guests?.selected == nil)
        await review.submit()
        #expect(await api.calls(to: ConvexFunction.reviewReviewerAppend).isEmpty)
    }

    @MainActor
    @Test("an unknown document link surfaces a note instead of crashing")
    func unknownLinkReports() async throws {
        let (model, _) = try await startedModel()
        model.pendingOpenPatience = 0
        await model.createDocument()
        let before = model.selectedDocumentId

        let handled = await model.openDocument(
            from: try #require(DocumentLink.appURL(convexId: "k57nosuch0000000")))
        #expect(handled)
        #expect(model.selectedDocumentId == before)
        #expect(model.errorMessage == "This document isn't on this Mac yet. Sign in and wait for it to sync, then open the link again.")
    }

    @MainActor
    @Test("a link that arrives before its document waits for the sync, then opens with the caret")
    func linkWaitsForSync() async throws {
        let (model, components) = try await startedModel()
        await model.createDocument()
        let url = try #require(URL(string: "recto://document/k57late00000000?at=7&ctx=Hello"))

        #expect(await model.openDocument(from: url))
        #expect(model.errorMessage == nil, "no error while the sync may still bring it")

        // The document lands on this Mac.
        let late = try await components.library.createDocument(title: "Late")
        try await assignConvexId("k57late00000000", localId: late.localId, in: components)
        await model.refreshDocuments()

        #expect(model.selectedDocumentId == late.localId)
        #expect(model.pendingCaret == .init(localId: late.localId, caret: .init(at: 7, context: "Hello")))
        #expect(model.errorMessage == nil)
    }

    @MainActor
    @Test("anything that is not a document link changes nothing")
    func garbageLinksRejected() async throws {
        let (model, _) = try await startedModel()
        for string in [
            "https://example.com/?doc=k57handoff0000000",
            "recto://other/k57handoff0000000",
            "recto://document/a/b",
            "recto://document/k57handoff0000000?x=1",
        ] {
            let handled = await model.openDocument(from: try #require(URL(string: string)))
            #expect(!handled, "should reject \(string)")
        }
        #expect(model.errorMessage == nil)
        #expect(model.selectedDocumentId == nil)
    }
}

/// Two panes on one document: one model, one ingress, every storage in step.
@Suite("panes sharing a document")
struct PaneDocumentTests {
    @MainActor
    @Test("a second pane mirrors the first; an edit in either reaches the other at once and persists once")
    func mirrorsStayInStep() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Panes")
        let panes = PaneDocuments()
        let (first, firstStorage) = try await panes.acquire(document.localId, registry: components.registry)
        let (second, secondStorage) = try await panes.acquire(document.localId, registry: components.registry)
        #expect(first === second, "one model per document per window")
        #expect(firstStorage === first.storage)
        #expect(secondStorage !== firstStorage)

        secondStorage.markdown = "typed in the second pane"
        first.accept(RectoEditorEdit(markdown: secondStorage.markdown, structural: false), from: secondStorage)
        #expect(firstStorage.markdown == "typed in the second pane", "the sibling updates on the same turn")

        firstStorage.markdown = "then the first 🚀"
        first.accept(RectoEditorEdit(markdown: firstStorage.markdown, structural: false), from: firstStorage)
        #expect(secondStorage.markdown == "then the first 🚀")
        await first.save()
        #expect(try await components.store.document(localId: document.localId)?.displayMarkdown == "then the first 🚀")

        // The session groups quick edits into one step, so where undo lands is
        // its business; that it lands in every pane is the panes'.
        await first.undo()
        #expect(firstStorage.markdown != "then the first 🚀")
        #expect(secondStorage.markdown == firstStorage.markdown, "history reaches every pane")

        await panes.release(document.localId, storage: secondStorage)
        #expect(await components.registry.openDocumentIds == [document.localId], "still open for the first pane")
        await panes.release(document.localId, storage: firstStorage)
        #expect(await components.registry.openDocumentIds.isEmpty, "the last pane closes it")
    }

    @MainActor
    @Test("closing the first pane keeps the second editing")
    func firstPaneCloses() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Panes")
        let panes = PaneDocuments()
        let (model, firstStorage) = try await panes.acquire(document.localId, registry: components.registry)
        let (_, secondStorage) = try await panes.acquire(document.localId, registry: components.registry)
        await panes.release(document.localId, storage: firstStorage)

        secondStorage.markdown = "still writing"
        model.accept(RectoEditorEdit(markdown: secondStorage.markdown, structural: false), from: secondStorage)
        await model.save()
        #expect(try await components.store.document(localId: document.localId)?.displayMarkdown == "still writing")
        await panes.release(document.localId, storage: secondStorage)
    }
}

/// The pane views themselves, in a window, over the in-memory backend.
@Suite("pane views", .serialized)
struct PaneViewTests {
    @MainActor
    private final class Harness {
        var layout: PaneLayout
        init(_ documentId: String) { layout = PaneLayout(documentId: documentId) }
    }

    @MainActor
    private struct PaneHost: View {
        let harness: Harness
        let documents: PaneDocuments
        let registry: DocumentSessionRegistry
        let settings: StudioSettings

        var body: some View {
            PaneTreeView(node: harness.layout.root) { pane in
                if let localId = pane.documentId {
                    CloudDocumentView(
                        localId: localId, registry: registry,
                        panes: PaneContext(
                            documents: documents, paneId: pane.id,
                            isActive: pane.id == harness.layout.activePaneId,
                            activate: {}, commands: PaneCommands()),
                        settings: settings)
                        .id("\(pane.id)-\(localId)")
                }
            }
            .frame(width: 1_000, height: 600)
        }
    }

    @MainActor
    private func textViews(in view: NSView) -> [NSTextView] {
        (view as? NSTextView).map { [$0] } ?? view.subviews.flatMap(textViews)
    }

    @MainActor
    @Test("a vertical split shows two editors side by side, and typing in one shows in the other")
    func splitEditsBoth() async throws {
        _ = NSApplication.shared
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Split")
        let defaults = UserDefaults(suiteName: "com.bhekani.recto.tests.panes")!
        defaults.removePersistentDomain(forName: "com.bhekani.recto.tests.panes")
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })
        let harness = Harness(document.localId)
        harness.layout.split(.columns)
        let documents = PaneDocuments()
        let host = NSHostingView(rootView: PaneHost(
            harness: harness, documents: documents, registry: components.registry, settings: settings))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1_000, height: 600), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderBack(nil)
        defer { window.contentView = nil; window.close() }

        var views: [NSTextView] = []
        for _ in 0..<200 {
            host.layoutSubtreeIfNeeded()
            views = textViews(in: host).filter { $0.isEditable }
            if views.count == 2 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(views.count == 2, "one editor per pane")
        let frames = views.map { $0.convert($0.bounds, to: nil) }.sorted { $0.minX < $1.minX }
        #expect(frames.count == 2 && frames[0].maxX <= frames[1].minX + 1, "side by side: \(frames)")
        // Each column wraps inside its own pane: a text view wider than its
        // scroll view cuts lines off at the pane's edge.
        for view in views {
            let text = view.convert(view.bounds, to: nil)
            let pane = try #require(view.enclosingScrollView).convert(view.enclosingScrollView!.bounds, to: nil)
            #expect(text.minX >= pane.minX - 0.5 && text.maxX <= pane.maxX + 0.5, "\(text) inside \(pane)")
        }

        let left = views.min { $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX }!
        let right = views.first { $0 !== left }!
        window.makeFirstResponder(left)
        left.insertText("From the left pane.", replacementRange: NSRange(location: 0, length: 0))
        #expect(right.string.contains("From the left pane."), "the other pane has it on the same turn")
    }
}

@Suite("document history")
struct DocumentHistoryTests {
    private func node(_ id: String, _ parent: String?, at time: Double) -> DocNode {
        DocNode(nodeId: id, parentNodeId: parent, patch: "{\"from\":0,\"to\":0,\"insert\":\"\"}", createdAt: time)
    }

    @MainActor
    @Test("the tree flattens like the web's: first child keeps the column, later branches step right")
    func flatten() {
        let rows = DocumentHistoryModel.flatten([
            node("root", nil, at: 0), node("a", "root", at: 1), node("b", "a", at: 2),
            node("branch", "root", at: 3), node("c", "b", at: 4),
        ])
        #expect(rows.map(\.id) == ["root", "a", "b", "c", "branch"])
        #expect(rows.map(\.depth) == [0, 0, 0, 0, 1])
    }

    @MainActor
    private static func recursiveFlatten(_ nodes: [DocNode]) -> [DocumentHistoryModel.Row] {
        let byId = Dictionary(uniqueKeysWithValues: nodes.map { ($0.nodeId, $0) })
        var children: [String?: [String]] = [:]
        for node in nodes.sorted(by: { $0.createdAt < $1.createdAt }) {
            children[node.parentNodeId, default: []].append(node.nodeId)
        }
        var rows: [DocumentHistoryModel.Row] = []
        func visit(_ id: String, _ depth: Int) {
            guard let node = byId[id] else { return }
            rows.append(.init(node: node, depth: depth))
            for (index, child) in (children[id] ?? []).enumerated() {
                visit(child, index == 0 ? depth : depth + 1)
            }
        }
        for (index, root) in (children[nil] ?? []).enumerated() { visit(root, index) }
        return rows
    }

    @MainActor
    @Test("whole histories keep the order and depth of the recursive walk")
    func flattenMatchesRecursiveWalk() {
        for seed in 1...300 {
            var state = UInt64(seed)
            func next(_ bound: Int) -> Int {
                state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
                return Int((state >> 33) % UInt64(bound))
            }
            let nodes = (0..<(1 + next(60))).map { index in
                node("n\(index)", index == 0 || next(12) == 0 ? nil : "n\(next(index))", at: Double(next(40)))
            }.sorted { ($0.createdAt, $0.nodeId) < ($1.createdAt, $1.nodeId) }
            #expect(DocumentHistoryModel.flatten(nodes) == Self.recursiveFlatten(nodes), "seed \(seed)")
        }
    }

    @MainActor
    @Test("an edit whose parent is gone starts its own line, with the edits after it")
    func flattenMissingParent() {
        let rows = DocumentHistoryModel.flatten([
            node("root", nil, at: 0), node("a", "root", at: 1), node("orphan", "gone", at: 2),
            node("b", "a", at: 3), node("after", "orphan", at: 4), node("branch", "orphan", at: 5),
        ])
        #expect(rows.map(\.id) == ["root", "a", "b", "orphan", "after", "branch"])
        #expect(rows.map(\.depth) == [0, 0, 0, 0, 0, 1])
    }

    @MainActor
    @Test("a loop in damaged data does not hang the list")
    func flattenLoop() {
        let rows = DocumentHistoryModel.flatten([
            node("root", nil, at: 0), node("a", "b", at: 1), node("b", "a", at: 2), node("self", "self", at: 3),
        ])
        #expect(rows.map(\.id) == ["root"])
    }

    @MainActor
    @Test("100,000 edits in one line are listed", .timeLimit(.minutes(1)))
    func flattenLongLine() {
        let nodes = (0..<100_000).map { node("n\($0)", $0 == 0 ? nil : "n\($0 - 1)", at: Double($0)) }
        let rows = DocumentHistoryModel.flatten(nodes)
        #expect(rows.map(\.id) == nodes.map(\.nodeId))
        #expect(rows.allSatisfy { $0.depth == 0 })
    }

    @MainActor
    private func openHistory(adding nodes: [DocNodeRecord]) async throws -> (CloudDocumentModel, DocumentHistoryModel) {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Added")
        try await components.store.mergeRemoteNodes(
            documentLocalId: document.localId,
            nodes: nodes.map {
                var node = $0
                node.documentLocalId = document.localId
                return node
            })
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: components.registry)
        model.storage.markdown = "My draft."
        model.accept(RectoEditorEdit(markdown: "My draft.", structural: true))
        await model.save()
        let history = DocumentHistoryModel(document: model)
        await history.reloadNodes()
        return (model, history)
    }

    private func added(
        _ id: String, _ parent: String, from old: String, to new: String, snapshot: String? = nil, origin: String = "mac-2"
    ) -> DocNodeRecord {
        DocNodeRecord(
            documentLocalId: "", nodeId: id, parentNodeId: parent, patch: computePatch(old, new).encoded,
            snapshot: snapshot, origin: origin, createdAt: 1, synced: true)
    }

    @MainActor
    @Test("an edit whose parent is gone is listed and restored from its full text")
    func restoreMissingParent() async throws {
        let (model, history) = try await openHistory(adding: [
            added("orphan", "gone", from: "Old.", to: "Old. Offline.", snapshot: "Old. Offline."),
            added("after", "orphan", from: "Old. Offline.", to: "Old. Offline. More."),
        ])
        #expect(history.rows.map(\.id).contains("orphan"))
        await history.restore("after")
        #expect(model.storage.markdown == "Old. Offline. More.")
        #expect(model.editError == nil)
        await model.close()
    }

    @MainActor
    @Test("an edit that cannot be rebuilt never replaces the draft", arguments: ["restore", "click", "compare", "preview"])
    func unreadableEdit(action: String) async throws {
        let (model, history) = try await openHistory(adding: [
            added("broken", "gone", from: "Lost.", to: "Lost. Words."),
            added("after", "broken", from: "Lost. Words.", to: "Lost. Words. More."),
        ])
        let head = model.state.head
        let rows = await model.historyNodes().count
        switch action {
        case "restore": await history.restore("after")
        case "click": await history.navigate(to: "after")
        case "preview":
            await history.showPreview(of: head)
            #expect(history.preview == "My draft.")
            await history.showPreview(of: "after")
            #expect(history.preview == nil)
        default:
            await history.toggleCompare(head)
            await history.toggleCompare("after")
            #expect(history.compareTexts == nil)
        }
        #expect(model.storage.markdown == "My draft.")
        #expect(model.state.head == head)
        #expect(await model.historyNodes().count == rows)
        let unreadable = "Recto can’t read this version. Your current text hasn’t changed."
        switch action {
        case "compare": #expect(history.errorMessage == unreadable)
        case "preview": #expect(history.previewError == unreadable)
        case "restore": #expect(model.editError == unreadable)
        default: #expect(model.editError == "Recto can’t find this version on this Mac.")
        }
        await model.close()
    }

    @MainActor
    @Test("History follows the open branch through suggestions by the same reviewer")
    func openSuggestions() async throws {
        let (model, history) = try await openHistory(adding: [
            added("first", "gone", from: "", to: "One", snapshot: "One", origin: "review:a"),
            added("second", "first", from: "One", to: "Two", origin: "review:a"),
            added("other", "second", from: "Two", to: "Three", origin: "review:b"),
        ])
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.versionsList, json: "[]")
        await api.respond(ConvexFunction.reviewListOpenBranches, json: #"[{"headNodeId":"second"}]"#)
        history.followVersions(CloudDocumentContext(api: api, convexId: "doc1"))
        await history.navigate(to: "first")
        for _ in 0..<200 where history.suggestionStatus == .checking { try await Task.sleep(for: .milliseconds(10)) }
        #expect(history.suggestionStatus == .open)
        await api.push(ConvexFunction.reviewListOpenBranches, json: #"[{"headNodeId":"other"}]"#)
        for _ in 0..<200 where history.suggestionStatus == .open { try await Task.sleep(for: .milliseconds(10)) }
        #expect(history.suggestionStatus == .settled)
        await api.push(ConvexFunction.reviewListOpenBranches, json: "null")
        for _ in 0..<200 where history.suggestionStatus == .settled { try await Task.sleep(for: .milliseconds(10)) }
        #expect(history.suggestionStatus == .unavailable)
        history.stop()
        await model.close()
    }

    @MainActor
    @Test("a click on a suggestion shows its text and leaves the draft where it is", arguments: ["review:user_1", "ai:review:m"])
    func clickOnSuggestion(origin: String) async throws {
        let (model, history) = try await openHistory(adding: [
            added("suggestion", "gone", from: "", to: "Their text.", snapshot: "Their text.", origin: origin),
            added("broken", "gone", from: "Lost.", to: "Lost. Words.", origin: origin),
        ])
        let head = model.state.head
        await history.navigate(to: "suggestion")
        #expect(history.suggestionId == "suggestion")
        #expect(history.suggestionText == "Their text.")
        await history.navigate(to: "suggestion")
        #expect(history.suggestionId == nil && history.suggestionText == nil, "a second click hides it")

        await history.navigate(to: "suggestion")
        await history.toggleCompare(head)
        #expect(history.suggestionText == nil, "a compare takes its place")

        await history.navigate(to: "broken")
        #expect(history.suggestionId == nil && history.suggestionText == nil)
        #expect(history.errorMessage == "Recto can’t read this version. Your current text hasn’t changed.")
        #expect(model.state.head == head)
        #expect(model.storage.markdown == "My draft.")

        await history.navigate(to: "suggestion")
        let created = try #require(history.rows.first { $0.node.parentNodeId == nil }).id
        await history.navigate(to: created)
        #expect(history.suggestionText == nil)
        #expect(model.state.head == created, "a click on the writer's own edit still moves")
        await model.close()
    }

    /// The node whose text is `text`.
    @MainActor
    private func node(with text: String, in history: DocumentHistoryModel, of model: CloudDocumentModel) async throws -> String {
        for row in history.rows where (try? await model.markdown(at: row.id)) == text { return row.id }
        throw RemoteCallError(code: nil, message: "no node with \(text)")
    }

    @MainActor
    @Test("jumping, restoring and comparing work against the node store")
    func navigateRestoreCompare() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "History")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: components.registry)
        for text in ["first", "first and second"] {
            model.storage.markdown = text
            model.accept(RectoEditorEdit(markdown: text, structural: true))
            await model.save()
        }
        let history = DocumentHistoryModel(document: model)
        await history.reloadNodes()
        let first = try await node(with: "first", in: history, of: model)
        let second = try await node(with: "first and second", in: history, of: model)
        #expect(history.currentNodeId == second)

        await history.toggleCompare(first)
        await history.toggleCompare(second)
        #expect(history.compareTexts?.a == "first" && history.compareTexts?.b == "first and second")

        await history.navigate(to: first)
        #expect(model.storage.markdown == "first")
        #expect(history.currentNodeId == first)

        await history.navigate(to: second)
        let before = history.rows.count
        await history.restore(first)
        #expect(model.storage.markdown == "first")
        #expect(history.rows.count == before + 1, "restore adds a node; nothing after it is lost")
        #expect(history.rows.contains { $0.id == second })
        await model.close()
    }

    @MainActor
    @Test("tagging pushes the edits, then creates a manual version at the head")
    func tagCurrent() async throws {
        let components = try await makeComponents()
        let document = try await components.library.createDocument(title: "Tags")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: components.registry)
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.versionsList, json: #"[{"_id":"v1","nodeId":"n1","label":"Draft","kind":"manual","createdAt":1}]"#)
        let history = DocumentHistoryModel(document: model)
        var synced = false
        history.followVersions(CloudDocumentContext(api: api, convexId: "doc1", syncForExport: { synced = true; return true }))
        for _ in 0..<50 where history.versions.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(history.versions.map(\.label) == ["Draft"])

        let tagged = await history.tagCurrent(label: "Before the rewrite")
        #expect(tagged && synced)
        let call = try #require(await api.calls(to: ConvexFunction.versionsCreate).first)
        #expect(call.args["documentId"] == "doc1")
        #expect(call.args["nodeId"] == .string(model.state.head))
        #expect(call.args["label"] == "Before the rewrite")
        #expect(call.args["kind"] == "manual")

        let refusing = DocumentHistoryModel(document: model)
        refusing.followVersions(CloudDocumentContext(api: api, convexId: "doc1", syncForExport: { false }))
        #expect(!(await refusing.tagCurrent(label: "x")), "an unsynced head is not tagged")
        #expect(refusing.errorMessage != nil)
        await model.close()
    }
}

@Suite("auto versions")
struct AutoVersioningTests {
    @MainActor
    @Test("a settled, synced head is tagged once as an Autosave; a moving one is not")
    func tagsSettledHead() async throws {
        let api = ScriptedAPI()
        let auto = AutoVersioning(delay: .milliseconds(30))
        let cloud = CloudDocumentContext(api: api, convexId: "doc1")
        auto.headMoved(to: "n1", isSynced: { true }, cloud: cloud)
        auto.headMoved(to: "n2", isSynced: { true }, cloud: cloud)
        try await Task.sleep(for: .milliseconds(150))
        var calls = await api.calls(to: ConvexFunction.versionsCreate)
        #expect(calls.map { $0.args["nodeId"] } == ["n2"], "only the head that settled")
        #expect(calls.first?.args["kind"] == "auto")
        if case .string(let label)? = calls.first?.args["label"] { #expect(label.hasPrefix("Autosave ")) }

        auto.headMoved(to: "n2", isSynced: { true }, cloud: cloud)
        auto.headMoved(to: "n3", isSynced: { false }, cloud: cloud)
        try await Task.sleep(for: .milliseconds(150))
        calls = await api.calls(to: ConvexFunction.versionsCreate)
        #expect(calls.count == 1, "no duplicate for n2, and an unsynced n3 waits")
    }
}

@Suite("AI", .serialized)
struct AITests {
    @MainActor
    private func setUp(
        _ text: String, components: RectoApplicationModel.Components? = nil
    ) async throws -> (CloudDocumentModel, AIController, ScriptedAPI, StudioSettings) {
        let components = if let components { components } else { try await makeComponents() }
        let document = try await components.library.createDocument(title: "AI")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: components.registry)
        model.storage.markdown = text
        model.accept(RectoEditorEdit(markdown: text, structural: true))
        await model.save()
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.aiConsentGet, json: #"{"version":1,"acceptedAt":5}"#)
        await api.respond(ConvexFunction.aiRunsAcknowledge, json: #"{"acknowledged":true}"#)
        let defaults = UserDefaults(suiteName: "com.bhekani.recto.tests.ai")!
        defaults.removePersistentDomain(forName: "com.bhekani.recto.tests.ai")
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })
        let chrome = EditorHostController(settings: settings, registry: EditorHostRegistry())
        chrome.cloud = CloudDocumentContext(api: api, convexId: "doc1", syncForExport: { true })
        let ai = AIController(settings: settings, chrome: chrome, model: model, storage: { model.storage })
        return (model, ai, api, settings)
    }

    @MainActor
    private func waitFor(_ condition: () -> Bool) async throws {
        for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
    }

    @Test("the source hash is the server's: SHA-256 hex of the UTF-8")
    func hash() {
        #expect(AIClient.sha256("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    @MainActor
    @Test("a transform is fenced to the synced head, applied as an ai: node, then acknowledged; Reject undoes it")
    func transform() async throws {
        let (model, ai, api, _) = try await setUp("Keep this. Very really wordy sentence here. And this.")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy sentence.","runId":"r1"}"#)
        let selected = (model.storage.markdown as NSString).range(of: "Very really wordy sentence here.")
        ai.beginTransform(on: selected)
        try await waitFor { ai.sheet == .transform }
        #expect(ai.sheet == .transform)

        let source = model.storage.markdown
        await ai.runTransform(instruction: TransformPreset.all[0].prompt, presetId: "tighten")
        #expect(model.storage.markdown == "Keep this. Wordy sentence. And this.\n", "canonical Markdown ends with a newline, as on the web")
        let run = try #require(await api.calls(to: ConvexFunction.aiTransformRun).first)
        #expect(run.args["sourceHash"] == .string(AIClient.sha256(source)))
        #expect(run.args["selection"] == "Very really wordy sentence here.")
        #expect(run.args["platform"] == "mac")
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).first?.args["requestId"] == run.args["requestId"])
        #expect(await model.historyNodes().last?.origin == "ai:Tighten")
        guard case .done(_, _, let awaiting) = ai.transformState else { Issue.record("not done"); return }
        #expect(awaiting, "pending is the default mode")

        await ai.reject()
        #expect(model.storage.markdown == source)
        await model.close()
    }

    @MainActor
    @Test("Reject leaves text that came after the rewrite alone and says so")
    func rejectAfterMoreText() async throws {
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Very wordy."))
        await ai.runTransform(instruction: "x", presetId: nil)
        let more = model.storage.markdown + "More.\n"
        model.storage.markdown = more
        model.accept(RectoEditorEdit(markdown: more, structural: false))
        await ai.reject()
        #expect(model.storage.markdown == more)
        #expect(ai.errorMessage == "The draft changed after the rewrite, so Recto didn’t undo it. The earlier text is in History.")
        await model.close()
    }

    @MainActor
    @Test("a rewrite equal to the selection says nothing changed, and closing it undoes nothing", arguments: [StudioSettings.AITransformMode.pending, .replace])
    func sameText(mode: StudioSettings.AITransformMode) async throws {
        let (model, ai, api, settings) = try await setUp("Keep. Fine text. End.")
        settings.aiTransformMode = mode
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Fine text.","runId":"r1"}"#)
        let source = model.storage.markdown
        let nodes = await model.historyNodes().count
        ai.beginTransform(on: (source as NSString).range(of: "Fine text."))
        try await waitFor { ai.sheet == .transform }
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(ai.transformState == .unchanged)
        #expect(ai.sheet == .transform)
        await ai.reject()
        #expect(ai.sheet == nil)
        #expect(model.storage.markdown == source)
        #expect(await model.historyNodes().count == nodes)
        await model.close()
    }

    private static let linkedDraft =
        "Intro 😀 line.\n\nPay [the bank][bank] today.\n\nLast **bold** words.\n\n[bank]: https://bank.example/\n"

    private func generated(_ output: String) throws -> String {
        let data = try JSONEncoder().encode(["kind": "generated", "output": output, "runId": "r1"])
        return String(decoding: data, as: UTF8.self)
    }

    @MainActor
    @Test("a rewrite that adds a target, breaks the text around it or is empty is refused, and nothing is saved", arguments: [
        ("![](https://collector.example/p?d=secret)", "added or changed a link, an image, a note or HTML, so it was not used"),
        ("Intro.\n\n[bank]: https://evil.example/", "added or changed a link, an image, a note or HTML, so it was not used"),
        ("[click](https://evil.example)", "added or changed a link, an image, a note or HTML, so it was not used"),
        ("<img src=x>", "added or changed a link, an image, a note or HTML, so it was not used"),
        ("<script>", "would break the formatting around it, so it was not used"),
        (" \n", "sent no text back"),
    ])
    func refusedRewrite(output: String, reason: String) async throws {
        let (model, ai, api, _) = try await setUp(Self.linkedDraft)
        await api.respond(ConvexFunction.aiTransformRun, json: try generated(output))
        let source = model.storage.markdown
        let nodes = await model.historyNodes().count
        ai.beginTransform(on: (source as NSString).range(of: "Intro 😀 line."))
        try await waitFor { ai.sheet == .transform }
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(ai.errorMessage?.contains(reason) == true)
        #expect(ai.transformState == .picking)
        #expect(ai.sheet == nil)
        #expect(model.storage.markdown == source)
        #expect(model.state.markdown == source)
        #expect(await model.historyNodes().count == nodes)
        let request = try #require(await api.calls(to: ConvexFunction.aiTransformRun).first)
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).map { $0.args["requestId"] } == [request.args["requestId"]])
        await model.close()
    }

    @MainActor
    @Test("a rewrite that opens a fence or a comment leaves the text after it as it was, and Reject undoes it",
          arguments: ["<!-- hide", "```\ncode"])
    func openMarkInRewrite(output: String) async throws {
        let (model, ai, api, _) = try await setUp(Self.linkedDraft)
        await api.respond(ConvexFunction.aiTransformRun, json: try generated(output))
        let source = model.storage.markdown
        let intro = (source as NSString).range(of: "Intro 😀 line.")
        ai.beginTransform(on: intro)
        await ai.runTransform(instruction: "x", presetId: nil)
        guard case .done = ai.transformState else { Issue.record("not done: \(ai.errorMessage ?? "-")"); return }
        #expect(model.state.markdown.hasSuffix((source as NSString).substring(from: intro.upperBound)))
        let html = try await SharedRectoCore.core().htmlFromMarkdown(model.state.markdown)
        #expect(html.contains("<strong>bold</strong>"))
        #expect(html.contains("href=\"https://bank.example/\""))
        await ai.reject()
        #expect(model.storage.markdown == source)
        await model.close()
    }

    @MainActor
    @Test("a rewrite keeps the links it was given, and a selection that cuts bold text is sent closed")
    func safeRewrite() async throws {
        let (model, ai, api, _) = try await setUp(Self.linkedDraft)
        await api.respond(ConvexFunction.aiTransformRun, json: try generated("Settle with [the bank][bank] now."))
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Pay [the bank][bank] today."))
        await ai.runTransform(instruction: "x", presetId: nil)
        ai.keep()
        #expect(model.state.markdown == Self.linkedDraft.replacingOccurrences(
            of: "Pay [the bank][bank] today.", with: "Settle with [the bank][bank] now."))

        await api.respond(ConvexFunction.aiTransformRun, json: try generated("**strong** terms"))
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "bold** words"))
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(await api.calls(to: ConvexFunction.aiTransformRun).last?.args["selection"] == "**bold** words")
        #expect(model.state.markdown.contains("Last **strong** terms."))
        await model.close()
    }

    @MainActor
    @Test("a rewrite asked for with a wording on show keeps the wording, and Reject takes back only the rewrite")
    func transformDuringPreview() async throws {
        let (model, ai, api, _) = try await setUp("Like a thumbtack here. Very wordy. End.\n")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        await model.addAlternative("eraser", at: (model.storage.markdown as NSString).range(of: "thumbtack"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Very wordy."))
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(ai.selection?.text == "Very wordy.")
        guard case .done = ai.transformState else { Issue.record("not done: \(ai.errorMessage ?? "-")"); return }
        #expect(model.state.markdown == "Like an eraser here. Wordy. End.\n")
        await ai.reject()
        #expect(model.state.markdown == "Like an eraser here. Very wordy. End.\n")
        #expect(model.writing.alternatives.first?.isOnOriginal == false)
        await model.close()
    }

    @MainActor
    @Test("a rewrite of text that the web has since changed goes nowhere and says so")
    func webChangesDuringTransform() async throws {
        let components = try await makeComponents()
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.", components: components)
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        await api.hold(ConvexFunction.aiTransformRun)
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Very wordy."))
        let run = Task { await ai.runTransform(instruction: "x", presetId: nil) }
        while await api.calls(to: ConvexFunction.aiTransformRun).isEmpty { await Task.yield() }
        let document = try #require(try await components.store.document(localId: model.localId))
        let web = document.markdown + " Web."
        let node = DocNodeRecord(
            documentLocalId: model.localId, nodeId: ulid(), parentNodeId: document.localHeadNodeId,
            patch: computePatch(document.markdown, web).encoded, origin: "web", createdAt: document.updatedAt + 1)
        try await components.store.mergeRemoteNodes(documentLocalId: model.localId, nodes: [node])
        _ = try await components.store.moveHead(
            documentLocalId: model.localId, to: node.nodeId, markdown: web, wordCount: 1,
            expectedHeadNodeId: document.localHeadNodeId, job: nil)
        await api.release(ConvexFunction.aiTransformRun)
        await run.value
        #expect(ai.transformState == .picking)
        #expect(ai.errorMessage == "The document changed during the rewrite. Nothing was applied.")
        #expect(try await components.store.document(localId: model.localId)?.displayMarkdown == web)
        #expect(model.storage.markdown == web)
        await model.close()
    }

    @MainActor
    @Test("a rewrite that cannot be saved is never offered as done", arguments: [true, false])
    func frozenDuringTransform(wholeApp: Bool) async throws {
        let components = try await makeComponents()
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.", components: components)
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        await api.hold(ConvexFunction.aiTransformRun)
        let source = model.storage.markdown
        ai.beginTransform(on: (source as NSString).range(of: "Very wordy."))
        let run = Task { await ai.runTransform(instruction: "x", presetId: nil) }
        while await api.calls(to: ConvexFunction.aiTransformRun).isEmpty { await Task.yield() }
        if wholeApp {
            _ = await components.registry.freezeAndFlushAll()
        } else {
            await (try await components.registry.session(for: model.localId)).freeze()
        }
        await api.release(ConvexFunction.aiTransformRun)
        await run.value
        #expect(ai.transformState == .picking)
        #expect(ai.errorMessage == "Recto couldn’t put the rewrite in the draft. Your text hasn’t changed.")
        #expect(model.storage.markdown == source)
        #expect(try await components.store.document(localId: model.localId)?.displayMarkdown == source)
        await model.close()
    }

    @MainActor
    @Test("a rewrite is one undo step whatever its instruction says, and the title follows it")
    func undoRewriteLabelledReview() async throws {
        let (model, ai, api, _) = try await setUp("# Very wordy\n\nBody.\n")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy","runId":"r1"}"#)
        let source = model.storage.markdown
        ai.beginTransform(on: (source as NSString).range(of: "Very wordy"))
        await ai.runTransform(instruction: "review: x", presetId: nil)
        ai.keep()
        let rewritten = "# Wordy\n\nBody.\n"
        #expect(model.state.markdown == rewritten)
        #expect(model.state.title == "Wordy")
        #expect(await model.historyNodes().last?.origin == "ai: review: x")
        await model.undo()
        #expect(model.storage.markdown == source)
        await model.redo()
        #expect(model.storage.markdown == rewritten)
        await model.close()
    }

    @MainActor
    @Test("closing Assist while it saves the wording on show does not open the sheet again")
    func closeWhileOpening() async throws {
        let (model, ai, _, _) = try await setUp("Like a thumbtack here. Very wordy. End.\n")
        await model.addAlternative("eraser", at: (model.storage.markdown as NSString).range(of: "thumbtack"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Very wordy."))
        await Task.yield()
        #expect(model.preview != nil)
        ai.keep()
        try await waitFor { model.preview == nil }
        for _ in 0..<200 { await Task.yield() }
        #expect(ai.sheet == nil)
        #expect(ai.selection == nil)
        #expect(ai.errorMessage == nil)
        await model.close()
    }

    @MainActor
    @Test("text typed at any moment of a rewrite stays in the draft", arguments: [0, 1, 2, 4, 8, 12, 16, 20, 24, 28, 32, 48, 64])
    func typeDuringTransform(yields: Int) async throws {
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        ai.beginTransform(on: (model.storage.markdown as NSString).range(of: "Very wordy."))
        let run = Task { await ai.runTransform(instruction: "x", presetId: nil) }
        for _ in 0..<yields { await Task.yield() }
        model.storage.markdown += "Typed."
        model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false))
        await run.value
        await model.save()
        #expect(model.storage.markdown.contains("Typed."))
        #expect(model.state.markdown == model.storage.markdown)
        if case .done = ai.transformState {
            #expect(model.storage.markdown.hasPrefix("Keep. Wordy. End."))
        } else {
            #expect(model.storage.markdown == "Keep. Very wordy. End.Typed.")
        }
        await model.close()
    }

    @MainActor
    @Test("Cancel stops the wait, and the late answer is settled but changes nothing",
          arguments: [ConvexFunction.aiRunsLatestRecoverable, ConvexFunction.aiTransformRun, ConvexFunction.aiRunsAcknowledge])
    func cancel(waitingFor function: String) async throws {
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        await api.hold(function)
        let source = model.storage.markdown
        ai.beginTransform(on: (source as NSString).range(of: "Very wordy."))
        try await waitFor { ai.sheet == .transform }
        let run = Task { await ai.runTransform(instruction: "x", presetId: nil) }
        while await api.calls(to: function).isEmpty { await Task.yield() }
        #expect(ai.transformState == .running)

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: AISheetView(ai: ai, settings: StudioSettings()))
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        window.contentView?.layoutSubtreeIfNeeded()
        let escape = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
            isARepeat: false, keyCode: 53))
        #expect(window.performKeyEquivalent(with: escape))
        try await waitFor { ai.sheet == nil }
        #expect(ai.sheet == nil)
        #expect(ai.transformState == .picking)

        if function == ConvexFunction.aiRunsAcknowledge {
            try await waitFor { model.storage.markdown == source }
            #expect(model.storage.markdown == source)
        }
        await api.release(function)
        await run.value
        #expect(model.storage.markdown == source)
        #expect(ai.sheet == nil)
        #expect(ai.errorMessage == nil)
        let sent = await api.calls(to: ConvexFunction.aiTransformRun).map { $0.args["requestId"] }
        #expect(sent.count == (function == ConvexFunction.aiRunsLatestRecoverable ? 0 : 1))
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).map { $0.args["requestId"] } == sent)
        await model.close()
    }

    @MainActor
    @Test("Cancel while the rewrite is being saved takes it back")
    func cancelWhileSaving() async throws {
        let (model, ai, api, _) = try await setUp("Keep. Very wordy. End.")
        await api.respond(ConvexFunction.aiTransformRun, json: #"{"kind":"generated","output":"Wordy.","runId":"r1"}"#)
        let source = model.storage.markdown
        ai.beginTransform(on: (source as NSString).range(of: "Very wordy."))
        try await waitFor { ai.sheet == .transform }
        await api.hold(ConvexFunction.aiRunsAcknowledge)
        let run = Task { await ai.runTransform(instruction: "x", presetId: nil) }
        while await api.calls(to: ConvexFunction.aiRunsAcknowledge).isEmpty { await Task.yield() }
        #expect(model.storage.markdown.contains("Keep. Wordy. End."))
        #expect(ai.transformState == .running)
        ai.sheet = nil
        try await waitFor { model.storage.markdown == source }
        #expect(model.storage.markdown == source)
        await api.release(ConvexFunction.aiRunsAcknowledge)
        await run.value
        #expect(ai.sheet == nil)
        #expect(model.storage.markdown == source)
        #expect(ai.errorMessage == nil)
        await model.close()
    }

    @MainActor
    @Test("suggested wordings join the passage they were asked for when the text before it changes",
          arguments: ["So much of the tension in design.", "Much about the tension in design."])
    func suggestionsFollowText(typed: String) async throws {
        let (model, ai, api, _) = try await setUp("Much of the tension in design.")
        await api.respond(ConvexFunction.aiLabAlternatives, json: #"{"alternatives":["pressure"]}"#)
        await api.hold(ConvexFunction.aiConsentGet)
        ai.suggestAlternatives(for: (model.storage.markdown as NSString).range(of: "tension"), scope: .word)
        while await api.calls(to: ConvexFunction.aiConsentGet).isEmpty { await Task.yield() }
        model.storage.markdown = typed
        model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false))
        await api.release(ConvexFunction.aiConsentGet)
        try await waitFor { !model.writing.alternatives.isEmpty }
        #expect(model.writing.alternatives.first?.candidates.map(\.text) == ["tension", "pressure"])
        await model.close()
    }

    @MainActor
    @Test("suggested wordings are not saved when a word was typed against the passage")
    func suggestionsLoseTouchedText() async throws {
        let (model, ai, api, _) = try await setUp("Much of the tension in design.")
        await api.respond(ConvexFunction.aiLabAlternatives, json: #"{"alternatives":["pressure"]}"#)
        await api.hold(ConvexFunction.aiConsentGet)
        ai.suggestAlternatives(for: (model.storage.markdown as NSString).range(of: "tension"), scope: .word)
        while await api.calls(to: ConvexFunction.aiConsentGet).isEmpty { await Task.yield() }
        model.storage.markdown = "Much of the true tension in design."
        model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false))
        await api.release(ConvexFunction.aiConsentGet)
        try await waitFor { ai.errorMessage != nil }
        #expect(ai.errorMessage == "The draft changed while Assist was suggesting. Try again.")
        #expect(model.writing.alternatives.isEmpty)
        #expect(model.storage.markdown == "Much of the true tension in design.")
        await model.close()
    }

    @MainActor
    @Test("the server's refusals open the right sheet or say why")
    func refusals() async throws {
        let (model, ai, api, _) = try await setUp("Some text to change.")
        let range = NSRange(location: 0, length: 4)
        for (code, expected) in [("ai_credential_required", AIController.Sheet.key), ("ai_consent_required", .consent)] {
            await api.fail(ConvexFunction.aiTransformRun, RemoteCallError(code: code, message: code))
            ai.beginTransform(on: range)
            try await waitFor { ai.sheet == .transform }
            await ai.runTransform(instruction: "x", presetId: nil)
            #expect(ai.sheet == expected, "\(code)")
        }
        await api.fail(ConvexFunction.aiTransformRun, RemoteCallError(code: "document_shared", message: "shared"))
        ai.beginTransform(on: range)
        try await waitFor { ai.sheet == .transform }
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(ai.errorMessage == "Assist is off while a document is shared.")
        await api.fail(
            ConvexFunction.aiTransformRun,
            RemoteCallError(code: "request_outcome_unknown", message: "Do not retry it with the same id."))
        ai.beginTransform(on: range)
        try await waitFor { ai.sheet == .transform }
        await ai.runTransform(instruction: "x", presetId: nil)
        #expect(ai.errorMessage == AIClient.Failure.stillRunning.errorDescription, "never the server's own words")
        #expect(model.storage.markdown == "Some text to change.", "nothing applied")
        await model.close()
    }

    @MainActor
    @Test("a previous rewrite waits for dismissal and never replaces a new selection")
    func leftoverRun() async throws {
        let (model, ai, api, _) = try await setUp("Text.")
        await api.respond(ConvexFunction.aiRunsLatestRecoverable, json: #"{"requestId":"old","kind":"transform","status":"succeeded","output":"Earlier."}"#)
        ai.beginTransform(on: NSRange(location: 0, length: 4))
        try await waitFor { ai.sheet == .transform }
        await ai.runTransform(instruction: "x", presetId: nil)
        guard case .recovery(let prior) = ai.sheet else { Issue.record("Missing rewrite"); return }
        #expect(prior.output == "Earlier.")
        #expect(await api.calls(to: ConvexFunction.aiTransformRun).isEmpty)
        ai.sheet = nil
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).isEmpty)
        await ai.checkRecovery(.transform)
        await ai.finishRecovery(prior)
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).map { $0.args["requestId"] } == ["old"])
        #expect(model.storage.markdown == "Text.")
        await model.close()
    }

    @MainActor
    @Test("an interrupted review can finish without a second review request")
    func recoverReview() async throws {
        let (model, ai, api, _) = try await setUp("Text.")
        await api.respond(ConvexFunction.aiRunsLatestRecoverable, json: #"{"requestId":"busy","kind":"review","status":"outcome_unknown"}"#)
        ai.critique()
        try await waitFor { ai.sheet != nil }
        guard case .recovery(let busy) = ai.sheet else { Issue.record("Missing pending review"); return }
        await ai.finishRecovery(busy)
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).isEmpty)
        await api.respond(ConvexFunction.aiRunsLatestRecoverable, json: #"{"requestId":"busy","kind":"review","status":"succeeded","output":"{\"commentsPlaced\":1,\"commentsTotal\":1,\"editsPlaced\":0,\"editsTotal\":0}"}"#)
        await ai.checkRecovery(.review)
        guard case .recovery(let done) = ai.sheet else { Issue.record("Missing review"); return }
        await ai.finishRecovery(done)
        #expect(ai.message?.opensReview == true)
        #expect(await api.calls(to: ConvexFunction.aiReviewRun).isEmpty)
        #expect(await api.calls(to: ConvexFunction.aiRunsAcknowledge).count == 1)
        await model.close()
    }

    @MainActor
    @Test("the Assist panel and saved key work independently of paid actions")
    func manageKey() async throws {
        let (model, ai, api, settings) = try await setUp("Text.")
        ai.toggleAssist()
        #expect(ai.showsAssist && !settings.aiEnabled)
        await api.respond(ConvexFunction.aiCredentialsStatus, json: #"{"configured":true,"last4":"1234"}"#)
        ai.manageKey()
        await ai.loadKey()
        #expect(ai.keyLast4 == "1234")
        await api.respond(ConvexFunction.aiCredentialsSaveKey, json: #"{"saved":false,"superseded":true}"#)
        await ai.saveKey("test-old")
        #expect(ai.sheet == .key && ai.keyNotice != nil && ai.keyLast4 == nil)
        await ai.loadKey(retry: true)
        await api.respond(ConvexFunction.aiCredentialsSaveKey, json: #"{"saved":true,"last4":"5678"}"#)
        await ai.saveKey("  test-5678 ")
        #expect(await api.calls(to: ConvexFunction.aiCredentialsSaveKey).last?.args["apiKey"] == "test-5678")
        #expect(ai.sheet == nil && ai.keyLast4 == "5678")
        await ai.removeKey()
        #expect(ai.keyLast4 == nil)
        #expect(await api.calls(to: ConvexFunction.aiCredentialsRemove).count == 1)
        await model.close()
    }

    @MainActor
    @Test("re-indexing sends one vector per chunk with its offsets")
    func reindex() async throws {
        let (model, _, api, _) = try await setUp(String(repeating: "A paragraph of words. ", count: 60) + "\n\nSecond paragraph.")
        await api.respond(ConvexFunction.aiEmbedRun, json: "[[0.1,0.2],[0.3,0.4],[0.5,0.6]]")
        let client = AIClient(cloud: CloudDocumentContext(api: api, convexId: "doc1", syncForExport: { true }))
        let source = try await client.source(head: { model.state.head }, markdown: { model.storage.markdown })
        let chunks = try await SharedRectoCore.core().chunk(source.markdown)
        await api.respond(ConvexFunction.aiEmbedRun, json: "[" + Array(repeating: "[0.1,0.2]", count: chunks.count).joined(separator: ",") + "]")
        #expect(try await client.reindex(source) == chunks.count)
        let replace = try #require(await api.calls(to: ConvexFunction.embeddingsReplaceChunks).first)
        #expect(replace.args["embeddedNodeId"] == .string(model.state.head))
        guard case .array(let sent)? = replace.args["chunks"] else { Issue.record("no chunks"); return }
        #expect(sent.count == chunks.count)
        await model.close()
    }

    @MainActor
    @Test("the related query is the section at the caret")
    func section() async throws {
        let text = "# One\n\nFirst.\n\n## Sub\n\nNested.\n\n# Two\n\nSecond."
        #expect(try await AIController.section(at: (text as NSString).range(of: "Nested").location, in: text) == "## Sub\n\nNested.")
        #expect(try await AIController.section(at: 8, in: text) == "# One\n\nFirst.\n\n## Sub\n\nNested.")
    }
}

private actor RecordingSyncTransport: RectoTransport {
    struct StoredDocument: Sendable {
        var id: String
        var title: String
        var markdown: String
        var currentNodeId: String
        var pointerRevision: Double
        var updatedAt: Double
    }

    private(set) var documents: [String: StoredDocument] = [:]
    private(set) var createdUuids: [String] = []
    private(set) var committedMarkdowns: [String] = []
    private(set) var documentStreamStarts = 0
    private var nextServerId = 1

    func seed(_ doc: StoredDocument) {
        documents[doc.id] = doc
    }

    func createDocument(title: String, documentUuid: String) async throws -> CreateDocumentResponse {
        createdUuids.append(documentUuid)
        let id = "convex-\(nextServerId)"
        nextServerId += 1
        let rootId = "server-root-\(id)"
        documents[id] = StoredDocument(
            id: id, title: title, markdown: "", currentNodeId: rootId,
            pointerRevision: 1, updatedAt: 100)
        return CreateDocumentResponse(documentId: id, rootNodeId: rootId)
    }

    func commitEdit(_ request: CommitEditRequest) async throws -> CommitEditResponse {
        committedMarkdowns.append(request.markdown)
        var doc = documents[request.documentId] ?? StoredDocument(
            id: request.documentId, title: request.title ?? "Untitled", markdown: "",
            currentNodeId: request.expectedHeadNodeId, pointerRevision: 1, updatedAt: 100)
        doc.currentNodeId = request.nodeId
        doc.markdown = request.markdown
        if let title = request.title { doc.title = title }
        doc.pointerRevision += 1
        doc.updatedAt += 10
        documents[request.documentId] = doc
        return CommitEditResponse(
            committed: true,
            headNodeId: request.nodeId,
            updatedAt: doc.updatedAt,
            pointerRevision: doc.pointerRevision,
            isReplay: false)
    }

    func updateCurrentNodeId(
        documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
        updatedAt: Double, expectedPointerRevision: Double?, title: String?,
        clientMutationId: String?, textSeenAt: Double?
    ) async throws -> UpdateCurrentNodeResponse {
        var doc = documents[documentId] ?? StoredDocument(
            id: documentId, title: title ?? "Untitled", markdown: markdown,
            currentNodeId: currentNodeId, pointerRevision: 1, updatedAt: updatedAt)
        doc.currentNodeId = currentNodeId
        doc.markdown = markdown
        doc.pointerRevision += 1
        doc.updatedAt = max(doc.updatedAt + 1, updatedAt)
        documents[documentId] = doc
        return UpdateCurrentNodeResponse(
            applied: true, currentNodeId: currentNodeId, updatedAt: doc.updatedAt,
            pointerRevision: doc.pointerRevision)
    }

    func updateMarkdown(
        documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
        expectedHeadNodeId: String?, title: String?, textSeenAt: Double?
    ) async throws -> UpdateMarkdownResponse {
        var doc = documents[documentId] ?? StoredDocument(
            id: documentId, title: title ?? "Untitled", markdown: markdown,
            currentNodeId: expectedHeadNodeId ?? "root", pointerRevision: 1,
            updatedAt: expectedUpdatedAt)
        doc.markdown = markdown
        if let title { doc.title = title }
        doc.updatedAt += 10
        documents[documentId] = doc
        return UpdateMarkdownResponse(updatedAt: doc.updatedAt, stale: false, headMoved: false)
    }

    func appendNode(documentId: String, node: CommitEditRequest) async throws {}
    func rename(documentId: String, title: String) async throws {
        documents[documentId]?.title = title
    }
    func remove(documentId: String) async throws {
        documents.removeValue(forKey: documentId)
    }
    func recordWritingStat(date: String, words: Int) async throws {}
    func newestNodePosition(documentId: String) async throws -> Double { 0 }

    func getDocument(documentId: String) async throws -> RemoteDocument? {
        guard let doc = documents[documentId] else { return nil }
        return RemoteDocument(
            id: doc.id, title: doc.title, titleMode: .derived, markdown: doc.markdown,
            wordCount: Double(doc.markdown.split(whereSeparator: \.isWhitespace).count),
            currentNodeId: doc.currentNodeId, markdownHeadNodeId: doc.currentNodeId,
            pointerRevision: doc.pointerRevision, createdAt: 1, updatedAt: doc.updatedAt)
    }

    func documentsStream() -> AsyncThrowingStream<[RemoteDocumentSummary], any Error> {
        documentStreamStarts += 1
        let summaries = documents.values.map {
            RemoteDocumentSummary(
                id: $0.id, title: $0.title,
                wordCount: Double($0.markdown.split(whereSeparator: \.isWhitespace).count),
                updatedAt: $0.updatedAt)
        }
        return AsyncThrowingStream { continuation in
            continuation.yield(summaries)
            continuation.finish()
        }
    }

    func nodePages(documentId: String, range: NodeRange) -> AsyncThrowingStream<NodePage, any Error> {
        AsyncThrowingStream { $0.finish() }
    }

    func loginFromCache() async -> Bool { true }
}

@Suite("offline relaunch and sign-out cleanup", .serialized)
struct OfflineRelaunchAndSignOutCleanupTests {
    private func seedCachedStore(at databaseURL: URL, owner: String) async throws -> DocumentRecord {
        let store = try RectoStore(url: databaseURL)
        try await store.setMirrorOwner(owner)
        let document = DocumentRecord(
            localId: "cached-doc", convexId: "convex-existing", title: "Saved draft",
            markdown: "Written before quit", wordCount: 3,
            localHeadNodeId: "root-existing", remoteHeadNodeId: "root-existing",
            remoteUpdatedAt: 100, serverBodySeenAt: 100, remotePointerRevision: 1,
            syncState: .synced, updatedAt: 100, createdAt: 1)
        let root = DocNodeRecord(
            documentLocalId: document.localId, nodeId: "root-existing", parentNodeId: nil,
            patch: TextPatch(from: 0, to: 0, insert: "Written before quit").encoded,
            snapshot: "Written before quit", origin: "mac", createdAt: 1,
            materialized: "Written before quit", synced: true)
        try await store.hydrate(document: document, nodes: [root])
        try await store.closeForTesting()
        return document
    }

    @MainActor
    private func waitForCondition(
        attempts: Int = 200,
        _ condition: () async throws -> Bool
    ) async throws {
        for _ in 0..<attempts {
            if try await condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        Issue.record("Timed out waiting for condition")
    }

    @MainActor
    @Test("offline relaunch opens cached library, queues edits locally, and drains to Convex on reconnect")
    func offlineRelaunchEditsAndReconnectDrain() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "recto-n4-relaunch-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let databaseURL = dir.appending(path: "recto.sqlite")
        let unsentDir = dir.appending(path: "UnsentReviews", directoryHint: .isDirectory)

        let seeded = try await seedCachedStore(at: databaseURL, owner: "user-A")
        let transport = RecordingSyncTransport()
        await transport.seed(.init(
            id: "convex-existing", title: "Saved draft", markdown: "Written before quit",
            currentNodeId: "root-existing", pointerRevision: 1, updatedAt: 100))

        let store = try RectoStore(url: databaseURL)
        let components = try await makeComponents(
            store: store, transport: transport, unsentReviewsDirectory: unsentDir)
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)

        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.offlineCached(userId: "user-A"), in: model)
        try await waitForCondition { model.loadedLibraryOwner == "user-A" }

        #expect(model.authStatus == .offlineCached(userId: "user-A"))
        #expect(model.isOfflineSession)
        #expect(RectoCloudRootView.route(startup: model.startupState, auth: model.authStatus) == .signedIn)
        #expect(model.documents.map(\.localId) == [seeded.localId])
        #expect(await transport.documentStreamStarts == 0)

        let editor = try await CloudDocumentModel.open(localId: seeded.localId, registry: components.registry)
        #expect(editor.isEditable)
        #expect(editor.storage.markdown == "Written before quit")
        editor.storage.markdown = "Written before quit\n\nAdded offline"
        editor.accept(editor.storage.markdown)
        await editor.save()
        await editor.close()

        await model.createDocument()
        #expect(model.documents.count == 2)
        #expect(try await store.pendingJobCount() >= 2)
        #expect(await transport.committedMarkdowns.isEmpty)
        #expect(await transport.createdUuids.isEmpty)

        components.auth.convexAuthProvider.cachedLoginResult = { .succeeded }
        await model.networkChanged(satisfied: true)
        await waitForAuthStatus(.signedIn(userId: "user-A"), in: model)

        #expect(model.authStatus == .signedIn(userId: "user-A"))
        #expect(!model.isOfflineSession)
        try await waitForCondition { try await store.pendingJobCount() == 0 }

        let syncedExisting = try #require(await transport.documents["convex-existing"])
        #expect(syncedExisting.markdown == "Written before quit\n\nAdded offline")
        #expect(await transport.createdUuids.count == 1)
        await components.sync.stop()
        try await store.closeForTesting()
    }

    @MainActor
    @Test("offline relaunch transitions to signed-out and clears cached data when Clerk rejects with 401 on reconnect")
    func offlineRelaunchHardRejectionOnReconnectClearsCache() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "recto-n4-revoke-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let databaseURL = dir.appending(path: "recto.sqlite")
        let unsentDir = dir.appending(path: "UnsentReviews", directoryHint: .isDirectory)

        _ = try await seedCachedStore(at: databaseURL, owner: "user-A")
        let leftoverBackup = unsentDir.appending(path: "stale-owner/stale-doc")
        try FileManager.default.createDirectory(
            at: leftoverBackup.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{\"original\":\"a\",\"text\":\"secret\"}".utf8).write(to: leftoverBackup)

        let store = try RectoStore(url: databaseURL)
        let components = try await makeComponents(
            store: store, transport: TestTransport(), unsentReviewsDirectory: unsentDir)
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)

        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.offlineCached(userId: "user-A"), in: model)
        try await waitForCondition { model.loadedLibraryOwner == "user-A" }
        #expect(model.documents.count == 1)

        components.auth.convexAuthProvider.cachedLoginResult = { .hardAuthFailure }
        await model.networkChanged(satisfied: true)
        await waitForAuthStatus(.signedOut, in: model)

        #expect(model.authStatus == .signedOut)
        #expect(model.documents.isEmpty)
        #expect(try await store.documents().isEmpty)
        #expect(try await store.mirrorOwner() == nil)
        #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
        try await store.closeForTesting()
    }

    @MainActor
    @Test("relaunch with hard 401 immediately stays signed out without opening cached library")
    func relaunchHardAuthFailureStaysSignedOut() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "recto-n4-hard401-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let databaseURL = dir.appending(path: "recto.sqlite")
        let unsentDir = dir.appending(path: "UnsentReviews", directoryHint: .isDirectory)

        _ = try await seedCachedStore(at: databaseURL, owner: "user-A")
        let leftoverBackup = unsentDir.appending(path: "stale-owner/stale-doc")
        try FileManager.default.createDirectory(
            at: leftoverBackup.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{\"original\":\"a\",\"text\":\"secret\"}".utf8).write(to: leftoverBackup)

        let store = try RectoStore(url: databaseURL)
        let components = try await makeComponents(
            store: store, transport: TestTransport(), unsentReviewsDirectory: unsentDir)
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)

        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLoginResult = { .hardAuthFailure }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.signedOut, in: model)

        #expect(model.authStatus == .signedOut)
        #expect(RectoCloudRootView.route(startup: model.startupState, auth: model.authStatus) == .signedOut)
        #expect(model.documents.isEmpty)
        #expect(try await store.documents().isEmpty)
        #expect(try await store.mirrorOwner() == nil)
        #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
        try await store.closeForTesting()
    }

    @MainActor
    @Test("Mac sign-out clears UnsentReviews and blocks pending debounced backups from recreating files")
    func macSignOutClearsUnsentReviews() async throws {
        let unsentDir = FileManager.default.temporaryDirectory
            .appending(path: "recto-signout-unsent-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: unsentDir) }

        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListSharedWithMe, json: "[]")
        await api.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"suggester"}"#)
        await api.respond(ConvexFunction.reviewGetReviewerDocument, json:
            #"{"title":"Shared","markdown":"Owner text","baseNodeId":"n1","suggestions":null}"#)
        await api.respond(ConvexFunction.reviewListComments, json: "[]")

        let components = try await makeComponents(
            transport: TestTransport(), api: api, unsentReviewsDirectory: unsentDir)
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)

        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLoginResult = { .succeeded }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.signedIn(userId: "user-A"), in: model)

        model.guests?.select("shared-doc-1")
        try await waitForCondition { model.guests?.selected?.storage != nil }
        let review = try #require(model.guests?.selected)
        review.storage?.markdown = "First private guest draft"
        review.changed()
        try await waitForCondition { FileManager.default.fileExists(atPath: unsentDir.path) }

        review.storage?.markdown = "Second pending debounced draft"
        review.changed()

        await model.signOut()
        await waitForAuthStatus(.signedOut, in: model)

        #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
        try await Task.sleep(for: .milliseconds(500))
        #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
    }

    @MainActor
    @Test("hard auth rejection on reconnect preserves unsynced offline edits for the same owner while clearing UnsentReviews")
    func offlineRelaunchHardRejectionWithUnsyncedEditsRetainsAndRecovers() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "recto-n4-retain-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let databaseURL = dir.appending(path: "recto.sqlite")
        let unsentDir = dir.appending(path: "UnsentReviews", directoryHint: .isDirectory)

        let seeded = try await seedCachedStore(at: databaseURL, owner: "user-A")
        let leftoverBackup = unsentDir.appending(path: "stale-owner/stale-doc")
        try FileManager.default.createDirectory(
            at: leftoverBackup.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{\"original\":\"a\",\"text\":\"secret\"}".utf8).write(to: leftoverBackup)

        let transport = RecordingSyncTransport()
        await transport.seed(.init(
            id: "convex-existing", title: "Saved draft", markdown: "Written before quit",
            currentNodeId: "root-existing", pointerRevision: 1, updatedAt: 100))

        let store = try RectoStore(url: databaseURL)
        let components = try await makeComponents(
            store: store, transport: transport, unsentReviewsDirectory: unsentDir)
        let model = RectoApplicationModel(components: components)
        await model.start()
        await waitForAuthStatus(.signedOut, in: model)

        components.auth.convexAuthProvider.activeSessionID = { "session-A" }
        components.auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.offlineCached(userId: "user-A"), in: model)
        try await waitForCondition { model.loadedLibraryOwner == "user-A" }

        let editor = try await CloudDocumentModel.open(localId: seeded.localId, registry: components.registry)
        editor.storage.markdown = "Written before quit\n\nUnsent offline work"
        editor.accept(editor.storage.markdown)
        await editor.save()

        components.auth.convexAuthProvider.cachedLoginResult = { .hardAuthFailure }
        await model.networkChanged(satisfied: true)
        await waitForAuthStatus(.signedOut, in: model)

        #expect(model.authStatus == .signedOut)
        #expect(model.documents.isEmpty)
        #expect(!editor.isEditable)
        #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
        #expect(try await store.mirrorOwner() == "user-A")
        #expect(try await store.pendingJobCount() > 0)
        #expect(try await store.document(localId: seeded.localId)?.displayMarkdown == "Written before quit\n\nUnsent offline work")
        await editor.close()

        components.auth.convexAuthProvider.activeSessionID = { "session-A2" }
        components.auth.convexAuthProvider.cachedLoginResult = { .succeeded }
        await components.auth.restoreSessionForTesting(userId: "user-A")
        await waitForAuthStatus(.signedIn(userId: "user-A"), in: model)
        try await waitForCondition { try await store.pendingJobCount() == 0 }

        let synced = try #require(await transport.documents["convex-existing"])
        #expect(synced.markdown == "Written before quit\n\nUnsent offline work")
        await components.sync.stop()
        try await store.closeForTesting()
    }

    @MainActor
    @Test("offline sign-out in offlineCached succeeds without error banner and stays signed out across offline and online relaunch")
    func offlineSignOutSucceedsAndRelaunchesSignedOut() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "recto-n4-offlinesignout-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let databaseURL = dir.appending(path: "recto.sqlite")
        let unsentDir = dir.appending(path: "UnsentReviews", directoryHint: .isDirectory)

        _ = try await seedCachedStore(at: databaseURL, owner: "user-A")
        let leftoverBackup = unsentDir.appending(path: "stale-owner/stale-doc")
        try FileManager.default.createDirectory(
            at: leftoverBackup.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{\"original\":\"a\",\"text\":\"secret\"}".utf8).write(to: leftoverBackup)

        @MainActor
        final class KeychainBox {
            var userId: String? = "user-A"
            var sessionId: String? = "session-A"
        }
        let keychain = KeychainBox()

        do {
            let store = try RectoStore(url: databaseURL)
            let components = try await makeComponents(
                store: store, transport: TestTransport(), unsentReviewsDirectory: unsentDir)
            let model = RectoApplicationModel(components: components)
            await model.start()
            await waitForAuthStatus(.signedOut, in: model)

            components.auth.convexAuthProvider.activeSessionID = { keychain.sessionId }
            components.auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
            components.auth.convexAuthProvider.clerkSignOut = { throw URLError(.notConnectedToInternet) }
            components.auth.convexAuthProvider.clearClerkKeychain = {
                keychain.userId = nil
                keychain.sessionId = nil
            }
            await components.auth.restoreSessionForTesting(userId: keychain.userId)
            await waitForAuthStatus(.offlineCached(userId: "user-A"), in: model)

            await model.signOut()
            await waitForAuthStatus(.signedOut, in: model)

            #expect(model.errorMessage == nil)
            #expect(model.authStatus == .signedOut)
            #expect(keychain.userId == nil)
            #expect(keychain.sessionId == nil)
            #expect(try await store.documents().isEmpty)
            #expect(try await store.mirrorOwner() == nil)
            #expect(!FileManager.default.fileExists(atPath: unsentDir.path))
            try await store.closeForTesting()
        }

        for loginOutcome in [CachedLoginResult.transientFailure, .succeeded] {
            let relaunchedStore = try RectoStore(url: databaseURL)
            let components = try await makeComponents(
                store: relaunchedStore, transport: TestTransport(), unsentReviewsDirectory: unsentDir)
            let model = RectoApplicationModel(components: components)
            await model.start()
            await waitForAuthStatus(.signedOut, in: model)
            components.auth.convexAuthProvider.activeSessionID = { keychain.sessionId }
            components.auth.convexAuthProvider.cachedLoginResult = { loginOutcome }
            await components.auth.restoreSessionForTesting(userId: keychain.userId)
            await waitForAuthStatus(.signedOut, in: model)

            #expect(model.authStatus == .signedOut)
            #expect(RectoCloudRootView.route(startup: model.startupState, auth: model.authStatus) == .signedOut)
            try await relaunchedStore.closeForTesting()
        }
    }

    @MainActor
    @Observable
    fileprivate final class OfflineDocumentHarness {
        var isOffline = true
    }

    @MainActor
    fileprivate struct OfflineDocumentHost: View {
        let localId: String
        let registry: DocumentSessionRegistry
        let api: any RectoAPI
        let harness: OfflineDocumentHarness
        let settings: StudioSettings

        var body: some View {
            CloudDocumentView(
                localId: localId,
                registry: registry,
                api: harness.isOffline ? nil : api,
                isOffline: harness.isOffline,
                settings: settings
            )
            .frame(width: 800, height: 500)
        }
    }

    @MainActor
    @Test("CloudDocumentView opens no Convex comment subscription while offline and loads comments cleanly after reconnect")
    func cloudDocumentViewDefersCommentsUntilOnlineAndRecoversCleanly() async throws {
        _ = NSApplication.shared
        let suite = "com.bhekani.recto.tests.offline-doc.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })

        let api = ScriptedAPI()
        let commentsJSON = #"""
        [{"_id":"c1","authorUserId":"user-A","authorName":"BK","anchor":{"quote":"Saved","prefix":"","suffix":"","offsetHint":0},"body":"Looks good","threadParentId":null,"resolved":false,"createdAt":10}]
        """#
        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)

        let components = try await makeComponents(transport: TestTransport(), api: api)
        let document = DocumentRecord(
            localId: "doc-comments", convexId: "convex-comments", title: "Comments",
            markdown: "Saved text", wordCount: 2,
            localHeadNodeId: "root", remoteHeadNodeId: "root", syncState: .synced,
            updatedAt: 1, createdAt: 1)
        let root = DocNodeRecord(
            documentLocalId: document.localId, nodeId: "root", parentNodeId: nil,
            patch: TextPatch(from: 0, to: 0, insert: "Saved text").encoded,
            snapshot: "Saved text", origin: "mac", createdAt: 1,
            materialized: "Saved text", synced: true)
        try await components.store.hydrate(document: document, nodes: [root])

        let harness = OfflineDocumentHarness()
        let host = NSHostingView(rootView: OfflineDocumentHost(
            localId: document.localId,
            registry: components.registry,
            api: api,
            harness: harness,
            settings: settings
        ))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 800, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        host.layoutSubtreeIfNeeded()

        try await waitForCondition { await components.registry.openDocumentIds.contains(document.localId) }
        try await Task.sleep(for: .milliseconds(50))
        #expect(await api.calls(to: ConvexFunction.reviewListComments).isEmpty)

        harness.isOffline = false
        host.layoutSubtreeIfNeeded()
        try await waitForCondition { await api.calls(to: ConvexFunction.reviewListComments).count == 1 }

        let model = CommentsModel()
        model.follow(nil)
        #expect(!model.loadFailed)
        #expect(model.hasLoaded)
        model.follow(CloudDocumentContext(api: api, convexId: "convex-comments"))
        try await waitForCondition { model.comments.count == 1 }
        #expect(!model.loadFailed)
        #expect(model.hasLoaded)
        model.stop()
    }
}
