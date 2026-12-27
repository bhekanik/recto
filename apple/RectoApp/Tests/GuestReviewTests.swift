import Foundation
import RectoHistory
import RectoSync
import RectoStore
@testable import RectoAuth
import Testing
@testable import Recto

@Suite("Shared with you")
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

    @Test("Unsent suggestions survive restart only for the same reviewer and never overwrite newer text")
    func recovery() async throws {
        let api = await prepare("suggester")
        func open(_ id: String) async throws -> GuestReview {
            let review = GuestReview(documentId: "doc", userId: id, api: api, directory: directory)
            review.open()
            try await waitFor { review.storage != nil }
            return review
        }
        let first = try await open("one")
        first.storage?.markdown = "Unsent"
        first.changed()
        let store = try RectoStore.inMemory()
        let auth = RectoAuth(store: store)
        auth.onAccountEnd = { first.stop() }
        auth.convexAuthProvider.convexLogout = {
            #expect(first.storage == nil)
            await api.push(ConvexFunction.reviewDocumentShareState, json: "null")
        }
        try await auth.signOut()
        await api.respond(ConvexFunction.reviewDocumentShareState, json: #"{"role":"suggester"}"#)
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
}
