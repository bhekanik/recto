import AppKit
import Foundation
import RectoEditor
import RectoHistory
import RectoSync
import RectoStore
import SwiftUI
@testable import RectoAuth
import Testing
@testable import Recto

@Suite("Shared with you", .serialized)
@MainActor
struct GuestReviewTests {
    private let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    private let seed = #"""
    {"title":"First","markdown":"Owner text","baseNodeId":"owner","suggestions":{
        "markdown":"Merged suggestion","baseNodeId":"rebased","baseMarkdown":"New owner text"}}
    """#

    private func prepare(_ role: String) async -> ScriptedAPI {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"\#(role)"}"#)
        await api.respond(ConvexFunction.reviewGetReviewerDocument, json: seed)
        await api.respond(ConvexFunction.reviewListComments, json: "[]")
        return api
    }

    private func waitFor(_ condition: () async -> Bool) async throws {
        for _ in 0..<200 {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        Issue.record("Timed out waiting for the review subscription")
    }

    @Test("Unsent suggestions survive restart for the same reviewer, never overwrite newer text, and are cleared on sign-out")
    func recovery() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "guest-recovery-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let api = await prepare("suggester")
        func open(_ id: String) async throws -> GuestReview {
            let review = GuestReview(documentId: "doc", userId: id, api: api, directory: dir)
            review.open()
            try await waitFor { review.storage != nil }
            return review
        }
        let first = try await open("one")
        first.storage?.markdown = "Unsent"
        first.changed()
        first.stop()
        let other = try await open("two")
        #expect(other.storage?.markdown == "Merged suggestion")
        other.stop()
        let resumed = try await open("one")
        #expect(resumed.storage?.markdown == "Unsent")
        #expect(resumed.hasChanges)
        resumed.stop()
        await api.respond(ConvexFunction.reviewGetReviewerDocument, json: seed.replacingOccurrences(
            of: "Merged suggestion", with: "New text"))
        let changed = try await open("one")
        #expect(changed.storage?.markdown == "New text")
        #expect(changed.conflictingDraft == "Unsent")
        changed.finishRecovery()
        changed.stop()

        await api.respond(ConvexFunction.reviewGetReviewerDocument, json: seed)
        let beforeSignOut = try await open("one")
        beforeSignOut.storage?.markdown = "Cleared on sign-out"
        beforeSignOut.changed()
        beforeSignOut.flushBackup()
        let store = try RectoStore.inMemory()
        let auth = RectoAuth(store: store)
        auth.onAccountEnd = {
            beforeSignOut.stopDiscardingBackup()
            try? GuestReview.clearAllBackups(in: dir)
        }
        auth.convexAuthProvider.convexLogout = {
            #expect(beforeSignOut.storage == nil)
            await api.push(ConvexFunction.reviewDocumentShareState, json: "null")
        }
        try await auth.signOut()
        #expect(!FileManager.default.fileExists(atPath: dir.path))
        await api.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"suggester"}"#)
        let afterSignOut = try await open("one")
        #expect(afterSignOut.storage?.markdown == "Merged suggestion")
        #expect(!afterSignOut.hasChanges)
        afterSignOut.stop()
    }

    @Test("A pending debounced guest backup cannot recreate a file after sign-out")
    func pendingDebouncedBackupCannotResurrectAfterSignOut() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "guest-signout-race-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }

        func backupFiles() -> [String] {
            (try? FileManager.default.subpathsOfDirectory(atPath: dir.path))?.filter { path in
                var isDir: ObjCBool = false
                let full = dir.appending(path: path).path
                return FileManager.default.fileExists(atPath: full, isDirectory: &isDir) && !isDir.boolValue
            } ?? []
        }

        let api = await prepare("suggester")
        let review = GuestReview(documentId: "doc-race", userId: "one", api: api, directory: dir)
        review.open()
        try await waitFor { review.storage != nil }

        review.storage?.markdown = "Persisted before sign-out"
        review.changed()
        try await waitFor { backupFiles().count == 1 }

        review.storage?.markdown = "Pending debounced draft"
        review.changed()

        let store = try RectoStore.inMemory()
        let auth = RectoAuth(store: store)
        auth.onAccountEnd = {
            review.stopDiscardingBackup()
            try? GuestReview.clearAllBackups(in: dir)
        }
        try await auth.signOut()

        #expect(backupFiles().isEmpty)
        try await Task.sleep(for: .milliseconds(500))
        #expect(backupFiles().isEmpty)
        #expect(!FileManager.default.fileExists(atPath: dir.path))

        let reopenedAPI = await prepare("suggester")
        let reopened = GuestReview(documentId: "doc-race", userId: "one", api: reopenedAPI, directory: dir)
        reopened.open()
        defer { reopened.stop() }
        try await waitFor { reopened.storage != nil }
        #expect(reopened.storage?.markdown == "Merged suggestion")
    }

    @Test("The sidebar filters owned documents and duplicate invitations")
    func guestList() async throws {
        let api = await prepare("commenter")
        await api.respond(ConvexFunction.reviewListSharedWithMe, json: #"""
        [{"_id":"doc","ownerUserId":"other","title":"One","role":"commenter"},
         {"_id":"doc","ownerUserId":"other","title":"One","role":"commenter"},
         {"_id":"mine","ownerUserId":"me","title":"Mine","role":"suggester"}]
        """#)
        let library = GuestLibrary(userId: "me", api: api)
        try await waitFor { !library.documents.isEmpty }
        #expect(library.documents.map(\.id) == ["doc"])
        await api.push(ConvexFunction.reviewListSharedWithMe, json: "[]")
        try await waitFor { library.documents.isEmpty }
        library.stop()
    }

    @Test("Commenters see owner text and can post, but cannot suggest or moderate other authors")
    func commenter() async throws {
        let api = await prepare("commenter")
        let review = GuestReview(documentId: "doc", userId: "me", api: api, directory: directory)
        review.open()
        try await waitFor { review.comments.hasLoaded }
        let storage = try #require(review.storage)
        #expect(storage.markdown == "Owner text")
        review.comments.startDraft(markdown: storage.markdown, selection: NSRange(location: 0, length: 5))
        review.comments.draft?.body = "Why?"
        await review.comments.post()
        let call = try #require(await api.calls(to: ConvexFunction.reviewAddComment).first)
        #expect(call.args["documentId"] == "doc")
        #expect(call.args["author"] == nil)
        let comment = RemoteComment(
            id: "other", authorUserId: "other", authorName: "Bo",
            anchor: CommentAnchor.create(in: "Owner", from: 0, to: 5), body: "Hi",
            threadParentId: nil, resolved: false, createdAt: 0)
        #expect(!review.comments.canManage(comment))
        await review.comments.remove(comment)
        await review.comments.setResolved(comment, true)
        storage.markdown = "No"
        await review.submit()
        #expect(await api.calls(to: ConvexFunction.reviewRemoveComment).isEmpty)
        #expect(await api.calls(to: ConvexFunction.reviewSetCommentResolved).isEmpty)
        #expect(await api.calls(to: ConvexFunction.reviewReviewerAppend).isEmpty)
    }

    @Test("Continue a rebased branch, preserve edits during a send, then advance only the reviewer branch")
    func suggestions() async throws {
        let api = await prepare("suggester")
        await api.hold(ConvexFunction.reviewReviewerAppend)
        let review = GuestReview(documentId: "doc", userId: "me", api: api, directory: directory)
        review.open()
        try await waitFor { review.storage != nil }
        let storage = try #require(review.storage)
        #expect(storage.markdown == "Merged suggestion")
        #expect(!review.hasChanges)
        storage.markdown = "First 🐈"
        let send = Task { await review.submit() }
        try await waitFor { await api.calls(to: ConvexFunction.reviewReviewerAppend).count == 1 }
        storage.markdown = "Second"
        await api.push(ConvexFunction.reviewGetReviewerDocument, json: seed)
        await api.release(ConvexFunction.reviewReviewerAppend)
        await send.value
        #expect(review.hasChanges)
        await review.submit()
        let calls = await api.calls(to: ConvexFunction.reviewReviewerAppend)
        try #require(calls.count == 2)
        #expect(calls[0].args["parentNodeId"] == "rebased")
        #expect(calls[0].args["patch"] == .string(computePatch("New owner text", "First 🐈").encoded))
        #expect(calls[1].args["parentNodeId"] == calls[0].args["nodeId"])
        #expect(calls[1].args["patch"] == .string(computePatch("First 🐈", "Second").encoded))
        #expect(!review.hasChanges)
        #expect(await api.calls.allSatisfy { $0.name.hasPrefix("review:") })
    }

    @Test("A downgrade resets suggestions. Revocation stops comments and drops the text")
    func revoke() async throws {
        let api = await prepare("suggester")
        let review = GuestReview(documentId: "doc", userId: "me", api: api, directory: directory)
        review.open()
        try await waitFor { review.storage != nil }
        review.storage?.markdown = "Private"
        review.changed()
        let oldComments = review.comments
        await api.push(ConvexFunction.reviewDocumentShareState, json: #"{"role":"commenter"}"#)
        try await waitFor { review.storage?.markdown == "Owner text" }
        #expect(review.role == .commenter)
        await api.push(ConvexFunction.reviewGetReviewerDocument, json: "null")
        try await waitFor { review.unavailable != nil }
        #expect(review.storage == nil)
        oldComments.startDraft(markdown: "Hi", selection: NSRange(location: 0, length: 2))
        oldComments.draft?.body = "Delayed"
        await oldComments.post()
        await review.submit()
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).isEmpty)
        #expect(await api.calls(to: ConvexFunction.reviewReviewerAppend).isEmpty)
    }

    @Test("GuestReviewView gives suggesters local Undo, Redo, and formatting while keeping commenters read-only")
    func guestReviewViewUndoRedoAndFormatting() async throws {
        _ = NSApplication.shared
        let suite = "com.bhekani.recto.tests.guest-review.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })

        let api = await prepare("suggester")
        let review = GuestReview(documentId: "doc-edit", userId: "guest-1", api: api, directory: directory)
        review.open()
        defer { review.stop() }
        try await waitFor { review.storage != nil }

        let host = NSHostingView(rootView: GuestReviewView(review: review, settings: settings).frame(width: 720, height: 500))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 720, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        host.layoutSubtreeIfNeeded()
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }

        let storage = try #require(review.storage)
        let textView = try #require(storage.textView.nsTextView)
        #expect(EditorHostRegistry.shared.controller(in: window) != nil)
        #expect(window.makeFirstResponder(textView))

        textView.setSelectedRange(NSRange(location: textView.string.utf16.count, length: 0))
        textView.insertText(" extra", replacementRange: textView.selectedRange())
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }
        #expect(storage.markdown == "Merged suggestion extra")

        #expect(UndoRedoCommands.perform(.undo, keyWindow: window, editors: .shared))
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }
        #expect(storage.markdown == "Merged suggestion")

        #expect(UndoRedoCommands.perform(.redo, keyWindow: window, editors: .shared))
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }
        #expect(storage.markdown == "Merged suggestion extra")

        let extraRange = (storage.markdown as NSString).range(of: "extra")
        textView.setSelectedRange(extraRange)
        #expect(FormatCommands.perform(.bold, keyWindow: window, editors: .shared))
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }
        #expect(storage.markdown == "Merged suggestion **extra**")

        #expect(UndoRedoCommands.perform(.undo, keyWindow: window, editors: .shared))
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }
        #expect(storage.markdown == "Merged suggestion extra")

        await review.submit()
        let calls = await api.calls(to: ConvexFunction.reviewReviewerAppend)
        #expect(calls.count == 1)
        #expect(await api.calls.allSatisfy { $0.name.hasPrefix("review:") })

        let commenterAPI = await prepare("commenter")
        let commenter = GuestReview(documentId: "doc-ro", userId: "guest-2", api: commenterAPI, directory: directory)
        commenter.open()
        defer { commenter.stop() }
        try await waitFor { commenter.storage != nil }

        let roHost = NSHostingView(rootView: GuestReviewView(review: commenter, settings: settings).frame(width: 720, height: 500))
        let roWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 720, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        roWindow.isReleasedWhenClosed = false
        roWindow.contentView = roHost
        roWindow.makeKeyAndOrderFront(nil)
        defer { roWindow.close() }
        roHost.layoutSubtreeIfNeeded()
        await withCheckedContinuation { c in DispatchQueue.main.async { c.resume() } }

        let roTextView = try #require(commenter.storage?.textView.nsTextView)
        #expect(!roTextView.isEditable)
        #expect(EditorHostRegistry.shared.controller(in: roWindow) == nil)
        #expect(!FormatCommands.perform(.bold, keyWindow: roWindow, editors: .shared))
        #expect(commenter.storage?.markdown == "Owner text")
    }

    @Test("Recovered unsent suggestions queue automatically for review:reviewerAppend")
    func recoveredBackupAutoQueues() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "guest-autoqueue-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }

        let firstAPI = await prepare("suggester")
        let first = GuestReview(documentId: "doc-rec", userId: "one", api: firstAPI, directory: dir)
        first.open()
        try await waitFor { first.storage != nil }
        first.storage?.markdown = "Recovered edit"
        first.changed()
        first.stop()
        #expect(await firstAPI.calls(to: ConvexFunction.reviewReviewerAppend).isEmpty)

        let secondAPI = await prepare("suggester")
        let resumed = GuestReview(documentId: "doc-rec", userId: "one", api: secondAPI, directory: dir)
        resumed.open()
        defer { resumed.stop() }
        try await waitFor { resumed.storage != nil }
        #expect(resumed.storage?.markdown == "Recovered edit")

        try await waitFor { await secondAPI.calls(to: ConvexFunction.reviewReviewerAppend).count == 1 }
        #expect(!resumed.hasChanges)
        #expect(await secondAPI.calls.allSatisfy { $0.name.hasPrefix("review:") })
    }

    @Test("Debounced background backups persist after pause and flush synchronously on demand")
    func debouncedBackupAndFlush() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "guest-backup-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }

        let api = await prepare("suggester")
        let review = GuestReview(documentId: "doc-bg", userId: "one", api: api, directory: dir)
        review.open()
        try await waitFor { review.storage != nil }
        review.storage?.markdown = "Debounced edit"
        review.changed()
        #expect(!FileManager.default.fileExists(atPath: dir.path))

        try await waitFor {
            (try? FileManager.default.subpathsOfDirectory(atPath: dir.path))?.count ?? 0 >= 2
        }
        review.storage?.markdown = "Flushed edit"
        review.changed()
        review.flushBackup()
        review.stop()

        let reopenedAPI = await prepare("suggester")
        let reopened = GuestReview(documentId: "doc-bg", userId: "one", api: reopenedAPI, directory: dir)
        reopened.open()
        defer { reopened.stop() }
        try await waitFor { reopened.storage != nil }
        #expect(reopened.storage?.markdown == "Flushed edit")
    }

    @Test("Reverting to savedMarkdown clears the backup after debounce and on flush without synchronous comparison on MainActor")
    func revertClearsBackupAfterDebounceAndOnFlush() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "guest-revert-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }

        func backupFiles() -> [String] {
            (try? FileManager.default.subpathsOfDirectory(atPath: dir.path))?.filter { path in
                var isDir: ObjCBool = false
                let full = dir.appending(path: path).path
                return FileManager.default.fileExists(atPath: full, isDirectory: &isDir) && !isDir.boolValue
            } ?? []
        }

        let api = await prepare("suggester")
        let review = GuestReview(documentId: "doc-revert", userId: "one", api: api, directory: dir)
        review.open()
        defer { review.stop() }
        try await waitFor { review.storage != nil }

        review.storage?.markdown = "Temporary edit"
        review.changed()
        try await waitFor { backupFiles().count == 1 }

        review.storage?.markdown = "Merged suggestion"
        review.changed()
        #expect(backupFiles().count == 1)
        try await waitFor { backupFiles().isEmpty }
        #expect(review.backupError == nil)

        review.storage?.markdown = "Another edit"
        review.changed()
        try await waitFor { backupFiles().count == 1 }

        review.storage?.markdown = "Merged suggestion"
        review.changed()
        review.flushBackup()
        #expect(backupFiles().isEmpty)
        #expect(review.backupError == nil)

        let largeBody = String(repeating: "a", count: 500_000)
        let largeSeed = #"""
        {"title":"Large","markdown":"Owner","baseNodeId":"owner","suggestions":{
            "markdown":"\#(largeBody)","baseNodeId":"rebased","baseMarkdown":"Owner"}}
        """#
        let largeAPI = ScriptedAPI()
        await largeAPI.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"suggester"}"#)
        await largeAPI.respond(ConvexFunction.reviewGetReviewerDocument, json: largeSeed)
        await largeAPI.respond(ConvexFunction.reviewListComments, json: "[]")
        let largeReview = GuestReview(documentId: "doc-large", userId: "one", api: largeAPI, directory: dir)
        largeReview.open()
        defer { largeReview.stop() }
        try await waitFor { largeReview.storage != nil }
        largeReview.storage?.markdown = String(repeating: "a", count: 499_999) + "b"

        let clock = ContinuousClock()
        let elapsed = clock.measure {
            for _ in 0..<25 {
                largeReview.changed()
            }
        }
        #expect(elapsed < .milliseconds(250))
        #expect(backupFiles().isEmpty)
    }
}
