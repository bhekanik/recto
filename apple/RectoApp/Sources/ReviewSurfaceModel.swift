import Foundation
import Observation
import RectoHistory
import RectoSync

/// The changes on screen for one version of a suggestion. Accepting reads only
/// this, so it can name no change and no version the owner did not see.
struct ReviewPreview: Equatable, Sendable {
    let diff: RemoteBranchDiff
    /// Lines when there are too many changes to compare word by word.
    let granularity: DiffGranularity
    let runs: [DiffRun]
    let hunks: [DiffHunk]
    /// Changes the owner has to choose, because they replace text the owner also edited.
    let conflicts: Set<Int>

    init(diff: RemoteBranchDiff, chosen: DiffGranularity) {
        self.diff = diff
        func compare(_ granularity: DiffGranularity) -> [DiffRun]? {
            previewRuns(current: diff.currentMarkdown, merged: diff.branchMarkdown, granularity: granularity)
        }
        let words = chosen == .word && diff.conflictHunks.word != nil ? compare(.word) : nil
        granularity = words == nil ? .line : .word
        runs = words ?? compare(.line) ?? []
        hunks = groupHunks(runs)
        let marked = granularity == .word ? diff.conflictHunks.word : diff.conflictHunks.line
        conflicts = Set(marked ?? hunks.map(\.index))
    }

    var wordsUnavailable: Bool { diff.conflictHunks.word == nil }
    var needsChoices: Bool { diff.hasConflicts || !conflicts.isEmpty }

    /// One change as a row of its own: by word, with the text on its line
    /// before and after it, so the owner can tell where it belongs.
    func row(for hunk: DiffHunk) -> [DiffRun] {
        var row = hunk.runIndices.map { runs[$0] }
        guard let first = hunk.runIndices.first, let last = hunk.runIndices.last else { return row }
        guard granularity == .word else {
            while row[row.count - 1].text.last.map(Self.endsLine) == true { row[row.count - 1].text.removeLast() }
            return row
        }
        let length = 40
        if first > 0 {
            let line = runs[first - 1].text.split(omittingEmptySubsequences: false, whereSeparator: Self.endsLine).last ?? ""
            row.insert(DiffRun(type: .same, text: (line.count > length ? "…" : "") + line.suffix(length).drop(while: \.isWhitespace)), at: 0)
        }
        if last + 1 < runs.count {
            let line = runs[last + 1].text.split(omittingEmptySubsequences: false, whereSeparator: Self.endsLine).first ?? ""
            row.append(DiffRun(type: .same, text: line.prefix(length) + (line.count > length ? "…" : "")))
        }
        return row
    }

    /// Swift reads a Windows line end as one character.
    private static func endsLine(_ character: Character) -> Bool {
        character == "\n" || character == "\r\n"
    }
}

/// The web's review surface without the view: open suggestion branches, the
/// diff of the one being read, and accepting all of it, some of it, or none.
@MainActor
@Observable
final class ReviewSurfaceModel {
    private(set) var branches: [RemoteBranch] = []
    private(set) var hasLoaded = false
    private(set) var loadFailed = false
    private(set) var selectedId: String?
    private(set) var preview: ReviewPreview?
    private(set) var isPending = false
    /// Review each change on its own; off accepts the branch whole.
    var perHunk = false
    /// Hunk indices to accept: to begin with, every change without a conflict.
    var accepted: Set<Int> = []
    var errorMessage: String?
    var granularity: DiffGranularity = .word {
        didSet { if granularity != oldValue, let diff { compare(diff) } }
    }

    @ObservationIgnored private var cloud: CloudDocumentContext?
    @ObservationIgnored private var subscription: Task<Void, Never>?
    @ObservationIgnored private var diffSubscription: Task<Void, Never>?
    @ObservationIgnored private var comparison: Task<Void, Never>?
    @ObservationIgnored private var diff: RemoteBranchDiff?

    isolated deinit {
        subscription?.cancel()
        diffSubscription?.cancel()
        comparison?.cancel()
    }

    func follow(_ cloud: CloudDocumentContext?) {
        stop()
        self.cloud = cloud
        branches = []
        guard let cloud, let convexId = cloud.convexId else {
            hasLoaded = true
            return
        }
        hasLoaded = false
        loadFailed = false
        subscription = Task { [weak self] in
            let stream: AsyncThrowingStream<[RemoteBranch], any Error> =
                await cloud.api.subscribe(ConvexFunction.reviewListOpenBranches, args: ["documentId": .string(convexId)])
            do {
                for try await list in stream {
                    guard !Task.isCancelled else { return }
                    self?.show(list)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.loadFailed = true
            }
        }
    }

    func retry() {
        follow(cloud)
    }

    func stop() {
        subscription?.cancel()
        subscription = nil
        deselect()
    }

    private func show(_ list: [RemoteBranch]) {
        branches = list
        hasLoaded = true
        if let selectedId, !list.contains(where: { $0.id == selectedId }) { deselect() }
    }

    /// Follows the suggestion while it is open: the reviewer and the owner can
    /// both still write, and accepting an older version is refused.
    func select(_ branch: RemoteBranch) {
        guard selectedId != branch.id, let cloud, let convexId = cloud.convexId else { return }
        deselect()
        selectedId = branch.id
        diffSubscription = Task { [weak self] in
            let stream: AsyncThrowingStream<RemoteBranchDiff, any Error> = await cloud.api.subscribe(
                ConvexFunction.reviewGetBranchDiff,
                args: ["documentId": .string(convexId), "branchId": .string(branch.id)])
            do {
                for try await diff in stream {
                    guard !Task.isCancelled else { return }
                    self?.compare(diff)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.deselect()
                self?.report(error)
            }
        }
    }

    private func deselect() {
        diffSubscription?.cancel()
        diffSubscription = nil
        comparison?.cancel()
        comparison = nil
        selectedId = nil
        diff = nil
        preview = nil
        perHunk = false
        accepted = []
    }

    private func compare(_ diff: RemoteBranchDiff) {
        self.diff = diff
        comparison?.cancel()
        comparison = Task { [weak self, granularity] in
            let next = await Task.detached { ReviewPreview(diff: diff, chosen: granularity) }.value
            guard !Task.isCancelled, let self else { return }
            // A newer version with the same changes keeps the owner's choices.
            if next.runs != preview?.runs || next.conflicts != preview?.conflicts {
                accepted = Set(next.hunks.map(\.index)).subtracting(next.conflicts)
            }
            preview = next
        }
    }

    func toggle(_ hunk: Int) {
        if accepted.contains(hunk) { accepted.remove(hunk) } else { accepted.insert(hunk) }
    }

    var canAccept: Bool {
        guard !isPending, let diff = preview?.diff, let hunks = preview?.hunks, diff.mergeable else { return false }
        return perHunk && !hunks.isEmpty ? !accepted.isEmpty : !diff.hasConflicts
    }

    private var selectedBranchIsAI: Bool {
        guard let selectedId else { return false }
        return branches.first { $0.id == selectedId }?.isAIReview == true
    }

    /// The web's accept: the whole branch, unless reviewing each change with
    /// some left out or in conflict, in which case only the accepted ones merge.
    func accept() async {
        guard canAccept, let preview else { return }
        let isAI = selectedBranchIsAI
        if !perHunk || (accepted.count == preview.hunks.count && !preview.diff.hasConflicts) {
            await call(
                isAI ? ConvexFunction.aiReviewAcceptBranch : ConvexFunction.reviewAcceptBranch,
                ["reviewed": preview.diff.reviewed.argument],
                isAction: isAI)
        } else {
            await call(
                isAI ? ConvexFunction.aiReviewAcceptHunks : ConvexFunction.reviewAcceptHunks,
                [
                    "granularity": .string(preview.granularity.rawValue),
                    "acceptedHunks": Self.indices(accepted),
                    "acceptedConflicts": Self.indices(accepted.intersection(preview.conflicts)),
                    "reviewed": preview.diff.reviewed.argument,
                ],
                isAction: isAI)
        }
    }

    func reject() async {
        await call(ConvexFunction.reviewRejectBranch, [:])
    }

    private static func indices(_ hunks: Set<Int>) -> ConvexValue {
        .array(hunks.sorted().map { .number(Double($0)) })
    }

    private func call(_ name: String, _ args: [String: ConvexValue], isAction: Bool = false) async {
        guard !isPending, let cloud, let convexId = cloud.convexId, let branchId = selectedId else { return }
        isPending = true
        defer { isPending = false }
        let branch: [String: ConvexValue] = ["documentId": .string(convexId), "branchId": .string(branchId)]
        let payload = args.merging(branch) { $1 }
        do {
            if isAction {
                let _: ConvexVoid = try await cloud.api.action(name, args: payload)
            } else {
                let _: ConvexVoid = try await cloud.api.mutation(name, args: payload)
            }
            if selectedId == branchId { deselect() }
        } catch {
            report(error)
        }
    }

    private func report(_ error: any Error) {
        errorMessage = refusalMessage(
            error, otherwise: "That didn’t go through. Check that you’re online, then try again.")
    }

    /// What the owner should know before choosing, in the web's words.
    var notices: [String] {
        guard let preview else { return [] }
        guard preview.diff.mergeable else {
            return [
                preview.diff.isTooLong
                    ? "The draft has changed too many times since these suggestions were written, so they can’t be merged. Reject them and ask for a new review."
                    : "The version these suggestions were written on is missing from this draft’s history, so they can’t be merged safely. Reject them and ask for a new review."
            ]
        }
        var notices: [String] = []
        if preview.wordsUnavailable, granularity == .word {
            notices.append("There are too many changes to compare word by word, so this shows whole lines.")
        }
        if let conflicts = conflictNotice(preview) { notices.append(conflicts) }
        return notices
    }

    private func conflictNotice(_ preview: ReviewPreview) -> String? {
        let count = preview.conflicts.count
        let isOne = count == 1
        guard preview.diff.hasConflicts else {
            guard perHunk, count > 0 else { return nil }
            return isOne
                ? "1 change needs your choice. Your version stays unless you accept the change."
                : "\(count) changes need your choice. Your version stays unless you accept them."
        }
        guard count > 0 else {
            return perHunk ? nil : "These suggestions touch text you also edited. Review each change to accept them."
        }
        let summary = isOne ? "1 change replaces text you also edited." : "\(count) changes replace text you also edited."
        return perHunk
            ? "\(summary) Your version stays unless you accept \(isOne ? "the change" : "them")."
            : "\(summary) Review each change to choose which version to keep."
    }
}
