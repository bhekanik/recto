import AppKit
import Observation
import RectoHistory
import RectoSync

/// The two views of the history panel, the web's `HistoryView`.
enum HistoryView: String {
    case tree
    case versions
}

/// What the history panel shows for one synced document: the undo tree from
/// the local node store, the server's tagged versions, and a preview or a
/// two-way compare.
@MainActor
@Observable
final class DocumentHistoryModel {
    struct Row: Equatable, Identifiable {
        let node: DocNode
        let depth: Int
        var id: String { node.nodeId }
    }

    private(set) var rows: [Row] = []
    private(set) var versions: [RemoteVersion] = []
    /// The text of the row under the pointer.
    private(set) var preview: String?
    private(set) var previewError: String?
    private(set) var suggestionId: String?
    private(set) var suggestionText: String?
    enum SuggestionStatus { case checking, open, settled, unavailable }

    private struct Branch: Decodable, Sendable { let headNodeId: String }
    @ObservationIgnored private var branchesTask: Task<Void, Never>?
    private var openBranches: [Branch]?
    private var branchCheckFailed = false

    var suggestionStatus: SuggestionStatus {
        guard !branchCheckFailed else { return .unavailable }
        guard let suggestionId, let openBranches else { return .checking }
        if openBranches.isEmpty { return .settled }
        let nodes = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.node) })
        var missingHead = false
        for branch in openBranches {
            guard var node = nodes[branch.headNodeId] else {
                missingHead = true
                continue
            }
            let origin = node.origin
            guard isSuggestionOrigin(origin) else { continue }
            while node.origin == origin {
                if node.nodeId == suggestionId { return .open }
                guard let parent = node.parentNodeId.flatMap({ nodes[$0] }) else { break }
                node = parent
            }
        }
        return missingHead ? .unavailable : .settled
    }

    func checkBranches() {
        branchesTask?.cancel()
        openBranches = nil
        branchCheckFailed = false
        guard let cloud, let id = cloud.convexId else {
            branchCheckFailed = true
            return
        }
        branchesTask = Task { [weak self] in
            let stream: AsyncThrowingStream<[Branch], any Error> =
                await cloud.api.subscribe(ConvexFunction.reviewListOpenBranches, args: ["documentId": .string(id)])
            do {
                for try await branches in stream {
                    guard !Task.isCancelled else { return }
                    await self?.reloadNodes()
                    guard !Task.isCancelled else { return }
                    self?.openBranches = branches
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.branchCheckFailed = true
            }
        }
    }

    /// Up to two nodes picked for compare; two make a diff.
    private(set) var compareSelection: [String] = []
    private(set) var compareTexts: (a: String, b: String)?
    var errorMessage: String?

    @ObservationIgnored private let document: CloudDocumentModel
    @ObservationIgnored private var cloud: CloudDocumentContext?
    @ObservationIgnored private var versionsTask: Task<Void, Never>?

    init(document: CloudDocumentModel) {
        self.document = document
    }

    var currentNodeId: String { document.state.head }

    func versions(at nodeId: String) -> [RemoteVersion] {
        versions.filter { $0.nodeId == nodeId }
    }

    func reloadNodes() async {
        rows = Self.flatten(await document.historyNodes())
    }

    /// Follow `versions.list` while the panel is up; the document needs its
    /// server id first.
    func followVersions(_ cloud: CloudDocumentContext?) {
        self.cloud = cloud
        if suggestionId != nil { checkBranches() }
        versionsTask?.cancel()
        guard let cloud, let convexId = cloud.convexId else {
            versions = []
            return
        }
        versionsTask = Task { [weak self] in
            let stream: AsyncThrowingStream<[RemoteVersion], any Error> =
                await cloud.api.subscribe(ConvexFunction.versionsList, args: ["documentId": .string(convexId)])
            do {
                for try await list in stream { self?.versions = list }
            } catch {
                self?.errorMessage = writerMessage(
                    error, otherwise: "Recto couldn’t load the saved versions. Check that you’re online, then open History again.")
            }
        }
    }

    func stop() {
        branchesTask?.cancel()
        versionsTask?.cancel()
        versionsTask = nil
    }

    func showPreview(of nodeId: String?) async {
        guard let nodeId else {
            preview = nil
            previewError = nil
            return
        }
        do {
            preview = try await document.markdown(at: nodeId)
            previewError = nil
        } catch {
            preview = nil
            previewError = Self.unreadable(error)
        }
    }

    private static func unreadable(_ error: any Error) -> String {
        writerMessage(error, otherwise: "Recto can’t read this version. Your current text hasn’t changed.")
    }

    func navigate(to nodeId: String) async {
        let wasShown = suggestionId == nodeId
        hideSuggestion()
        if let row = rows.first(where: { $0.id == nodeId }), isSuggestionOrigin(row.node.origin) {
            if !wasShown { await showSuggestion(nodeId) }
            return
        }
        await document.navigate(to: nodeId)
        await reloadNodes()
    }

    private func hideSuggestion() {
        branchesTask?.cancel()
        branchesTask = nil
        suggestionId = nil
        suggestionText = nil
    }

    private func showSuggestion(_ nodeId: String) async {
        suggestionId = nodeId
        checkBranches()
        do {
            let text = try await document.markdown(at: nodeId)
            if suggestionId == nodeId { suggestionText = text }
        } catch {
            guard suggestionId == nodeId else { return }
            hideSuggestion()
            errorMessage = Self.unreadable(error)
        }
    }

    func restore(_ nodeId: String) async {
        await document.restore(nodeId)
        await reloadNodes()
    }

    /// The web's `setCompareSelection`: toggle, keep the last two.
    func toggleCompare(_ nodeId: String) async {
        hideSuggestion()
        if let index = compareSelection.firstIndex(of: nodeId) {
            compareSelection.remove(at: index)
        } else {
            compareSelection = Array((compareSelection + [nodeId]).suffix(2))
        }
        let selection = compareSelection
        guard selection.count == 2 else {
            compareTexts = nil
            return
        }
        do {
            compareTexts = (
                try await document.markdown(at: selection[0]), try await document.markdown(at: selection[1]))
        } catch {
            compareTexts = nil
            errorMessage = Self.unreadable(error)
        }
    }

    /// Tag the current node on the server. The node must be there before a
    /// version can point at it (`versions.create` refuses an unknown node), so
    /// this Mac's edits are pushed first.
    @discardableResult
    func tagCurrent(label: String) async -> Bool {
        guard let cloud, let convexId = cloud.convexId else {
            errorMessage = "This document hasn’t synced yet. Save a version once it has."
            return false
        }
        guard await cloud.syncForExport() else {
            errorMessage = "Some changes haven't synced yet. Try again once they have."
            return false
        }
        do {
            let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.versionsCreate, args: [
                "documentId": .string(convexId), "nodeId": .string(document.state.head),
                "label": .string(label), "kind": "manual",
            ])
            return true
        } catch {
            errorMessage = refusalMessage(
                error, otherwise: "The version wasn’t saved. Check that you’re online, then try again.")
            return false
        }
    }

    func rename(_ version: RemoteVersion, to label: String) async {
        await versionMutation(ConvexFunction.versionsRename, version, extra: ["label": .string(label)])
    }

    func remove(_ version: RemoteVersion) async {
        await versionMutation(ConvexFunction.versionsRemove, version)
    }

    private func versionMutation(_ name: String, _ version: RemoteVersion, extra: [String: ConvexValue] = [:]) async {
        guard let cloud, let convexId = cloud.convexId else { return }
        do {
            let _: ConvexVoid = try await cloud.api.mutation(
                name, args: ["documentId": .string(convexId), "versionId": .string(version.id)].merging(extra) { $1 })
        } catch {
            errorMessage = refusalMessage(
                error, otherwise: "The version didn’t change. Check that you’re online, then try again.")
        }
    }

    /// The web's `flattenTree`: children oldest first; the first child keeps its
    /// parent's column and later branches step right.
    static func flatten(_ nodes: [DocNode]) -> [Row] {
        let known = Set(nodes.map(\.nodeId))
        var children: [String: [DocNode]] = [:]
        var roots: [Row] = []
        var starts = 0
        for node in nodes.sorted(by: { $0.createdAt < $1.createdAt }) {
            if let parentId = node.parentNodeId {
                if known.contains(parentId) {
                    children[parentId, default: []].append(node)
                } else {
                    roots.append(Row(node: node, depth: 0))
                }
            } else {
                roots.append(Row(node: node, depth: starts))
                starts += 1
            }
        }
        var rows: [Row] = []
        var waiting = Array(roots.reversed())
        while let row = waiting.popLast() {
            rows.append(row)
            let next = children.removeValue(forKey: row.id) ?? []
            for (index, child) in next.enumerated().reversed() {
                waiting.append(Row(node: child, depth: index == 0 ? row.depth : row.depth + 1))
            }
        }
        return rows
    }
}

/// A one-line question with a default answer, as the web's `window.prompt`.
@MainActor
enum TextPrompt {
    static func ask(_ title: String, defaultValue: String, confirm: String = "OK") -> String? {
        let alert = NSAlert()
        alert.messageText = title
        let field = NSTextField(string: defaultValue)
        field.frame = NSRect(x: 0, y: 0, width: 280, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: confirm)
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return field.stringValue
    }

    static func askVersionName() -> String? {
        ask(
            "Save a version", defaultValue: "Version \(Date().formatted(date: .abbreviated, time: .shortened))",
            confirm: "Save version")
    }
}
