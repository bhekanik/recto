import Foundation
import RectoHistory
import RectoSync
import Testing
@testable import Recto

@Suite("Review models")
@MainActor
struct ReviewModelTests {
    private let commentsJSON = #"""
    [
      {"_id":"c1","authorUserId":"u1","authorName":"Ada","anchor":{"quote":"second","prefix":"The ","suffix":" line","offsetHint":4},"body":"Tighten","resolved":false,"createdAt":1},
      {"_id":"c2","authorUserId":"u2","authorName":"Bo","anchor":{"quote":"second","prefix":"The ","suffix":" line","offsetHint":4},"body":"Agreed","threadParentId":"c1","resolved":false,"createdAt":2},
      {"_id":"c3","authorUserId":"u1","authorName":"Ada","anchor":{"quote":"gone text","prefix":"","suffix":"","offsetHint":0},"body":"Lost","resolved":false,"createdAt":3},
      {"_id":"c4","authorUserId":"u1","authorName":"Ada","anchor":{"quote":"line","prefix":"second ","suffix":".","offsetHint":11},"body":"Done","resolved":true,"createdAt":4}
    ]
    """#

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<100 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
    }

    @Test("threads group replies; lost and resolved comments draw no highlight")
    func commentsThreadAndLocate() async throws {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)
        let comments = CommentsModel()
        comments.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { comments.comments.count == 4 }

        #expect(comments.threads.map(\.id) == ["c1", "c3", "c4"])
        #expect(comments.threads.first?.replies.map(\.id) == ["c2"])
        comments.relocate(in: "The second line.")
        #expect(comments.located["c1"] == NSRange(location: 4, length: 6))
        #expect(comments.located["c3"] == nil, "anchor lost")
        #expect(comments.marks.map(\.id).sorted() == ["c1", "c2"], "open, located comments only")
    }

    @Test("a comment is posted with its anchor; a reply with its thread")
    func postAndReply() async throws {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)
        let comments = CommentsModel()
        comments.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { !comments.comments.isEmpty }

        let text = "The second line."
        comments.startDraft(markdown: text, selection: NSRange(location: 4, length: 6))
        comments.draft?.body = "Why second?"
        await comments.post()
        #expect(comments.draft == nil)
        let add = try #require(await api.calls(to: ConvexFunction.reviewAddComment).first)
        #expect(add.args["documentId"] == "doc1")
        #expect(add.args["body"] == "Why second?")
        #expect(add.args["anchor"] == ["quote": "second", "prefix": "The ", "suffix": " line.", "offsetHint": 4])
        #expect(add.args["threadParentId"] == nil)

        let root = try #require(comments.comments.first)
        #expect(await comments.reply(to: root, body: "Fair"))
        let reply = try #require(await api.calls(to: ConvexFunction.reviewAddComment).last)
        #expect(reply.args["threadParentId"] == "c1")

        await comments.setResolved(root, true)
        #expect(await api.calls(to: ConvexFunction.reviewSetCommentResolved).first?.args["resolved"] == true)
    }

    @Test("concurrent post and reply calls send only one mutation while in flight")
    func doubleSubmitGuard() async throws {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)
        await api.hold(ConvexFunction.reviewAddComment)
        let comments = CommentsModel()
        comments.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { !comments.comments.isEmpty }

        comments.startDraft(markdown: "The second line.", selection: NSRange(location: 4, length: 6))
        comments.draft?.body = "Once"
        let firstPost = Task { await comments.post() }
        try await waitUntil { comments.isPosting }
        let secondPost = Task { await comments.post() }
        await secondPost.value
        await api.release(ConvexFunction.reviewAddComment)
        await firstPost.value
        #expect(comments.draft == nil)
        #expect(!comments.isPosting)
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).count == 1)

        let root = try #require(comments.comments.first)
        await api.hold(ConvexFunction.reviewAddComment)
        let firstReply = Task { await comments.reply(to: root, body: "One reply") }
        try await waitUntil { comments.replyingIds.contains(root.id) }
        let duplicateAccepted = await comments.reply(to: root, body: "One reply")
        #expect(!duplicateAccepted)
        await api.release(ConvexFunction.reviewAddComment)
        #expect(await firstReply.value)
        #expect(!comments.replyingIds.contains(root.id))
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).count == 2)

        #expect(await comments.reply(to: root, body: "Follow-up"))
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).count == 3)
    }

    @Test("post and reply double-submit guards clear on mutation error so retry succeeds")
    func doubleSubmitGuardRecoversAfterFailure() async throws {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)
        let comments = CommentsModel()
        comments.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { !comments.comments.isEmpty }

        await api.fail(ConvexFunction.reviewAddComment, RemoteCallError(code: "transient", message: "Try again"))
        comments.startDraft(markdown: "The second line.", selection: NSRange(location: 4, length: 6))
        comments.draft?.body = "Retry me"
        await comments.post()
        #expect(!comments.isPosting)
        #expect(comments.draft != nil)
        #expect(comments.errorMessage == "Try again")

        await api.clearFailure(ConvexFunction.reviewAddComment)
        await comments.post()
        #expect(!comments.isPosting)
        #expect(comments.draft == nil)
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).count == 2)

        let root = try #require(comments.comments.first)
        await api.fail(ConvexFunction.reviewAddComment, RemoteCallError(code: "transient", message: "Reply failed"))
        #expect(!(await comments.reply(to: root, body: "Retry reply")))
        #expect(!comments.replyingIds.contains(root.id))
        #expect(comments.errorMessage == "Reply failed")

        await api.clearFailure(ConvexFunction.reviewAddComment)
        #expect(await comments.reply(to: root, body: "Retry reply"))
        #expect(!comments.replyingIds.contains(root.id))
        #expect(await api.calls(to: ConvexFunction.reviewAddComment).count == 4)
    }

    @Test("an empty selection on whitespace asks for a selection instead of anchoring nothing")
    func emptySelection() {
        let comments = CommentsModel()
        comments.startDraft(markdown: "a   b", selection: NSRange(location: 2, length: 0))
        #expect(comments.draft == nil)
        #expect(comments.errorMessage != nil)
    }

    private func diffJSON(
        _ current: String, _ merged: String, word: String = "[]", line: String = "[]",
        hasConflicts: Bool = false, mergeable: Bool = true, updatedAt: Int = 7
    ) -> String {
        """
        {"currentMarkdown":"\(current)","branchMarkdown":"\(merged)","conflictHunks":{"word":\(word),"line":\(line)},
         "hasConflicts":\(hasConflicts),"mergeable":\(mergeable),"isTooLong":false,
         "reviewed":{"branchHeadNodeId":"n2","headNodeId":"n1","updatedAt":\(updatedAt)}}
        """
    }

    private func reviewing(
        _ diff: String,
        branchesJSON: String = #"[{"_id":"b1","reviewerUserId":"u1","reviewerName":"Ada","nodeCount":2,"updatedAt":5}]"#
    ) async throws -> (ReviewSurfaceModel, ScriptedAPI, RemoteBranch) {
        let api = ScriptedAPI()
        await api.respond(ConvexFunction.reviewListOpenBranches, json: branchesJSON)
        await api.respond(ConvexFunction.reviewGetBranchDiff, json: diff)
        let review = ReviewSurfaceModel()
        review.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { !review.branches.isEmpty }
        let branch = try #require(review.branches.first)
        review.select(branch)
        try await waitUntil { review.preview != nil }
        return (review, api, branch)
    }

    private let reviewed: ConvexValue = ["branchHeadNodeId": "n2", "headNodeId": "n1", "updatedAt": 7]

    @Test("accept sends the whole branch, or only the kept changes when reviewing each")
    func acceptWholeOrSome() async throws {
        let (review, api, branch) = try await reviewing(diffJSON("One 2. Three 4.", "One two. Three four."))
        #expect(review.accepted == [0, 1], "a change without a conflict starts accepted")

        await review.accept()
        let whole = try #require(await api.calls(to: ConvexFunction.reviewAcceptBranch).first)
        #expect(whole.args["reviewed"] == reviewed)

        review.select(branch)
        try await waitUntil { review.preview != nil }
        review.perHunk = true
        review.toggle(0)
        await review.accept()
        let partial = try #require(await api.calls(to: ConvexFunction.reviewAcceptHunks).first)
        #expect(partial.args["acceptedHunks"] == [1])
        #expect(partial.args["acceptedConflicts"] == [])
        #expect(partial.args["granularity"] == "word")
        #expect(partial.args["reviewed"] == reviewed)

        review.select(branch)
        try await waitUntil { review.preview != nil }
        await review.reject()
        #expect(await api.calls(to: ConvexFunction.reviewRejectBranch).count == 1)
    }

    @Test("AI review branches accept through the validated actions and report refusals")
    func aiReviewBranchUsesValidatedActions() async throws {
        let aiBranches = #"[{"_id":"b1","reviewerUserId":"ai-reviewer","reviewerName":"AI · GLM 5.2","nodeCount":1,"updatedAt":5}]"#
        let (review, api, branch) = try await reviewing(
            diffJSON("One 2. Three 4.", "One two. Three four."),
            branchesJSON: aiBranches)
        #expect(branch.isAIReview)

        await review.accept()
        let whole = try #require(await api.calls(to: ConvexFunction.aiReviewAcceptBranch).first)
        #expect(whole.args["reviewed"] == reviewed)
        #expect(await api.calls(to: ConvexFunction.reviewAcceptBranch).isEmpty)

        review.select(branch)
        try await waitUntil { review.preview != nil }
        review.perHunk = true
        review.toggle(0)
        await api.fail(
            ConvexFunction.aiReviewAcceptHunks,
            RemoteCallError(
                code: "review_unsafe_edit",
                message: "This selection would add a link, image, HTML, or broken formatting, so nothing was applied."))
        await review.accept()
        let partial = try #require(await api.calls(to: ConvexFunction.aiReviewAcceptHunks).first)
        #expect(partial.args["acceptedHunks"] == [1])
        #expect(partial.args["acceptedConflicts"] == [])
        #expect(partial.args["granularity"] == "word")
        #expect(partial.args["reviewed"] == reviewed)
        #expect(await api.calls(to: ConvexFunction.reviewAcceptHunks).isEmpty)
        #expect(review.errorMessage == "This selection would add a link, image, HTML, or broken formatting, so nothing was applied.")
    }

    @Test("a change that replaces the owner's own edit is accepted only when the owner picks it")
    func conflictsNeedAChoice() async throws {
        let (review, api, _) = try await reviewing(
            diffJSON("One 2. Three 4.", "One two. Three four.", word: "[1]", line: "[0]", hasConflicts: true))
        #expect(review.accepted == [0])
        #expect(!review.canAccept, "the server refuses the whole branch")

        review.perHunk = true
        review.toggle(1)
        await review.accept()
        let call = try #require(await api.calls(to: ConvexFunction.reviewAcceptHunks).first)
        #expect(call.args["acceptedHunks"] == [0, 1])
        #expect(call.args["acceptedConflicts"] == [1])
        #expect(await api.calls(to: ConvexFunction.reviewAcceptBranch).isEmpty)
    }

    @Test("without a word comparison the changes are lines, and unknown conflicts are all conflicts")
    func tooManyChanges() async throws {
        let (review, api, _) = try await reviewing(
            diffJSON("One 2.\\nSame.\\nThree 4.", "One two.\\nSame.\\nThree four.", word: "null", line: "null"))
        #expect(review.preview?.granularity == .line)
        #expect(review.accepted.isEmpty)

        review.perHunk = true
        review.toggle(1)
        await review.accept()
        let call = try #require(await api.calls(to: ConvexFunction.reviewAcceptHunks).first)
        #expect(call.args["granularity"] == "line")
        #expect(call.args["acceptedConflicts"] == [1])
    }

    @Test("suggestions that can't be merged can only be rejected")
    func notMergeable() async throws {
        let (review, api, _) = try await reviewing(diffJSON("One.", "One.", mergeable: false))
        await review.accept()
        #expect(await api.calls(to: ConvexFunction.reviewAcceptBranch).isEmpty)
        #expect(review.notices.count == 1)
        await review.reject()
        #expect(await api.calls(to: ConvexFunction.reviewRejectBranch).count == 1)
    }

    @Test("an open suggestion follows new writing; choices survive only while the changes are the same")
    func followsNewWriting() async throws {
        let (review, api, _) = try await reviewing(diffJSON("One 2. Three 4.", "One two. Three four."))
        review.perHunk = true
        review.toggle(0)

        await api.push(ConvexFunction.reviewGetBranchDiff, json: diffJSON("One 2. Three 4.", "One two. Three four.", updatedAt: 8))
        try await waitUntil { review.preview?.diff.reviewed.updatedAt == 8 }
        #expect(review.accepted == [1])

        await api.push(ConvexFunction.reviewGetBranchDiff, json: diffJSON("One 2. Three 4. Five 6.", "One two. Three four. Five six.", updatedAt: 9))
        try await waitUntil { review.preview?.diff.reviewed.updatedAt == 9 }
        #expect(review.accepted == [0, 1, 2], "an old index can name a different change")

        await api.push(ConvexFunction.reviewGetBranchDiff, json: diffJSON("One two.", "One two.", updatedAt: 10))
        try await waitUntil { review.preview?.diff.reviewed.updatedAt == 10 }
        #expect(review.canAccept, "with no changes left, accepting closes the suggestion")
    }

    @Test("a review that goes away without Done ends its live queries")
    func releasedReview() async throws {
        let (_, api, _) = try await reviewing(diffJSON("One 2.", "One two."))
        for _ in 0..<100 where await api.ended.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(await api.ended.sorted() == [ConvexFunction.reviewGetBranchDiff, ConvexFunction.reviewListOpenBranches].sorted())
    }

    @Test("a row of its own stays on its line in a draft with Windows line ends")
    func windowsLineEnds() throws {
        let diff = RemoteBranchDiff(
            branchMarkdown: "One.\r\nTwo new\r\nThree.", currentMarkdown: "One.\r\nTwo old\r\nThree.",
            conflictHunks: .init(word: [], line: []), hasConflicts: false, mergeable: true, isTooLong: false,
            reviewed: .init(branchHeadNodeId: "n2", headNodeId: "n1", updatedAt: 7))
        for granularity in [DiffGranularity.word, .line] {
            let preview = ReviewPreview(diff: diff, chosen: granularity)
            let row = preview.row(for: try #require(preview.hunks.first)).map(\.text).joined()
            #expect(!row.contains("One.") && !row.contains("Three.") && !row.hasSuffix("\r\n"), "\(row.debugDescription)")
        }
    }

    @Test("retry reloads open review branches after a load failure")
    func retryReloadsBranches() async throws {
        let api = ScriptedAPI()
        await api.fail(ConvexFunction.reviewListOpenBranches, RemoteCallError(code: "offline", message: "Offline"))
        let review = ReviewSurfaceModel()
        review.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { review.loadFailed }
        #expect(review.loadFailed)

        await api.respond(
            ConvexFunction.reviewListOpenBranches,
            json: #"[{"_id":"b1","reviewerUserId":"u1","reviewerName":"Ada","nodeCount":1,"updatedAt":5}]"#)
        review.retry()
        try await waitUntil { review.hasLoaded && !review.branches.isEmpty }
        #expect(!review.loadFailed)
        #expect(review.branches.map(\.id) == ["b1"])
    }

    @Test("retry reloads comments after a load failure")
    func retryReloadsComments() async throws {
        let api = ScriptedAPI()
        await api.fail(ConvexFunction.reviewListComments, RemoteCallError(code: "offline", message: "Offline"))
        let comments = CommentsModel()
        comments.follow(CloudDocumentContext(api: api, convexId: "doc1"))
        try await waitUntil { comments.loadFailed }
        #expect(comments.loadFailed)

        await api.respond(ConvexFunction.reviewListComments, json: commentsJSON)
        comments.retry()
        try await waitUntil { comments.hasLoaded && !comments.comments.isEmpty }
        #expect(!comments.loadFailed)
        #expect(comments.comments.count == 4)
    }
}
