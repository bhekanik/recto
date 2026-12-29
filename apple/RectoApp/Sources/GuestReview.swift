import AppKit
import CryptoKit
import Foundation
import Observation
import RectoEditor
import RectoHistory
import RectoSync
import Synchronization

extension ConvexFunction {
    static let reviewListSharedWithMe = "review:listSharedWithMe"
    static let reviewGetReviewerDocument = "review:getReviewerDocument"
    static let reviewReviewerAppend = "review:reviewerAppend"
}

struct GuestDocument: Decodable, Identifiable, Sendable {
    let id: String
    let title: String
    let role: RemoteShare.Role
    let ownerUserId: String

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case title, role, ownerUserId
    }
}

struct GuestAccess: Decodable, Sendable {
    let role: String
    var permission: RemoteShare.Role? { RemoteShare.Role(rawValue: role) }
}

private struct GuestSeed: Decodable, Sendable {
    struct Suggestions: Decodable, Sendable {
        let markdown: String
        let baseNodeId: String
        let baseMarkdown: String
    }

    let title: String
    let markdown: String
    let baseNodeId: String
    let suggestions: Suggestions?
}

@MainActor
@Observable
final class GuestReview {
    let documentId: String
    let userId: String
    private let api: any RectoAPI
    private(set) var role: RemoteShare.Role?
    private(set) var title = ""
    private(set) var storage: RectoTextStorage?
    private(set) var comments = CommentsModel()
    private(set) var unavailable: String?
    private(set) var saveError: String?
    private(set) var sending = false
    var caret: DocumentLink.Caret?
    private var baseNodeId = ""
    private var baseMarkdown = ""
    private var savedMarkdown = ""
    private var permissionTask: Task<Void, Never>?
    private var documentTask: Task<Void, Never>?
    private var saveTask: Task<Void, Never>?
    private var backupTask: Task<Void, Never>?
    private static let backupQueue = DispatchQueue(label: "recto.guest-review.backup", qos: .utility)
    private nonisolated static let clearEpochs = Mutex<[String: UInt64]>([:])
    private var backupGeneration: UInt64 = 0
    private var terminateObserver: NSObjectProtocol?
    private var nodesSinceSnapshot = 0
    var onSaved: (() -> Void)?
    private var retryNode: (text: String, id: String)?

    private struct Backup: Codable, Sendable {
        let original: String
        let text: String
    }

    private let backupURL: URL
    private let backupDirectoryKey: String
    private(set) var conflictingDraft: String?
    private(set) var backupError: String?

    private static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated private static func directoryKey(for directory: URL) -> String {
        directory.standardizedFileURL.path
    }

    nonisolated private static func currentEpoch(for key: String) -> UInt64 {
        clearEpochs.withLock { $0[key] ?? 0 }
    }

    nonisolated private static func bumpEpoch(for key: String) {
        clearEpochs.withLock { $0[key, default: 0] &+= 1 }
    }

    nonisolated static var defaultBackupDirectory: URL {
        URL.applicationSupportDirectory.appending(path: "Recto/UnsentReviews")
    }

    static func forgetAccount(_ owner: String, in directory: URL = defaultBackupDirectory) throws {
        bumpEpoch(for: directoryKey(for: directory))
        let folder = directory.appending(path: digest(owner))
        try backupQueue.sync {
            do {
                try FileManager.default.removeItem(at: folder)
            } catch CocoaError.fileNoSuchFile {}
        }
    }

    static func clearAllBackups(in directory: URL = defaultBackupDirectory) throws {
        bumpEpoch(for: directoryKey(for: directory))
        try backupQueue.sync {
            do {
                try FileManager.default.removeItem(at: directory)
            } catch CocoaError.fileNoSuchFile {}
        }
    }

    init(documentId: String, userId: String, api: any RectoAPI,
         directory: URL = GuestReview.defaultBackupDirectory) {
        backupDirectoryKey = Self.directoryKey(for: directory)
        backupURL = directory.appending(path: Self.digest(userId)).appending(path: Self.digest(documentId))
        self.documentId = documentId
        self.userId = userId
        self.api = api
        terminateObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.flushBackup() }
        }
    }

    nonisolated private static func sameUTF8(_ lhs: String, _ rhs: String) -> Bool {
        lhs.utf8.count == rhs.utf8.count && lhs.utf8.elementsEqual(rhs.utf8)
    }

    nonisolated private static func writeBackup(_ backup: Backup, to url: URL) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let data = try JSONEncoder().encode(backup)
        try data.write(to: url, options: .atomic)
    }

    nonisolated private static func deleteBackup(at url: URL) throws {
        do {
            try FileManager.default.removeItem(at: url)
        } catch CocoaError.fileNoSuchFile {}
    }

    private func removeBackup() {
        backupTask?.cancel()
        backupTask = nil
        backupGeneration &+= 1
        let url = backupURL
        do {
            try Self.backupQueue.sync { try Self.deleteBackup(at: url) }
            backupError = nil
        } catch {
            backupError = "Recto couldn’t clear the local copy of your suggestions."
        }
    }

    func finishRecovery() {
        conflictingDraft = nil
        removeBackup()
    }

    func flushBackup() {
        backupTask?.cancel()
        backupTask = nil
        guard role == .suggester, conflictingDraft == nil, let storage else { return }
        let text = storage.markdown
        guard sending || !Self.sameUTF8(text, savedMarkdown) else {
            removeBackup()
            return
        }
        backupGeneration &+= 1
        let backup = Backup(original: savedMarkdown, text: text)
        let url = backupURL
        do {
            try Self.backupQueue.sync { try Self.writeBackup(backup, to: url) }
            backupError = nil
        } catch {
            backupError = "Recto couldn’t save these suggestions on this Mac. Send them before closing."
        }
    }

    private func scheduleBackup() {
        guard role == .suggester, conflictingDraft == nil, storage != nil else { return }
        backupTask?.cancel()
        backupGeneration &+= 1
        let expectedGeneration = backupGeneration
        let directoryKey = backupDirectoryKey
        let expectedEpoch = Self.currentEpoch(for: directoryKey)
        let url = backupURL
        backupTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            guard let self, !Task.isCancelled, self.backupGeneration == expectedGeneration,
                  Self.currentEpoch(for: directoryKey) == expectedEpoch,
                  self.role == .suggester, self.conflictingDraft == nil,
                  let liveStorage = self.storage else { return }
            let latestText = liveStorage.markdown
            let latestOriginal = self.savedMarkdown
            let isSending = self.sending
            let errorMessage: String? = await withCheckedContinuation { continuation in
                Self.backupQueue.async {
                    guard Self.currentEpoch(for: directoryKey) == expectedEpoch else {
                        continuation.resume(returning: nil)
                        return
                    }
                    if !isSending && Self.sameUTF8(latestText, latestOriginal) {
                        do {
                            try Self.deleteBackup(at: url)
                            continuation.resume(returning: nil)
                        } catch {
                            continuation.resume(returning: "Recto couldn’t clear the local copy of your suggestions.")
                        }
                    } else {
                        do {
                            try Self.writeBackup(Backup(original: latestOriginal, text: latestText), to: url)
                            continuation.resume(returning: nil)
                        } catch {
                            continuation.resume(returning: "Recto couldn’t save these suggestions on this Mac. Send them before closing.")
                        }
                    }
                }
            }
            guard !Task.isCancelled, self.backupGeneration == expectedGeneration else { return }
            self.backupError = errorMessage
        }
    }

    private func recover() -> String {
        let url = backupURL
        do {
            let data = try Self.backupQueue.sync { try Data(contentsOf: url) }
            let backup = try JSONDecoder().decode(Backup.self, from: data)
            if Self.sameUTF8(backup.text, savedMarkdown) {
                removeBackup()
            } else if Self.sameUTF8(backup.original, savedMarkdown) {
                return backup.text
            } else {
                conflictingDraft = backup.text
            }
        } catch CocoaError.fileReadNoSuchFile {
            return savedMarkdown
        } catch {
            backupError = "Recto couldn’t read your unsent suggestions."
        }
        return savedMarkdown
    }

    isolated deinit {
        permissionTask?.cancel()
        documentTask?.cancel()
        saveTask?.cancel()
        backupTask?.cancel()
        if let terminateObserver { NotificationCenter.default.removeObserver(terminateObserver) }
        comments.stop()
    }

    var hasChanges: Bool {
        guard role == .suggester, let storage else { return false }
        return retryNode != nil || !Self.sameUTF8(storage.markdown, savedMarkdown)
    }

    func open() {
        stop()
        unavailable = nil
        permissionTask = Task { [weak self, api, documentId] in
            let stream: AsyncThrowingStream<GuestAccess?, any Error> = await api.subscribe(
                ConvexFunction.reviewDocumentShareState, args: ["documentId": .string(documentId)])
            do {
                for try await access in stream {
                    guard !Task.isCancelled else { return }
                    guard let permission = access?.permission else {
                        self?.revoke()
                        return
                    }
                    self?.load(permission)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.fail()
            }
        }
    }

    private func load(_ permission: RemoteShare.Role) {
        guard role != permission else { return }
        clearDocument()
        if permission != .suggester { removeBackup() }
        role = permission
        documentTask = Task { [weak self, api, documentId] in
            let stream: AsyncThrowingStream<GuestSeed?, any Error> = await api.subscribe(
                ConvexFunction.reviewGetReviewerDocument, args: ["documentId": .string(documentId)])
            do {
                for try await seed in stream {
                    guard !Task.isCancelled else { return }
                    guard let seed else {
                        self?.revoke()
                        return
                    }
                    self?.receive(seed)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.fail()
            }
        }
    }

    private func receive(_ seed: GuestSeed) {
        title = seed.title
        guard storage == nil else { return }
        let suggestions = role == .suggester ? seed.suggestions : nil
        baseNodeId = suggestions?.baseNodeId ?? seed.baseNodeId
        baseMarkdown = suggestions?.baseMarkdown ?? seed.markdown
        savedMarkdown = suggestions?.markdown ?? seed.markdown
        let text = role == .suggester ? recover() : savedMarkdown
        storage = RectoTextStorage(documentId: UUID().uuidString, markdown: text)
        comments.follow(CloudDocumentContext(api: api, convexId: documentId), guestId: userId)
        if hasChanges { changed() }
    }

    func changed() {
        guard role == .suggester, conflictingDraft == nil else { return }
        scheduleBackup()
        guard !sending else { return }
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(900)) } catch { return }
            await self?.submit()
        }
    }

    func submit() async {
        guard !Task.isCancelled, !sending, hasChanges, let storage else { return }
        if storage.hasOpenComposition {
            changed()
            return
        }
        sending = true
        saveError = nil
        let text = storage.markdown
        let nodeId = retryNode.flatMap { Self.sameUTF8($0.text, text) ? $0.id : nil } ?? UUID().uuidString
        retryNode = (text, nodeId)
        let patch = computePatch(baseMarkdown, text).encoded
        let snapshot = nodesSinceSnapshot + 1 >= snapshotEveryN && patch.utf8.count + text.utf8.count <= 950_000
        do {
            let _: ConvexVoid = try await api.mutation(ConvexFunction.reviewReviewerAppend, args: ConvexValue.arguments([
                "documentId": .string(documentId), "nodeId": .string(nodeId),
                "parentNodeId": .string(baseNodeId), "patch": .string(patch),
                "snapshot": snapshot ? .string(text) : nil,
                "createdAt": .number(Date().timeIntervalSince1970 * 1000), "selection": .null,
            ]))
            guard self.storage === storage else { return }
            retryNode = nil
            nodesSinceSnapshot = snapshot ? 0 : nodesSinceSnapshot + 1
            baseNodeId = nodeId
            baseMarkdown = text
            savedMarkdown = text
            sending = false
            if hasChanges { changed() } else { removeBackup(); onSaved?() }
        } catch {
            guard self.storage === storage else { return }
            sending = false
            if let refusal = error as? RemoteCallError, refusal.code != nil { retryNode = nil }
            if !Self.sameUTF8(storage.markdown, text) { changed() }
            saveError = refusalMessage(error, otherwise: "Recto couldn’t send your suggestions. Try again.")
        }
    }

    func stop() {
        flushBackup()
        stopWithoutFlush()
    }

    func stopDiscardingBackup() {
        stopWithoutFlush()
    }

    private func stopWithoutFlush() {
        permissionTask?.cancel()
        permissionTask = nil
        clearDocument()
    }

    private func clearDocument() {
        documentTask?.cancel()
        saveTask?.cancel()
        backupTask?.cancel()
        backupTask = nil
        backupGeneration &+= 1
        comments.follow(nil)
        comments = CommentsModel()
        role = nil
        conflictingDraft = nil
        storage = nil
        title = ""
        baseNodeId = ""
        baseMarkdown = ""
        savedMarkdown = ""
        retryNode = nil
        nodesSinceSnapshot = 0
        sending = false
        saveError = nil
    }

    private func revoke() {
        removeBackup()
        stopWithoutFlush()
        unavailable = "This document is no longer shared with you."
    }

    private func fail() {
        stop()
        unavailable = "Recto couldn’t check your access. Check your connection and try again."
    }
}
