import AppKit
import RectoCore
import RectoEditor
import RectoHistory
@testable import RectoStore
import SwiftUI
import Testing
@testable import Recto

@Suite("Typing right after Undo", .serialized)
@MainActor
struct UndoTypingTests {
    private struct World {
        let store: RectoStore
        let registry: DocumentSessionRegistry
        let model: CloudDocumentModel
    }

    private func open(_ versions: [String]) async throws -> World {
        _ = NSApplication.shared
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "undo-test")
        let document = try await library.createDocument(title: "Undo")
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "undo-test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        for version in versions {
            type(version, in: model, structural: true)
            await model.save()
        }
        return World(store: store, registry: registry, model: model)
    }

    private func type(
        _ text: String, in model: CloudDocumentModel, from source: RectoTextStorage? = nil, structural: Bool = false
    ) {
        let source = source ?? model.storage
        source.markdown = text
        #expect(model.accept(RectoEditorEdit(markdown: text, structural: structural), from: source))
    }

    private func press(_ keys: String, in model: CloudDocumentModel, from source: RectoTextStorage? = nil) {
        for key in keys { type((source ?? model.storage).markdown + String(key), in: model, from: source) }
    }

    private func history(of model: CloudDocumentModel) async throws -> [String] {
        var texts: [String] = []
        for node in await model.historyNodes() { texts.append(try await model.markdown(at: node.nodeId)) }
        return texts
    }

    @Test("a key held down right after Undo lands on the undone text, in both panes, as its own step", arguments: [false, true])
    func keysAfterUndo(fromMirror: Bool) async throws {
        let model = try await open(["Alpha.", "Alpha. Undone1"]).model
        let mirror = model.makeMirror()
        _ = model.performHistory(.undo)
        press("qqq", in: model, from: fromMirror ? mirror : nil)
        #expect(model.storage.markdown == "Alpha. Undone1qqq")
        await model.save()

        #expect(model.storage.markdown == "Alpha.qqq")
        #expect(mirror.markdown == "Alpha.qqq")
        #expect(model.state.markdown == "Alpha.qqq")
        #expect(model.editError == nil)
        #expect(try await history(of: model).contains("Alpha. Undone1"))
        await model.undo()
        #expect(model.storage.markdown == "Alpha.")
        await model.close()
    }

    @Test("a key right after Redo lands on the redone text")
    func keyAfterRedo() async throws {
        let model = try await open(["Alpha.", "Alpha. More"]).model
        await model.undo()
        _ = model.performHistory(.redo)
        press("q", in: model)
        await model.save()
        #expect(model.storage.markdown == "Alpha. Moreq")
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("keys on both sides of the undone words keep their places, and an emoji stays whole")
    func keysAroundTheUndoneWords() async throws {
        let model = try await open(["A 🎩 c d.", "A 🎩 new c d."]).model
        _ = model.performHistory(.undo)
        type("A 🎪🎩 new c d.", in: model)
        type("A 🎪🎩 new c d. End", in: model)
        await model.save()
        #expect(model.storage.markdown == "A 🎪🎩 c d. End")
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("typing inside the words that Undo removes keeps the text and says so")
    func keyInsideTheUndoneWords() async throws {
        let model = try await open(["Alpha gamma.", "Alpha new words gamma."]).model
        _ = model.performHistory(.undo)
        type("Alpha neXw words gamma.", in: model)
        type("Alpha neXYw words gamma.", in: model)
        await model.save()
        #expect(model.storage.markdown == "Alpha neXYw words gamma.")
        #expect(model.state.markdown == "Alpha neXYw words gamma.")
        #expect(model.editError?.contains("Undo") == true)
        #expect(try await history(of: model).contains("Alpha new words gamma."))
        await model.undo()
        #expect(model.storage.markdown == "Alpha neXw words gamma.")
        #expect(model.editError == nil)
        await model.undo()
        #expect(model.storage.markdown == "Alpha gamma.")
        await model.close()
    }

    @Test("deleting the words that Undo removes is not a conflict")
    func deletingTheUndoneWords() async throws {
        let model = try await open(["Alpha.", "Alpha. New"]).model
        _ = model.performHistory(.undo)
        type("Alpha.", in: model)
        await model.save()
        #expect(model.storage.markdown == "Alpha.")
        #expect(model.editError == nil)
        await model.close()
    }

    enum Step: Sendable { case undo, redo, key(String) }

    @Test("quick moves and keys take effect in the order they were pressed", arguments: [
        ([Step.undo, .undo, .key("q")], "One.q"),
        ([.undo, .key("q"), .undo], "One. Two."),
        ([.undo, .key("q"), .undo, .undo, .key("r")], "One.r"),
        ([.undo, .undo, .redo, .key("q")], "One. Two.q"),
        ([.undo, .redo], "One. Two. Three."),
    ])
    func orderOfMovesAndKeys(steps: [Step], expected: String) async throws {
        let model = try await open(["One.", "One. Two.", "One. Two. Three."]).model
        for step in steps {
            switch step {
            case .undo: _ = model.performHistory(.undo)
            case .redo: _ = model.performHistory(.redo)
            case .key(let key): press(key, in: model)
            }
        }
        await model.save()
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("a key typed after Undo is saved when the app quits then, and when the window closes", arguments: [true, false])
    func quitRightAfterTheKey(quits: Bool) async throws {
        let world = try await open(["One.", "One. Two.", "One. Two. Three."])
        _ = world.model.performHistory(.undo)
        _ = world.model.performHistory(.undo)
        press("q", in: world.model)
        if quits { await world.registry.flushAll() } else { await world.model.close() }
        #expect(try await world.store.document(localId: world.model.localId)?.markdown == "One.q")
        if quits { await world.model.close() }
    }

    private func writeWebDraft(to store: RectoStore) throws {
        try store.writer.write { db in
            try db.execute(sql: """
                UPDATE documents SET draftMarkdown = 'Web. One. Two.', draftFromServer = 1, editorIngressRevision = NULL,
                editorIngressAcknowledged = 0, draftRevision = draftRevision + 1
                """)
        }
    }

    @Test("web text that arrives during Undo stays in the history, and the key stays on the page")
    func webTextDuringUndo() async throws {
        let world = try await open(["One.", "One. Two."])
        let model = world.model
        _ = model.performHistory(.undo)
        press("q", in: model)
        try writeWebDraft(to: world.store)
        await model.save()
        #expect(model.storage.markdown.hasSuffix("q"))
        #expect(model.state.markdown == model.storage.markdown)
        #expect(try await history(of: model).contains("Web. One. Two."))
        await model.close()
    }

    enum Input: Sendable { case key, composed, composedAcrossUndo, composedAcrossUndoAtStart }

    @Test("a key and a composed letter after Undo land in the editor, and the caret follows",
          arguments: [Presentation.rich, .raw, .vim], [Input.key, .composed, .composedAcrossUndo, .composedAcrossUndoAtStart])
    func inTheEditor(presentation: Presentation, input: Input) async throws {
        let atStart = input == .composedAcrossUndoAtStart
        let model = try await open(["Alpha.", "Alpha. Undone1"]).model
        let vim = RectoVimController()
        vim.history = model
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = NSHostingView(rootView: RectoEditorView(
            storage: model.storage, styler: MarkdownStyler(presentation: presentation, theme: .twilight, undo: .external),
            onAttach: { if presentation == .vim { vim.attach(to: $0) } },
            onEdit: { model.accept($0, from: model.storage) }))
        window.makeKeyAndOrderFront(nil)
        await settle(window)
        let view = try #require(model.storage.textView.nsTextView)
        #expect(window.makeFirstResponder(view))
        view.setSelectedRange(NSRange(location: atStart ? 0 : (view.string as NSString).length, length: 0))
        if presentation == .vim {
            press(atStart ? "I" : "A", on: view)
            #expect(vim.status?.mode == "insert")
        }

        _ = model.performHistory(.undo)
        if input != .key {
            view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
            if input != .composed {
                await model.save()
                #expect(model.state.markdown == "Alpha.")
                #expect(view.hasMarkedText())
            }
            view.insertText("é", replacementRange: view.markedRange())
        } else {
            press("q", on: view)
        }
        await model.save()
        await settle(window)

        let expected = atStart ? "éAlpha." : input == .key ? "Alpha.q" : "Alpha.é"
        #expect(model.storage.markdown.contains(input == .key ? "q" : "é"))
        #expect(view.string == model.storage.markdown)
        withKnownIssue("docs/issues/mac-undo-under-an-open-composition.md") {
            #expect(model.storage.markdown == expected)
            #expect(view.selectedRange() == NSRange(location: atStart ? 1 : (expected as NSString).length, length: 0))
        } when: {
            input == .composedAcrossUndo
        }
        await model.close()
    }

    private func press(_ key: String, on view: NSTextView) {
        guard let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: view.window?.windowNumber ?? 0,
            context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: 0)
        else { return }
        view.keyDown(with: event)
    }

    private func settle(_ window: NSWindow) async {
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
            window.contentView?.layoutSubtreeIfNeeded()
        }
    }
}
