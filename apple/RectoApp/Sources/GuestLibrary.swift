import Foundation
import Observation
import RectoSync

enum LibrarySelection: Hashable {
    case owned(String)
    case guest(String)
}

@MainActor
@Observable
final class GuestLibrary {
    let userId: String
    private let api: any RectoAPI
    private let backupDirectory: URL
    private(set) var documents: [GuestDocument] = []
    private(set) var failed = false
    private(set) var selected: GuestReview?
    private var subscription: Task<Void, Never>?
    private var drafts: [String: GuestReview] = [:]

    init(userId: String, api: any RectoAPI, backupDirectory: URL = GuestReview.defaultBackupDirectory) {
        self.userId = userId
        self.api = api
        self.backupDirectory = backupDirectory
        follow()
    }

    isolated deinit { subscription?.cancel() }

    func follow() {
        subscription?.cancel()
        failed = false
        subscription = Task { [weak self, api, userId] in
            let stream: AsyncThrowingStream<[GuestDocument], any Error> =
                await api.subscribe(ConvexFunction.reviewListSharedWithMe, args: [:])
            do {
                for try await rows in stream {
                    guard !Task.isCancelled else { return }
                    var seen = Set<String>()
                    self?.documents = rows.filter { $0.ownerUserId != userId && seen.insert($0.id).inserted }
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.failed = true
                self?.documents = []
            }
        }
    }

    func select(_ id: String, caret: DocumentLink.Caret? = nil) {
        if selected?.documentId != id {
            deselect()
            if let draft = drafts.removeValue(forKey: id) {
                draft.onSaved = nil
                selected = draft
            } else {
                selected = GuestReview(documentId: id, userId: userId, api: api, directory: backupDirectory)
                selected?.open()
            }
        }
        selected?.caret = caret
    }

    func deselect() {
        if let selected {
            if selected.hasChanges || selected.sending {
                drafts[selected.documentId] = selected
                selected.onSaved = { [weak self, weak selected] in
                    guard let selected else { return }
                    self?.drafts.removeValue(forKey: selected.documentId)
                    selected.stop()
                }
            } else {
                selected.stop()
            }
        }
        selected = nil
    }

    func stop(discardingBackups: Bool = false) {
        subscription?.cancel()
        if discardingBackups {
            selected?.stopDiscardingBackup()
        } else {
            selected?.stop()
        }
        selected = nil
        for draft in drafts.values {
            if discardingBackups {
                draft.stopDiscardingBackup()
            } else {
                draft.stop()
            }
        }
        drafts.removeAll()
        documents = []
    }
}
