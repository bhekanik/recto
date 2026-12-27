import Foundation
import RectoEditor

struct PaneLayout: Equatable, Codable {
    /// The web's `MAX_OPEN_PANES`.
    static let maxPanes = 6

    enum Axis: Equatable, Codable {
        /// `split-v`: side by side, the new pane to the right.
        case columns
        /// `split-h`: stacked, the new pane below.
        case rows
    }

    struct Pane: Equatable, Codable, Identifiable {
        let id: UUID
        var documentId: String?
        var mode: Presentation?
        var selection: NSRange?
        var scrollTop: CGFloat = 0
        var serverId: String?
    }

    indirect enum Node: Equatable, Codable {
        case pane(Pane)
        case split(id: UUID, axis: Axis, children: [Node])

        var leaves: [Pane] {
            switch self {
            case .pane(let pane): [pane]
            case .split(_, _, let children): children.flatMap(\.leaves)
            }
        }
    }

    private(set) var root: Node
    private(set) var activePaneId: UUID

    init(documentId: String? = nil) {
        let pane = Pane(id: UUID(), documentId: documentId)
        root = .pane(pane)
        activePaneId = pane.id
    }

    var panes: [Pane] { root.leaves }
    var activePane: Pane? { panes.first { $0.id == activePaneId } }

    /// Opening a document from the library or the palette puts it in the
    /// active pane, as the web's switcher does.
    mutating func setActiveDocument(_ documentId: String?) {
        root = Self.map(root) { pane in
            guard pane.id == activePaneId, pane.documentId != documentId else { return pane }
            return Pane(id: pane.id, documentId: documentId, mode: pane.mode)
        }
    }

    mutating func activate(_ paneId: UUID) {
        if panes.contains(where: { $0.id == paneId }) { activePaneId = paneId }
    }

    /// `splitPane` then focus the new pane. `false` at the pane limit.
    @discardableResult
    mutating func split(_ axis: Axis) -> Bool {
        guard panes.count < Self.maxPanes, let active = activePane else { return false }
        let inserted = Pane(id: UUID(), documentId: active.documentId, mode: active.mode,
                            selection: active.selection, scrollTop: active.scrollTop, serverId: active.serverId)
        root = Self.insert(inserted, after: active.id, axis: axis, in: root)
        activePaneId = inserted.id
        return true
    }

    /// `closePane` on the active pane; focus moves to the next pane.
    mutating func closeActive() {
        let leaves = panes
        guard leaves.count > 1 else {
            // The last pane empties rather than disappearing.
            self = PaneLayout()
            return
        }
        let index = leaves.firstIndex { $0.id == activePaneId } ?? 0
        root = Self.collapse(Self.remove(activePaneId, from: root) ?? root)
        let remaining = panes
        activePaneId = remaining[min(index, remaining.count - 1)].id
    }

    /// `nextPaneId` / `prevPaneId`: tree order, wrapping.
    mutating func focus(by step: Int) {
        let leaves = panes
        guard !leaves.isEmpty else { return }
        let index = leaves.firstIndex { $0.id == activePaneId } ?? 0
        activePaneId = leaves[((index + step) % leaves.count + leaves.count) % leaves.count].id
    }

    enum Direction: String, CaseIterable {
        case left, right, up, down
    }

    mutating func focus(_ direction: Direction, frames: [UUID: CGRect]) {
        var best: (id: UUID, distance: CGFloat)?
        if let origin = frames[activePaneId] {
            for pane in panes where pane.id != activePaneId {
                guard let frame = frames[pane.id] else { continue }
                let dx = frame.midX - origin.midX
                let dy = frame.midY - origin.midY
                let along = switch direction {
                case .left: -dx
                case .right: dx
                case .up: -dy
                case .down: dy
                }
                let across = direction == .left || direction == .right ? dy : dx
                let distance = dx * dx + dy * dy
                if along > 1, along >= abs(across), distance < (best?.distance ?? .infinity) {
                    best = (pane.id, distance)
                }
            }
        }
        if let best { activate(best.id) }
        else { focus(by: direction == .right || direction == .down ? 1 : -1) }
    }

    @discardableResult
    mutating func openBeside(_ documentId: String) -> Bool {
        guard split(.columns) else { return false }
        setActiveDocument(documentId)
        return true
    }

    mutating func update(_ id: UUID, documentId: String, change: (inout Pane) -> Void) {
        root = Self.map(root) { pane in
            var updated = pane
            if pane.id == id, pane.documentId == documentId { change(&updated) }
            return updated
        }
    }

    mutating func reconcile(_ documents: [String: String?]) {
        root = Self.map(root) { pane in
            var resolved = pane
            if let local = pane.documentId, let server = documents[local] {
                resolved.serverId = server ?? pane.serverId
            } else if let server = pane.serverId {
                resolved.documentId = documents.first { $0.value == server }?.key
            } else if pane.documentId != nil {
                resolved = Pane(id: pane.id, documentId: nil, mode: pane.mode)
            }
            return resolved
        }
    }

    func save(owner: String, defaults: UserDefaults = .standard) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults.set(data, forKey: "workspace.v1.\(owner)")
    }

    static func restore(owner: String, defaults: UserDefaults = .standard) -> Self? {
        guard let data = defaults.data(forKey: "workspace.v1.\(owner)"),
              let layout = try? JSONDecoder().decode(Self.self, from: data),
              layout.panes.count <= maxPanes, layout.activePane != nil else { return nil }
        var ids = Set<UUID>()
        func valid(_ node: Node) -> Bool {
            switch node {
            case .pane(let pane):
                return ids.insert(pane.id).inserted && pane.scrollTop.isFinite
            case .split(let id, _, let children):
                return ids.insert(id).inserted && children.count > 1 && children.allSatisfy(valid)
            }
        }
        return valid(layout.root) ? layout : nil
    }

    // MARK: - Tree edits

    private static func map(_ node: Node, _ transform: (Pane) -> Pane) -> Node {
        switch node {
        case .pane(let pane): .pane(transform(pane))
        case .split(let id, let axis, let children): .split(id: id, axis: axis, children: children.map { map($0, transform) })
        }
    }

    private static func insert(_ inserted: Pane, after target: UUID, axis: Axis, in node: Node) -> Node {
        switch node {
        case .pane(let pane) where pane.id == target:
            return .split(id: UUID(), axis: axis, children: [.pane(pane), .pane(inserted)])
        case .pane:
            return node
        case .split(let id, let splitAxis, let children):
            // Same direction: join this group next to the target.
            if splitAxis == axis, let index = children.firstIndex(where: {
                if case .pane(let pane) = $0 { return pane.id == target }
                return false
            }) {
                var joined = children
                joined.insert(.pane(inserted), at: index + 1)
                return .split(id: id, axis: splitAxis, children: joined)
            }
            return .split(id: id, axis: splitAxis, children: children.map { insert(inserted, after: target, axis: axis, in: $0) })
        }
    }

    private static func remove(_ paneId: UUID, from node: Node) -> Node? {
        switch node {
        case .pane(let pane):
            return pane.id == paneId ? nil : node
        case .split(let id, let axis, let children):
            let kept = children.compactMap { remove(paneId, from: $0) }
            return kept.isEmpty ? nil : .split(id: id, axis: axis, children: kept)
        }
    }

    /// A group of one is its child; a child group in its parent's direction
    /// joins the parent.
    private static func collapse(_ node: Node) -> Node {
        guard case .split(let id, let axis, let children) = node else { return node }
        let collapsed = children.map(collapse).flatMap { child -> [Node] in
            if case .split(_, let childAxis, let grandchildren) = child, childAxis == axis { return grandchildren }
            return [child]
        }
        return collapsed.count == 1 ? collapsed[0] : .split(id: id, axis: axis, children: collapsed)
    }
}
