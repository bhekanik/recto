import AppKit
import Foundation
import Testing
@testable import Recto

/// `lib/workspace/operations.test.ts`'s cases, on the Mac's pane tree.
@Suite("Pane layout")
struct PaneLayoutTests {
    private func shape(_ node: PaneLayout.Node) -> String {
        switch node {
        case .pane(let pane): pane.documentId ?? "-"
        case .split(_, let axis, let children):
            "\(axis == .columns ? "C" : "R")(\(children.map(shape).joined(separator: ",")))"
        }
    }

    @Test("a split clones the active document and focuses the new pane")
    func splitClones() {
        var layout = PaneLayout(documentId: "a")
        let first = layout.activePaneId
        let split = layout.split(.columns)
        #expect(split)
        #expect(shape(layout.root) == "C(a,a)")
        #expect(layout.activePaneId != first)
    }

    @Test("same-direction splits join the group; a different direction nests")
    func flattenAndNest() {
        var layout = PaneLayout(documentId: "a")
        layout.split(.columns)
        layout.setActiveDocument("b")
        layout.split(.columns)
        #expect(shape(layout.root) == "C(a,b,b)")
        layout.split(.rows)
        #expect(shape(layout.root) == "C(a,b,R(b,b))")
    }

    @Test("closing collapses a group of one and moves focus on")
    func closeCollapses() {
        var layout = PaneLayout(documentId: "a")
        layout.split(.columns)
        layout.setActiveDocument("b")
        layout.split(.rows)
        layout.closeActive()
        #expect(shape(layout.root) == "C(a,b)")
        #expect(layout.activePane?.documentId == "b")
        layout.closeActive()
        #expect(shape(layout.root) == "a")
    }

    @Test("closing the last pane leaves one empty pane, never none")
    func neverEmpty() {
        var layout = PaneLayout(documentId: "a")
        layout.closeActive()
        #expect(layout.panes.count == 1)
        #expect(layout.activePane?.documentId == nil)
    }

    @Test("focus cycles in tree order and wraps both ways")
    func focusCycles() {
        var layout = PaneLayout(documentId: "a")
        layout.split(.columns)
        layout.setActiveDocument("b")
        layout.split(.rows)
        layout.setActiveDocument("c")
        let ids = layout.panes.map(\.id)
        layout.focus(by: 1)
        #expect(layout.activePaneId == ids[0])
        layout.focus(by: -1)
        #expect(layout.activePaneId == ids[2])
    }

    @Test("the web's six-pane limit")
    func limit() {
        var layout = PaneLayout(documentId: "a")
        for _ in 0..<5 {
            let split = layout.split(.columns)
            #expect(split)
        }
        let overLimit = layout.split(.rows)
        #expect(!overLimit)
        #expect(layout.panes.count == PaneLayout.maxPanes)
    }
}

extension PaneLayoutTests {
    @Test("restore each pane for its account and resolve new local document IDs")
    func restorePanes() throws {
        let name = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        var layout = PaneLayout(documentId: "a")
        let first = layout.activePaneId
        layout.update(first, documentId: "a") {
            $0.mode = .vim
            $0.selection = NSRange(location: 6, length: 3)
            $0.scrollTop = 97
        }
        layout.split(.columns)
        #expect(layout.activePane?.selection == layout.panes.first?.selection)
        layout.update(layout.activePaneId, documentId: "a") { $0.mode = .preview }
        layout.openBeside("b")
        #expect(layout.activePane?.selection == nil)
        #expect(layout.activePane?.scrollTop == 0)
        #expect(layout.activePane?.mode == .preview)
        layout.reconcile(["a": "serverA", "b": nil])
        layout.save(owner: "one", defaults: defaults)
        #expect(PaneLayout.restore(owner: "two", defaults: defaults) == nil)
        var restored = try #require(PaneLayout.restore(owner: "one", defaults: defaults))
        #expect(restored == layout)
        restored.reconcile([:])
        #expect(restored.panes.allSatisfy { $0.documentId == nil })
        restored.reconcile(["new": "serverA"])
        #expect(restored.panes.map(\.documentId) == ["new", "new", nil])
        #expect(restored.panes.first?.scrollTop == 97)
        #expect(restored.panes.first?.mode == .vim)
    }

    @Test("the nearest pane wins even when it is not next in tree order")
    func spatial() {
        var layout = PaneLayout(documentId: "a")
        layout.openBeside("b")
        layout.split(.rows)
        let ids = layout.panes.map(\.id)
        let frames = [ids[0]: CGRect(x: 0, y: 0, width: 100, height: 200),
                      ids[1]: CGRect(x: 100, y: 0, width: 100, height: 100),
                      ids[2]: CGRect(x: 100, y: 100, width: 100, height: 100)]
        layout.focus(.left, frames: frames)
        #expect(layout.activePaneId == ids[0])
        layout.focus(.right, frames: frames)
        #expect(layout.activePaneId == ids[1])
        layout.focus(.down, frames: frames)
        #expect(layout.activePaneId == ids[2])
        layout.focus(.up, frames: frames)
        #expect(layout.activePaneId == ids[1])
        layout.focus(.left, frames: [:])
        layout.focus(.up, frames: frames)
        #expect(layout.activePaneId == ids[2])
        for _ in 0..<3 { layout.split(.rows) }
        let before = layout
        let success = layout.openBeside("c")
        #expect(!success)
        #expect(layout == before)
    }
}

extension PaneLayoutTests {
    @MainActor
    @Test("restore a selection safely after a remote edit and record later movements")
    func viewport() async {
        let view = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 600))
        view.string = "draft"
        var pane = PaneLayout.Pane(id: UUID(), documentId: "doc", selection: NSRange(location: 3, length: 20))
        let context = PaneContext(documents: PaneDocuments(), paneId: pane.id, isActive: true,
                                  activate: {}, commands: PaneCommands(), state: pane, update: { $0(&pane) })
        let viewport = PaneViewport()
        viewport.attach(view, context: context, reader: false)
        #expect(view.selectedRange() == NSRange(location: 3, length: 2))
        view.setSelectedRange(NSRange(location: 1, length: 0))
        NotificationCenter.default.post(name: NSTextView.didChangeSelectionNotification, object: view)
        await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
        #expect(pane.selection == NSRange(location: 1, length: 0))
        viewport.attach(nil, context: nil, reader: false)
        view.setSelectedRange(NSRange(location: 5, length: 0))
        NotificationCenter.default.post(name: NSTextView.didChangeSelectionNotification, object: view)
        await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
        #expect(pane.selection == NSRange(location: 1, length: 0))
    }
}
