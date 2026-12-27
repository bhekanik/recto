import CryptoKit
import Foundation
import Observation
import RectoEditor
import RectoHistory
import RectoSync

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
    private var nodesSinceSnapshot = 0
    var onSaved: (() -> Void)?
    private var retryNode: (text: String, id: String)?

    private struct Backup: Codable {
        let original: String
        let text: String
    }

    private let backupURL: URL
    private(set) var conflictingDraft: String?
    private(set) var backupError: String?

    private static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func forgetAccount(_ owner: String) throws {
        let folder = URL.applicationSupportDirectory.appending(path: "Recto/UnsentReviews").appending(path: digest(owner))
        do {
            try FileManager.default.removeItem(at: folder)
        } catch CocoaError.fileNoSuchFile {}
    }

    init(documentId: String, userId: String, api: any RectoAPI,
         directory: URL = URL.applicationSupportDirectory.appending(path: "Recto/UnsentReviews")) {
        backupURL = directory.appending(path: Self.digest(userId)).appending(path: Self.digest(documentId))
        self.documentId = documentId
        self.userId = userId
        self.api = api
    }

    private func removeBackup() {
        do {
            try FileManager.default.removeItem(at: backupURL)
            backupError = nil
        } catch CocoaError.fileNoSuchFile {
            backupError = nil
        } catch {
            backupError = "Recto couldn’t clear the local copy of your suggestions."
        }
    }

    func finishRecovery() {
        conflictingDraft = nil
        removeBackup()
    }

    private func backUp() {
        guard conflictingDraft == nil, let storage else { return }
        let text = storage.markdown
        guard sending || !text.utf8.elementsEqual(savedMarkdown.utf8) else {
            removeBackup()
            return
        }
        do {
            try FileManager.default.createDirectory(at: backupURL.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(Backup(original: savedMarkdown, text: text))
            try data.write(to: backupURL, options: .atomic)
            backupError = nil
        } catch {
            backupError = "Recto couldn’t save these suggestions on this Mac. Send them before closing."
        }
    }

    private func recover() -> String {
        do {
            let backup = try JSONDecoder().decode(Backup.self, from: Data(contentsOf: backupURL))
            if backup.text.utf8.elementsEqual(savedMarkdown.utf8) {
                removeBackup()
            } else if backup.original.utf8.elementsEqual(savedMarkdown.utf8) {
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
        comments.stop()
    }

    var hasChanges: Bool {
        guard role == .suggester, let storage else { return false }
        return retryNode != nil || !storage.markdown.utf8.elementsEqual(savedMarkdown.utf8)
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
    }

    func changed() {
        guard role == .suggester, conflictingDraft == nil else { return }
        backUp()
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
        let nodeId = retryNode.flatMap { $0.text.utf8.elementsEqual(text.utf8) ? $0.id : nil } ?? UUID().uuidString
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
            if !storage.markdown.utf8.elementsEqual(text.utf8) { changed() }
            saveError = refusalMessage(error, otherwise: "Recto couldn’t send your suggestions. Try again.")
        }
    }

    func stop() {
        permissionTask?.cancel()
        permissionTask = nil
        clearDocument()
    }

    private func clearDocument() {
        documentTask?.cancel()
        saveTask?.cancel()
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
        stop()
        unavailable = "This document is no longer shared with you."
    }

    private func fail() {
        stop()
        unavailable = "Recto couldn’t check your access. Check your connection and try again."
    }
}
