import AppKit
import Foundation
import Network
import Observation
import RectoAuth
import RectoCore
import RectoStore
import RectoSync

@MainActor
@Observable
final class RectoApplicationModel {
    struct Components {
        let store: RectoStore
        let auth: RectoAuth
        let sync: SyncEngine
        let registry: DocumentSessionRegistry
        let library: DocumentLibrary
        /// Function calls for features beyond sync (versions, sharing, AI).
        var api: (any RectoAPI)? = nil
        var beforeAuthConsumption: (@MainActor @Sendable () async -> Void)? = nil
        var unsentReviewsDirectory: URL = GuestReview.defaultBackupDirectory
    }
    enum ForegroundSyncAction: Equatable {
        case stayStopped
        case resume
        case recoverThenResume
    }
    enum StartupState: Equatable {
        case idle
        case loading
        case ready
        case failed(String)
    }

    private(set) var startupState: StartupState = .idle
    private(set) var authStatus: AuthStatus = .loading
    private(set) var documents: [DocumentRecord] = []
    private(set) var loadedLibraryOwner: String?
    private(set) var guests: GuestLibrary?
    var selectedDocumentId: String? {
        didSet { if selectedDocumentId != nil { guests?.deselect() } }
    }

    var librarySelection: LibrarySelection? {
        get {
            if let review = guests?.selected { return .guest(review.documentId) }
            return selectedDocumentId.map(LibrarySelection.owned)
        }
        set {
            switch newValue {
            case .owned(let id): selectedDocumentId = id
            case .guest(let id):
                guard let guests else { return }
                selectedDocumentId = nil
                guests.select(id)
            case nil:
                guests?.deselect()
                selectedDocumentId = nil
            }
        }
    }
    var errorMessage: String?

    /// A keyboard move for the library window, from the palette, a menu or a
    /// new document. The serial makes asking twice a change the window sees.
    struct KeyboardRequest: Equatable {
        enum Kind: Equatable {
            case focusDocuments
            case focusEditor
            case toggleSidebar
            case focusSearch
        }

        let kind: Kind
        let serial: Int
    }

    private(set) var keyboardRequest: KeyboardRequest?

    func request(_ kind: KeyboardRequest.Kind) {
        keyboardRequest = KeyboardRequest(kind: kind, serial: (keyboardRequest?.serial ?? 0) + 1)
    }

    private(set) var store: RectoStore?
    private(set) var sync: SyncEngine?
    private(set) var registry: DocumentSessionRegistry?
    private(set) var library: DocumentLibrary?
    private(set) var auth: RectoAuth?
    private(set) var api: (any RectoAPI)?
    /// HTTPS origin of the web app. `nil` disables Open in web.
    var webURL: URL?
    var openURL: (URL) -> Bool = { NSWorkspace.shared.open($0) }
    private var emailChallenge: EmailCodeChallenge?
    private var authTask: Task<Void, Never>?
    /// Retries the Convex login when the network comes back, so a Mac that
    /// launched offline unlocks without anyone pressing Retry.
    private var networkMonitor: NWPathMonitor?
    private var networkReturn = NetworkReturn()
    private var syncTask: Task<Void, Never>?
    private let injectedComponents: Components?
    /// A document link waiting for its document: the link can arrive before
    /// this Mac has it (a note just made on the web, or a launch whose first
    /// sync is still under way), so it waits a while rather than failing.
    private var pendingOpen: (target: DocumentLink.Target, since: Date)?
    /// How long a link waits for its document to sync before giving up.
    var pendingOpenPatience: TimeInterval = 20
    @ObservationIgnored private var pendingOpenDeadline: Task<Void, Never>?
    /// The caret a document link carried, for the pane that opens it.
    var pendingCaret: PendingCaret?

    struct PendingCaret: Equatable {
        let localId: String
        let caret: DocumentLink.Caret
    }

    enum LibraryAction {
        case rename(DocumentRecord), remove(DocumentRecord), deleteAccount
    }

    struct LibraryPrompt: Identifiable {
        let id = UUID()
        let action: LibraryAction
        let owner: String
    }

    var libraryPrompt: LibraryPrompt?
    private(set) var isManagingLibrary = false
    private(set) var isOnline = false
    private var deployment: URL?
    private var unsentReviewsDirectory: URL = GuestReview.defaultBackupDirectory
    /// The sign-out confirmation is on screen, asked for by the library's
    /// account menu or the palette.
    var isConfirmingSignOut = false
    private(set) var isRetryingConnection = false
    private(set) var connectionRetryFailed = false

    var isOfflineSession: Bool {
        if case .offlineCached = authStatus { return true }
        return false
    }

    init(components: Components? = nil) {
        injectedComponents = components
    }

    /// Back to the opening screen, whose task runs `start` again.
    func retryStartup() {
        guard case .failed = startupState else { return }
        startupState = .idle
    }

    func start(configuration: AppConfiguration? = nil) async {
        guard startupState == .idle else { return }
        startupState = .loading
        do {
            if let injectedComponents {
                install(injectedComponents)
                applyWebURL(configuration)
                startupState = .ready
                await injectedComponents.auth.start()
                await applyPendingOpen()
                return
            }
            let configuration = try configuration ?? AppConfiguration()
            applyWebURL(configuration)
            if !RectoAuth.isClerkConfigured {
                RectoAuth.configureClerk(publishableKey: configuration.clerkPublishableKey)
            }
            deployment = URL(string: configuration.convexURL)
            let store = try RectoStore(url: RectoStore.defaultURL())
            let auth = RectoAuth(store: store)
            let transport = await ConvexTransport(
                deploymentURL: configuration.convexURL,
                authProvider: auth.convexAuthProvider
            )
            let origin = try await SyncEngine.resolveOrigin(store: store)
            let sync = SyncEngine(store: store, transport: transport, origin: origin)
            let registry = DocumentSessionRegistry(
                store: store,
                sync: sync,
                origin: origin
            )
            let library = DocumentLibrary(store: store, sync: sync, origin: origin)
            auth.attach(sync: sync)
            auth.attach(sessions: registry)

            install(Components(
                store: store, auth: auth, sync: sync, registry: registry, library: library,
                api: transport))
            startupState = .ready
            await auth.start()
            await applyPendingOpen()
        } catch {
            startupState = .failed(writerMessage(
                error, otherwise: "Recto couldn’t open your library. Your documents are still on this Mac."))
        }
    }

    func sendEmailCode(to emailAddress: String) async {
        guard let auth else { return }
        do {
            emailChallenge = try await auth.signInWithEmailCode(emailAddress: emailAddress)
            errorMessage = nil
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t send the code. Check your internet connection, then try again.")
        }
    }

    var isWaitingForEmailCode: Bool { emailChallenge != nil }

    func verifyEmailCode(_ code: String) async {
        guard var challenge = emailChallenge else { return }
        do {
            try await challenge.verify(code: code)
            emailChallenge = nil
            errorMessage = nil
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t check the code. Check your internet connection, then try again.")
        }
    }

    func useAnotherEmail() {
        emailChallenge = nil
        errorMessage = nil
    }

    func refreshDocuments() async {
        guard authStatus.hasLibraryAccess, let owner = authStatus.userId, let library else {
            loadedLibraryOwner = nil
            documents = []
            selectedDocumentId = nil
            await applyPendingOpen()
            return
        }
        do {
            let records = try await library.documents()
            guard authStatus.hasLibraryAccess, authStatus.userId == owner else { return }
            documents = records
            loadedLibraryOwner = owner
            if guests?.selected == nil,
               selectedDocumentId == nil || !documents.contains(where: { $0.localId == selectedDocumentId }) {
                selectedDocumentId = documents.first?.localId
                errorMessage = nil
            }
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t read your library. Your documents are still on this Mac.")
        }
        await applyPendingOpen()
    }

    var selectedConvexId: String? {
        if let guest = guests?.selected, guest.role != nil { return guest.documentId }
        guard let selectedDocumentId else { return nil }
        return documents.first(where: { $0.localId == selectedDocumentId })?.convexId
    }

    var canOpenSelectedDocumentInWeb: Bool {
        WebHandoff.isEnabled(convexId: selectedConvexId, webOrigin: webURL)
    }

    func openSelectedDocumentInWeb() {
        guard let origin = webURL, let convexId = selectedConvexId,
              let url = DocumentLink.webURL(origin: origin, convexId: convexId)
        else { return }
        _ = openURL(url)
    }

    @discardableResult
    func openDocument(from url: URL) async -> Bool {
        guard let target = DocumentLink.target(url) ?? sharedWebTarget(url) else { return false }
        pendingOpenDeadline?.cancel()
        pendingOpenDeadline = nil
        guestLookup?.cancel()
        guestLookup = nil
        pendingOpen = (target, Date())
        await applyPendingOpen()
        return true
    }

    func present(_ action: LibraryAction) {
        guard authStatus.hasLibraryAccess, let owner = authStatus.userId, !isManagingLibrary else { return }
        libraryPrompt = LibraryPrompt(action: action, owner: owner)
    }

    func submit(_ prompt: LibraryPrompt, text: String) async -> String? {
        guard libraryPrompt?.id == prompt.id, !isManagingLibrary,
              let auth, auth.status.hasLibraryAccess, auth.status.userId == prompt.owner, !auth.isTransitioning,
              let library else { return "Check your account and try again." }
        isManagingLibrary = true
        defer { isManagingLibrary = false }
        do {
            switch prompt.action {
            case .rename(let document):
                try await library.renameDocument(localId: document.localId, title: text, owner: prompt.owner)
            case .remove, .deleteAccount:
                guard isOnline, let deployment, auth.status == .signedIn(userId: prompt.owner) else {
                    return "Connect to the internet to delete."
                }
                let target: RectoAuth.Deletion
                if case .remove(let document) = prompt.action {
                    let liveConvexId = documents.first { $0.localId == document.localId }?.convexId ?? document.convexId
                    guard let id = liveConvexId else { return "Wait for this document to sync." }
                    target = .document(localId: document.localId, convexId: id)
                } else {
                    target = .account(confirmation: text)
                }
                try await auth.delete(target, owner: prompt.owner, deployment: deployment)
                if case .deleteAccount = prompt.action {
                    StudioSettings.shared.forgetAccount(prompt.owner)
                    do { try GuestReview.forgetAccount(prompt.owner, in: unsentReviewsDirectory) }
                    catch { errorMessage = "Your account was deleted, but Recto couldn’t remove unsent suggestions from this Mac." }
                }
            }
            if libraryPrompt?.id == prompt.id { libraryPrompt = nil }
            await refreshDocuments()
            return nil
        } catch RectoAuth.DeletionError.pendingChanges {
            return "Wait for your changes to sync and resolve any conflicts before deleting."
        } catch RectoAuth.DeletionError.unavailable {
            return "Check your account and try again."
        } catch {
            switch prompt.action {
            case .rename: return "Recto could not rename this document. Try again."
            case .remove: return "Recto could not confirm deletion. Check your library before trying again."
            case .deleteAccount:
                return "Recto could not confirm deletion. If it started, it cannot stop and will continue in the background. Try again to finish."
            }
        }
    }

    private func sharedWebTarget(_ url: URL) -> DocumentLink.Target? {
        guard let webURL, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              items.count == 1, items[0].name == DocumentLink.queryParameter,
              let id = items[0].value, id.wholeMatch(of: /[A-Za-z0-9_-]{16,128}/) != nil,
              DocumentLink.webURL(origin: webURL, convexId: id) == url else { return nil }
        return .init(convexId: id, caret: nil)
    }

    func createDocument() async {
        guard !isManagingLibrary, let library else { return }
        do {
            let document = try await library.createDocument(title: "Untitled")
            await refreshDocuments()
            selectedDocumentId = document.localId
            errorMessage = nil
            // A new document is for writing in.
            request(.focusEditor)
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t create a document. Try again.")
        }
    }

    func signOut() async {
        guard !isManagingLibrary, let auth else { return }
        do {
            try await auth.signOut()
            emailChallenge = nil
            errorMessage = nil
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t sign you out. Try again.")
        }
    }

    func cancelBlockedSignIn() async {
        do {
            try await auth?.cancelBlockedSignIn()
            emailChallenge = nil
            errorMessage = nil
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "Recto couldn’t go back to sign-in. Try again.")
        }
    }

    func discardRetainedWork() async {
        guard let auth else { return }
        guard await auth.discardRetainedWorkAndClaim() else {
            // Still blocked means nothing was deleted. Any other status means the
            // delete went through and only the sign-in after it failed.
            if case .blockedByRetainedWork = auth.status {
                errorMessage = "The changes were not deleted. Try again."
            }
            return
        }
        errorMessage = nil
    }

    func retryConnection() async {
        guard let auth, !isRetryingConnection else { return }
        isRetryingConnection = true
        connectionRetryFailed = false
        defer { isRetryingConnection = false }
        connectionRetryFailed = await !auth.recoverConvexLoginIfNeeded()
        await refreshDocuments()
    }

    /// Watch the network and recover the session each time it comes back.
    private func followNetwork() {
        networkMonitor?.cancel()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            Task { @MainActor [weak self] in await self?.networkChanged(satisfied: satisfied) }
        }
        monitor.start(queue: DispatchQueue(label: "com.bhekani.recto.network"))
        networkMonitor = monitor
    }

    func networkChanged(satisfied: Bool) async {
        isOnline = satisfied
        let returned = networkReturn.update(satisfied: satisfied)
        guard let auth, !auth.isTransitioning else { return }
        switch auth.status {
        case .signedIn:
            guard returned else { return }
            _ = await auth.recoverConvexLoginIfNeeded()
            await enterForeground()
        case .offlineCached, .convexLoginRequired:
            guard satisfied else { return }
            if await auth.recoverConvexLoginIfNeeded() {
                await enterForeground()
            }
        case .loading, .signedOut, .blockedByRetainedWork:
            return
        }
    }

    func leaveActive() async {
        WritingStatsModel.shared.flush()
        await registry?.flushAll()
    }

    /// The server's daily totals while signed in, so days written on other
    /// devices count toward the streak here too.
    private func followWritingStats(_ status: AuthStatus) {
        guard case .signedIn = status, let api else {
            WritingStatsModel.shared.stopFollowingRemote()
            return
        }
        Task { [api] in
            let days: AsyncThrowingStream<[RemoteWritingStat], any Error> =
                await api.subscribe(ConvexFunction.writingStatsList, args: [:])
            WritingStatsModel.shared.followRemote(days)
        }
    }

    func enterForeground() async {
        guard let auth, let sync else { return }
        guard !auth.isTransitioning else {
            await sync.stop()
            return
        }
        switch Self.foregroundSyncAction(for: auth.status) {
        case .stayStopped:
            await sync.stop()
            return
        case .resume:
            break
        case .recoverThenResume:
            guard await auth.recoverConvexLoginIfNeeded() else {
                await sync.stop()
                return
            }
        }
        guard !auth.isTransitioning, case .signedIn = auth.status else {
            await sync.stop()
            return
        }
        await sync.resume()
        guard !auth.isTransitioning, case .signedIn = auth.status else {
            await sync.stop()
            return
        }
        await refreshDocuments()
    }

    static func foregroundSyncAction(for status: AuthStatus) -> ForegroundSyncAction {
        switch status {
        case .signedIn: .resume
        case .offlineCached, .convexLoginRequired: .recoverThenResume
        case .loading, .signedOut, .blockedByRetainedWork: .stayStopped
        }
    }

    func receiveAuthStatus(_ status: AuthStatus) async {
        if status.userId != authStatus.userId {
            loadedLibraryOwner = nil
            documents = []
            selectedDocumentId = nil
            keyboardRequest = nil
            pendingCaret = nil
        }
        if status != authStatus { libraryPrompt = nil }
        if case .signedIn(let userId) = status, let api {
            if guests?.userId != userId {
                endGuestSession()
                guests = GuestLibrary(userId: userId, api: api, backupDirectory: unsentReviewsDirectory)
            }
        } else {
            endGuestSession()
        }
        authStatus = status
        if let api {
            if case .signedIn(let userId) = status {
                StudioSettings.shared.follow(owner: userId, api: api)
            } else {
                StudioSettings.shared.stopFollowing()
            }
        }
        followWritingStats(status)
        if case .signedOut = status { emailChallenge = nil }
        await refreshDocuments()
    }

    private func applyWebURL(_ configuration: AppConfiguration?) {
        webURL = configuration?.webURL.flatMap(URL.init(string:))
    }

    private func localId(forConvexId convexId: String) async -> String? {
        if let id = documents.first(where: { $0.convexId == convexId })?.localId {
            return id
        }
        // The published list can lag a just-landed sync by one event loop, so
        // ask the mirror itself before declaring the document unknown.
        if let record = try? await store?.document(convexId: convexId) {
            return record.localId
        }
        return nil
    }

    @ObservationIgnored private var guestLookup: Task<Void, Never>?

    private func endGuestSession(clearingBackups: Bool = false) {
        guard let guests else { return }
        guestLookup?.cancel()
        guestLookup = nil
        pendingOpenDeadline?.cancel()
        pendingOpenDeadline = nil
        pendingOpen = nil
        guests.stop(discardingBackups: clearingBackups)
        self.guests = nil
    }

    private func applyPendingOpen() async {
        guard let pending = pendingOpen else { return }
        let localId = await localId(forConvexId: pending.target.convexId)
        guard pendingOpen?.since == pending.since else { return }
        if let localId {
            guestLookup?.cancel()
            guestLookup = nil
            selectedDocumentId = localId
            pendingCaret = pending.target.caret.map { PendingCaret(localId: localId, caret: $0) }
            pendingOpen = nil
            pendingOpenDeadline?.cancel()
            pendingOpenDeadline = nil
            errorMessage = nil
            // Handed over to keep writing: the text takes the keyboard.
            request(.focusEditor)
            return
        }
        guard store != nil, startupState == .ready else { return }
        if let guests, let api, guestLookup == nil {
            guestLookup = Task { [weak self, weak guests] in
                let access: GuestAccess?
                do {
                    access = try await api.query(
                        ConvexFunction.reviewDocumentShareState, args: ["documentId": .string(pending.target.convexId)])
                } catch {
                    guard !Task.isCancelled, let self, pendingOpen?.since == pending.since else { return }
                    errorMessage = "Recto couldn’t check that link. Check your connection and try again."
                    return
                }
                guard !Task.isCancelled, let self, let guests, self.guests === guests,
                      pendingOpen?.since == pending.since, access?.permission != nil else { return }
                pendingOpenDeadline?.cancel()
                pendingOpenDeadline = nil
                pendingOpen = nil
                guestLookup = nil
                selectedDocumentId = nil
                pendingCaret = nil
                guests.select(pending.target.convexId, caret: pending.target.caret)
                errorMessage = nil
            }
        }
        let waited = Date().timeIntervalSince(pending.since)
        if waited < pendingOpenPatience {
            // Syncs that land meanwhile retry through refreshDocuments; this
            // is the last look, when the wait is over.
            guard pendingOpenDeadline == nil else { return }
            let remaining = pendingOpenPatience - waited
            pendingOpenDeadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
                self?.pendingOpenDeadline = nil
                await self?.applyPendingOpen()
            }
            return
        }
        pendingOpen = nil
        guestLookup?.cancel()
        guestLookup = nil
        errorMessage = guests == nil
            ? "This document isn't on this Mac yet. Sign in and wait for it to sync, then open the link again."
            : "Recto couldn’t open that document. Check the link and the account you signed in with."
    }

    private func install(_ components: Components) {
        let statsStore = components.store
        WritingStatsModel.shared.install(
            read: { try await statsStore.writingStats() },
            record: { date, words in try? await statsStore.recordWritingStat(date: date, words: words) }
        )
        store = components.store
        auth = components.auth
        unsentReviewsDirectory = components.unsentReviewsDirectory
        let unsentDirectory = components.unsentReviewsDirectory
        components.auth.onAccountEnd = { [weak self] in
            self?.endGuestSession(clearingBackups: true)
            try? GuestReview.clearAllBackups(in: unsentDirectory)
            StudioSettings.shared.stopFollowing()
            VimMemory.shared.forget()
        }
        sync = components.sync
        followNetwork()
        registry = components.registry
        library = components.library
        api = components.api
        authStatus = components.auth.status
        observe(
            auth: components.auth,
            sync: components.sync,
            beforeAuthConsumption: components.beforeAuthConsumption
        )
    }

    private func observe(
        auth: RectoAuth,
        sync: SyncEngine,
        beforeAuthConsumption: (@MainActor @Sendable () async -> Void)?
    ) {
        authTask?.cancel()
        let statuses = auth.statusUpdates
        authTask = Task { [weak self] in
            await beforeAuthConsumption?()
            for await status in statuses {
                guard let self else { return }
                await receiveAuthStatus(status)
            }
        }
        syncTask?.cancel()
        syncTask = Task { [weak self] in
            for await event in await sync.events {
                guard let self else { return }
                switch event {
                case .libraryChanged, .documentChanged, .syncStateChanged,
                     .diverged, .unsyncedWorkOnRemovedDocument, .jobUnsendable:
                    await refreshDocuments()
                }
            }
        }
    }
}

/// Reports the moment the network comes back: a change from unavailable to
/// available, not every update while it stays available.
struct NetworkReturn {
    private var wasSatisfied: Bool?

    mutating func update(satisfied: Bool) -> Bool {
        defer { wasSatisfied = satisfied }
        return satisfied && wasSatisfied == false
    }
}
