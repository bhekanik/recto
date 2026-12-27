import SwiftUI

/// What the library window's panes can be asked to do, from the palette, the
/// menus or a pane's own keyboard.
struct PaneCommands {
    var split: (PaneLayout.Axis) -> Void = { _ in }
    var close: () -> Void = {}
    var directional: (PaneLayout.Direction) -> Void = { _ in }
    var focus: (Int) -> Void = { _ in }
}

/// What one pane's document view needs from its window.
struct PaneContext {
    let documents: PaneDocuments
    let paneId: UUID
    let isActive: Bool
    /// The writer moved into this pane (a click, the caret).
    let activate: () -> Void
    let commands: PaneCommands
    var state: PaneLayout.Pane?
    var update: ((inout PaneLayout.Pane) -> Void) -> Void = { _ in }
    /// Open another synced document (by server id) in the active pane, at a
    /// UTF-16 offset: a related passage's citation.
    var openDocument: (String, Int) -> Void = { _, _ in }
    /// Where to put the caret once this pane's document opens, then forget it.
    var pendingJump: Int? = nil
    var clearJump: () -> Void = {}
    /// The caret a `recto://` link carried from the web, for this pane's
    /// document; placed once the text is there, then forgotten.
    var pendingCaret: DocumentLink.Caret? = nil
    var clearCaret: () -> Void = {}
    /// Give this pane's text the keyboard once it is on screen, then report
    /// back so a later document mounting here does not take it again.
    var wantsKeyboard = false
    var stillWantsKeyboard: () -> Bool = { true }
    var tookKeyboard: () -> Void = {}
}

/// The pane tree as nested split views, the web's `render-pane-node`. The
/// dividers are the system's, so panes resize by dragging.
struct PaneTreeView<Leaf: View>: View {
    let node: PaneLayout.Node
    @ViewBuilder let leaf: (PaneLayout.Pane) -> Leaf

    var body: some View {
        switch node {
        case .pane(let pane):
            leaf(pane)
        case .split(let id, let axis, let children):
            if axis == .columns {
                HSplitView { branches(children, id: id) }
            } else {
                VSplitView { branches(children, id: id) }
            }
        }
    }

    private func branches(_ children: [PaneLayout.Node], id: UUID) -> some View {
        ForEach(children, id: \.key) { child in
            PaneTreeView(node: child, leaf: leaf)
                .background(SplitPersistence(id: id))
        }
    }
}

extension PaneLayout.Node {
    /// Stable identity across edits, the web's `paneKey`.
    var key: UUID {
        switch self {
        case .pane(let pane): pane.id
        case .split(let id, _, _): id
        }
    }
}

private struct SplitPersistence: NSViewRepresentable {
    let id: UUID

    func makeNSView(context: Context) -> Probe { Probe() }

    func updateNSView(_ view: Probe, context: Context) {
        view.name = "Recto.split.\(id)"
        view.connect()
    }

    final class Probe: NSView {
        var name = ""

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            connect()
        }

        func connect() {
            var ancestor = superview
            while let view = ancestor {
                if let split = view as? NSSplitView {
                    if split.autosaveName != name { split.autosaveName = name }
                    return
                }
                ancestor = view.superview
            }
        }
    }
}

@MainActor
final class PaneViewport: NSObject {
    private weak var text: NSTextView?
    private var context: PaneContext?
    private var capturePending = false

    func attach(_ view: NSTextView?, context: PaneContext?, reader: Bool) {
        NotificationCenter.default.removeObserver(self)
        self.context = nil
        text = view
        guard let view, let context, let pane = context.state, !reader else { return }
        if context.pendingCaret == nil, context.pendingJump == nil {
            if let selection = pane.selection {
                let count = view.string.utf16.count
                let start = min(max(0, selection.location), count)
                view.setSelectedRange(NSRange(location: start, length: min(max(0, selection.length), count - start)))
            }
            if let clip = view.enclosingScrollView?.contentView, pane.scrollTop > 0 {
                view.layoutSubtreeIfNeeded()
                var bounds = clip.bounds
                bounds.origin.y = pane.scrollTop
                clip.scroll(to: clip.constrainBoundsRect(bounds).origin)
            }
        }
        self.context = context
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(capture), name: NSTextView.didChangeSelectionNotification, object: view)
        if let clip = view.enclosingScrollView?.contentView {
            clip.postsBoundsChangedNotifications = true
            center.addObserver(self, selector: #selector(capture), name: NSView.boundsDidChangeNotification, object: clip)
        }
    }

    @objc private func capture() {
        guard !capturePending else { return }
        capturePending = true
        DispatchQueue.main.async { [weak self] in
            self?.capturePending = false
            self?.saveViewport()
        }
    }

    private func saveViewport() {
        guard let text else { return }
        let selection = text.selectedRange()
        let scrollTop = max(0, text.enclosingScrollView?.contentView.bounds.minY ?? 0)
        context?.update {
            $0.selection = selection
            $0.scrollTop = scrollTop
        }
    }
}
