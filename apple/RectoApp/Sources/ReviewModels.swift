import Foundation
import RectoSync

/// `review.listShares`: someone the owner shared this document with.
struct RemoteShare: Decodable, Equatable, Identifiable, Sendable {
    enum Role: String, Decodable, Sendable, CaseIterable {
        case suggester, commenter

        /// The share dialog's words.
        var label: String { self == .suggester ? "Suggest" : "Comment" }
        var hint: String { self == .suggester ? "Can comment and suggest edits" : "Can add comments" }
        var access: String { self == .suggester ? "Can suggest edits" : "Can comment" }
    }

    let id: String
    let granteeEmail: String
    let role: Role
    let createdAt: Double

    private enum CodingKeys: String, CodingKey {
        case id = "_id"
        case granteeEmail, role, createdAt
    }
}

/// What to say when the server refuses. Convex redacts plain errors in
/// production, so only one with a code carries words meant for the writer.
func refusalMessage(_ error: any Error, otherwise fallback: String) -> String {
    guard let refusal = error as? RemoteCallError, refusal.code != nil else { return fallback }
    return refusal.message
}

/// `review.listComments`.
struct RemoteComment: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let authorUserId: String
    let authorName: String
    let anchor: CommentAnchor
    let body: String
    let threadParentId: String?
    let resolved: Bool
    let createdAt: Double

    private enum CodingKeys: String, CodingKey {
        case id = "_id"
        case authorUserId, authorName, anchor, body, threadParentId, resolved, createdAt
    }
}

/// `review.listOpenBranches`: a reviewer's (or the AI's) suggested edits.
struct RemoteBranch: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let reviewerName: String
    let nodeCount: Double
    let updatedAt: Double

    private enum CodingKeys: String, CodingKey {
        case id = "_id"
        case reviewerName, nodeCount, updatedAt
    }
}

/// `review.getBranchDiff`.
struct RemoteBranchDiff: Decodable, Equatable, Sendable {
    let branchMarkdown: String
    let currentMarkdown: String
}
