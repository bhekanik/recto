import AppKit
import RectoCore
import RectoEditor
import RectoHistory
import RectoSync
@testable import RectoStore
import SwiftUI
import Testing
@testable import Recto

@Suite("Alternatives", .serialized)
@MainActor
struct AlternativesTests {
    private let draft = "Much of the tension in design."

    private func open(registry shared: DocumentSessionRegistry? = nil, store: RectoStore? = nil) async throws -> CloudDocumentModel {
        _ = NSApplication.shared
        let store = try store ?? RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "alternatives-test")
        let document = try await library.createDocument(title: "Alternatives")
        let registry = shared ?? DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        model.storage.markdown = draft
        model.accept(RectoEditorEdit(markdown: draft, structural: true))
        await model.save()
        return model
    }

    @Test("a wording previews in place, refuses typing until kept, keeps as one undo step, and restores")
    func previewKeepUndo() async throws {
        let model = try await open()
        let tension = (draft as NSString).range(of: "tension")
        await model.addAlternative("pressure", at: tension, scope: .word)
        let group = try #require(model.writing.alternatives.first)
        #expect(group.candidates.map(\.text) == ["tension", "pressure"])
        #expect(model.storage.markdown == draft)

        model.showAlternative(group.candidates[1].id, in: group.id)
        #expect(model.storage.markdown == "Much of the pressure in design.")
        // Typing over a preview is refused, not recorded as an edit of the original.
        model.accept(RectoEditorEdit(markdown: "Much of the pressureX in design.", structural: false), from: model.storage)
        #expect(model.storage.markdown == "Much of the pressure in design.")
        #expect(model.pendingEditCount == 0)

        await model.keepAlternative()
        #expect(model.preview == nil)
        #expect(model.state.markdown == "Much of the pressure in design.")
        #expect(model.writing.alternatives.first?.isOnOriginal == false)

        await model.undo()
        #expect(model.storage.markdown == draft)
        #expect(model.writing.alternatives.first?.isOnOriginal == true)

        model.showAlternative(group.candidates[1].id, in: group.id)
        model.restoreAlternative()
        #expect(model.storage.markdown == draft)
        #expect(model.state.markdown == draft)
        await model.close()
    }

    @Test("a wording added while older changes are still arriving stays, and so does the next one")
    func addDuringBacklog() async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await open(registry: registry, store: store)
        let session = try await registry.session(for: model.localId)
        let repeats = 1_000
        Self.holdMain {
            for _ in 0..<repeats { try? await session.open() }
        }

        await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word)
        var shown = Set<Int>()
        for _ in 0..<50 {
            shown.insert(model.writing.alternatives.count)
            await Task.yield()
        }
        #expect(shown == [1])
        await model.addAlternative("craft", at: (draft as NSString).range(of: "design"), scope: .word)
        #expect(model.writing.alternatives.count == 2)
        #expect(await session.currentState?.writing.alternatives.count == 2)

        for _ in 0..<repeats { await session.close() }
        await registry.release(model.localId)
        await model.close()
    }

    /// Runs `work` off the main actor and keeps the main actor busy until it ends.
    static func holdMain(_ work: @escaping @Sendable () async -> Void) {
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            await work()
            done.signal()
        }
        done.wait()
    }

    @Test("a preview that ends over a changed draft shows the current draft in every pane", arguments: [true, false])
    func draftChangedUnderPreview(keep: Bool) async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await open(registry: registry, store: store)
        let mirror = model.makeMirror()
        await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)

        let session = try await registry.session(for: model.localId)
        let changed = draft + " Web sentence."
        #expect(try await session.applyWriting(
            expectedMarkdown: draft, replacing: NSRange(location: (draft as NSString).length, length: 0),
            with: " Web sentence.", writing: model.state.writing))
        #expect(await Self.until { model.state.markdown == changed })

        var expected = changed
        if keep {
            model.startKeeping()
            mirror.markdown += " Typed."
            model.accept(RectoEditorEdit(markdown: mirror.markdown, structural: false), from: mirror)
            await model.keepAlternative()
            expected = changed + " Typed."
        } else {
            model.restoreAlternative()
        }
        #expect(model.storage.markdown == expected)
        #expect(mirror.markdown == expected)
        await registry.release(model.localId)
        await model.close()
    }

    @Test("text typed while a wording is being kept lands on the kept draft, in both panes, as its own undo step",
          arguments: ["tiny", "immense"], [0, 1, 3, 8, 20, 60])
    func typeWhileKeeping(wording: String, yields: Int) async throws {
        for composes in [false, true] {
            let store = try RectoStore.inMemory()
            let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
            let model = try await open(registry: registry, store: store)
            let source = "A small plan here."
            model.storage.markdown = source
            model.accept(RectoEditorEdit(markdown: source, structural: true))
            await model.save()
            let mirror = model.makeMirror()
            let (window, view) = try await Self.mount(model, mirror)
            defer { window.close() }
            await model.addAlternative(wording, at: (source as NSString).range(of: "small"), scope: .word)
            let group = try #require(model.writing.alternatives.first)
            model.showAlternative(group.candidates[1].id, in: group.id)
            await Self.settle(window)

            model.startKeeping()
            for _ in 0..<yields { await Task.yield() }
            view.setSelectedRange(NSRange(location: NSMaxRange((view.string as NSString).range(of: "plan")), length: 0))
            if composes {
                view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
                await model.keepAlternative()
                await Self.settle(window)
                view.insertText("日", replacementRange: view.markedRange())
            } else {
                view.insertText("日", replacementRange: view.selectedRange())
            }
            await model.save()

            let kept = wording == "tiny" ? "A tiny plan here." : "An immense plan here."
            let typed = kept.replacingOccurrences(of: "plan", with: "plan日")
            #expect(model.state.markdown == typed)
            #expect(model.storage.markdown == typed)
            #expect(mirror.markdown == typed)
            #expect(view.string == typed)
            #expect(view.selectedRange() == NSRange(location: NSMaxRange((typed as NSString).range(of: "日")), length: 0))
            #expect(model.editError == nil)
            let saved = try #require(model.writing.alternatives.first)
            #expect(saved.candidates.map(\.text) == ["small", wording])
            #expect((typed as NSString).substring(with: saved.range) == wording)
            await model.undo()
            #expect(model.storage.markdown == kept)
            await model.undo()
            #expect(model.storage.markdown == source)
            await model.close()
        }
    }

    @Test("text typed while a wording is being kept is saved when the app quits then")
    func quitWhileKeeping() async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await open(registry: registry, store: store)
        await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        model.startKeeping()
        model.storage.markdown += " Typed."
        model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage)
        await registry.flushAll()
        #expect(try await store.document(localId: model.localId)?.markdown == "Much of the pressure in design. Typed.")
        await model.close()
    }

    private func openPreview(
        of wording: String, for word: String, in source: String, store: RectoStore, registry: DocumentSessionRegistry
    ) async throws -> CloudDocumentModel {
        let model = try await open(registry: registry, store: store)
        model.storage.markdown = source
        model.accept(RectoEditorEdit(markdown: source, structural: true))
        await model.save()
        await model.addAlternative(wording, at: (source as NSString).range(of: word), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        return model
    }

    private struct KeepCase: Sendable, CustomTestStringConvertible {
        let wording: String
        var web: String?
        let typed: [String]
        let expected: String
        var testDescription: String { "\(wording), \(typed)" }
    }

    private nonisolated static let keepCases = [
        KeepCase(wording: "tiny", web: "A small plan there.", typed: ["A tiny big plan here."], expected: "A small big plan there."),
        KeepCase(wording: "tiny", web: "A small plan here.\nWeb.", typed: ["A huge plan here."], expected: "A huge plan here.\nWeb."),
        KeepCase(wording: "tiny", web: "A small plan here.\nWeb.", typed: ["A  plan here."], expected: "A  plan here.\nWeb."),
        KeepCase(wording: "tiny", web: "A small plan here.\nWeb.", typed: ["A tiny here."], expected: "A small here.\nWeb."),
        KeepCase(wording: "tiny", web: "A small plan there.", typed: ["A tiny plan h.", "A tiny plan home."], expected: "A small plan there home."),
        KeepCase(wording: "immense", typed: ["The immense plan here."], expected: "The immense plan here."),
        KeepCase(wording: "immense", typed: ["A immense plan."], expected: "An immense plan."),
        KeepCase(wording: "tiny", typed: ["A plan here."], expected: "A plan here."),
    ]

    @Test("text typed while a wording is being kept stays whole and in its place, whether or not the keep goes in",
          arguments: keepCases)
    private func typeAroundTheWording(example: KeepCase) async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await openPreview(
            of: example.wording, for: "small", in: "A small plan here.", store: store, registry: registry)
        if let web = example.web { try await Self.webCommits(web, to: model, store: store) }
        model.startKeeping()
        for typed in example.typed {
            model.storage.markdown = typed
            #expect(model.accept(RectoEditorEdit(markdown: typed, structural: false), from: model.storage))
        }
        await model.keepAlternative()
        await model.save()
        #expect(model.storage.markdown == example.expected)
        #expect(try await store.document(localId: model.localId)?.displayMarkdown == example.expected)
        await model.close()
    }

    private static func webCommits(_ markdown: String, to model: CloudDocumentModel, store: RectoStore) async throws {
        let document = try #require(try await store.document(localId: model.localId))
        let node = DocNodeRecord(
            documentLocalId: model.localId, nodeId: ulid(), parentNodeId: document.localHeadNodeId,
            patch: computePatch(document.markdown, markdown).encoded, origin: "web", createdAt: document.updatedAt + 1)
        try await store.mergeRemoteNodes(documentLocalId: model.localId, nodes: [node])
        _ = try await store.moveHead(
            documentLocalId: model.localId, to: node.nodeId, markdown: markdown, wordCount: 1,
            expectedHeadNodeId: document.localHeadNodeId, job: nil)
    }

    private struct SeededNumbers: RandomNumberGenerator {
        var state: UInt64

        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var mixed = state
            mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
            mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
            return mixed ^ (mixed >> 31)
        }
    }

    @Test("random typing during a keep leaves each typed word whole between its neighbours and brings no deleted word back",
          arguments: 1...120)
    func randomTypingWhileKeeping(seed: Int) async throws {
        struct Slot {
            var text: String
            var shown: String
            var isRemoved = false
            var typed: [String] = []
        }
        var numbers = SeededNumbers(state: UInt64(seed) &* 7919)
        var slots = (0..<8).map { Slot(text: "word\($0)", shown: "word\($0)") }
        let chosen = Int.random(in: 0..<slots.count, using: &numbers)
        let wording = Bool.random(using: &numbers) ? "wording" : "a longer wording"
        let source = slots.map(\.text).joined(separator: " ") + "."
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await openPreview(
            of: wording, for: slots[chosen].text, in: source, store: store, registry: registry)
        slots[chosen].shown = wording

        let fails = Bool.random(using: &numbers)
        if fails { try await Self.webCommits(source + "\n\nWeb line.", to: model, store: store) } else { slots[chosen].text = wording }
        model.startKeeping()
        for step in 0..<Int.random(in: 1...5, using: &numbers) {
            let index = Int.random(in: 0..<slots.count, using: &numbers)
            if Bool.random(using: &numbers) {
                slots[index].typed.append("typed\(step)")
            } else if slots.filter({ !$0.isRemoved }).count > 1 {
                slots[index].isRemoved = true
            }
            let typed = slots.flatMap { ($0.isRemoved ? [] : [$0.shown]) + $0.typed }.joined(separator: " ") + "."
            model.storage.markdown = typed
            #expect(model.accept(RectoEditorEdit(markdown: typed, structural: false), from: model.storage))
            if Bool.random(using: &numbers) { await Task.yield() }
            if model.preview == nil { break }
        }
        await model.keepAlternative()
        await model.save()

        let kept = slots.flatMap { ($0.isRemoved ? [] : [$0.text]) + $0.typed }.joined(separator: " ") + "."
        let expected = fails ? kept + "\n\nWeb line." : kept
        #expect(model.storage.markdown == expected, "seed \(seed)")
        #expect(try await store.document(localId: model.localId)?.displayMarkdown == expected, "seed \(seed)")
        await model.close()
    }

    @Test("a frozen draft takes no text and shows what is saved, with a wording on show or being kept", arguments: [true, false])
    func frozenDuringPreview(isKeeping: Bool) async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await openPreview(
            of: "tiny", for: "small", in: "A small plan here.", store: store, registry: registry)
        let mirror = model.makeMirror()
        if isKeeping {
            model.startKeeping()
            model.storage.markdown = "A tiny plan here. Typed."
            #expect(model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage))
        }
        let freezing = Task { await registry.freezeAndFlushAll() }
        #expect(await Self.until { !model.isEditable })
        model.startKeeping()
        model.storage.markdown += " Late."
        #expect(!model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage))
        _ = await freezing.value
        await model.keepAlternative()

        let saved = isKeeping ? "A tiny plan here. Typed." : "A small plan here."
        #expect(try await store.document(localId: model.localId)?.markdown == saved)
        #expect(model.storage.markdown == saved)
        #expect(mirror.markdown == saved)
        #expect(model.preview == nil)
        await model.close()
    }

    @Test("saving does not hide why an action failed")
    func saveKeepsTheActionsError() async throws {
        let model = try await open()
        await model.stashInOverflow(NSRange(location: 0, length: 0))
        let message = model.errorMessage
        #expect(message != nil)
        await model.save()
        #expect(model.errorMessage == message)
        await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word)
        #expect(model.errorMessage == nil)
        await model.close()
    }

    @Test("a failed save shows over an older message, and typing or a rewrite clears that message")
    func failedSaveIsNotHidden() async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        let nothing = NSRange(location: 0, length: 0)
        await model.stashInOverflow(nothing)
        #expect(model.errorMessage != nil)
        model.storage.markdown += " More."
        #expect(model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage))
        #expect(model.errorMessage == nil)

        await model.stashInOverflow(nothing)
        let current = model.storage.markdown
        _ = try await model.applyRewrite("Less tension.", of: current, origin: "ai:test")
        #expect(model.storage.markdown == "Less tension.")
        #expect(model.errorMessage == nil)

        model.storage.markdown += " Again."
        model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage)
        #expect(await Self.until { model.pendingEditCount == 0 })
        await model.stashInOverflow(nothing)
        let message = model.errorMessage
        try await store.closeForTesting()
        await model.save()
        #expect(model.errorMessage?.contains("save") == true)
        #expect(model.errorMessage != message)
        #expect(model.editError == model.errorMessage)
    }

    enum LaterSave: CaseIterable { case typing, rewrite, save, held }

    @Test("a message about a failed save goes away when a later save works", arguments: LaterSave.allCases, [true, false])
    func laterSaveClearsTheError(later: LaterSave, losesTheEdit: Bool) async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        func type(_ text: String) {
            model.storage.markdown += text
            model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage)
        }
        func refuseWrites(_ isOn: Bool) async throws {
            try await store.writer.writeWithoutTransaction { db in try db.execute(sql: "PRAGMA query_only = \(isOn ? "ON" : "OFF")") }
        }
        if later == .held { await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word) }
        type(" More.")
        #expect(await Self.until { model.pendingEditCount == 0 })
        try await refuseWrites(true)
        if losesTheEdit { type(" Lost.") } else { await model.save() }
        #expect(model.editError?.contains("couldn’t save") == true)
        try await refuseWrites(false)
        #expect(model.editError?.contains("couldn’t save") == true)

        switch later {
        case .typing: type(" Typed.")
        case .rewrite: #expect(try await model.applyRewrite("Less.", of: model.storage.markdown, origin: "ai:test") != nil)
        case .save: await model.save()
        case .held:
            let group = try #require(model.writing.alternatives.first)
            model.showAlternative(group.candidates[1].id, in: group.id)
            model.startKeeping()
            type(" Held.")
            await model.keepAlternative()
        }
        #expect(await Self.until { model.pendingEditCount == 0 })
        #expect(model.editError == nil)
        #expect(model.errorMessage == nil)
        #expect(try await store.document(localId: model.localId)?.displayMarkdown == model.storage.markdown)
        await model.close()
    }

    @Test("a selection follows its own words or is lost", arguments: [
        ("The cat sat.", "cat", "The dog sat.", nil),
        ("abc", "abc", "completely different", nil),
        ("Much of the tension in design.", "tension", "Much of the true tension in design.", 17),
        ("Much of the tension in design.", "tension", "So much of the tension in design.", 15),
        ("Much of the tension in design.", "tension", "Much of the tension in all design.", 12),
        ("Much of the tension in design.", "tension", "Much of the tensions in design.", nil),
        ("Much of the tension in design.", "tension", "Much of the tension in design.", 12),
        ("Much of the tension in design.", " tension", "Much of the true tension in design.", 16),
        ("Much of the tension in design.", "tension ", "Much of the tension all in design.", 12),
        ("A small plan with tension here.", "tension", "A tiny plan with tension here now.", 17),
        ("We need care now.", "care", "We need careful care now.", 16),
        ("tension in design.", "tension", "tensions and tension in design.", 13),
        ("a tension", "tension", "atension", nil),
        ("東京", "東京", "東京の", 0),
        ("東京。", "東京", "新東京。", 1),
        ("Hi 👋 there", "Hi 👋", "Hi 👋🏽 there", nil),
        ("Go 👨 now", "👨", "Go 👨‍👩‍👧 now", nil),
    ] as [(String, String, String, Int?)])
    func carried(old: String, selected: String, new: String, location: Int?) {
        let moved = (old as NSString).range(of: selected).carried(from: old, to: new)
        #expect(moved == location.map { NSRange(location: $0, length: (selected as NSString).length) })
    }

    @Test("restoring or undoing with a wording on show keeps the wording first, and every pane shows the result", arguments: [true, false])
    func moveDuringPreview(restores: Bool) async throws {
        let model = try await open()
        let version = model.state.head
        let mirror = model.makeMirror()
        let longer = draft + " More."
        model.storage.markdown = longer
        model.accept(RectoEditorEdit(markdown: longer, structural: true))
        await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)

        if restores { await model.restore(version) } else { await model.undo() }
        let expected = restores ? draft : longer
        #expect(model.preview == nil)
        #expect(model.state.markdown == expected)
        #expect(model.storage.markdown == expected)
        #expect(mirror.markdown == expected)
        #expect(model.editError == nil)
        if restores {
            await model.undo()
            #expect(model.storage.markdown == "Much of the pressure in design. More.", "the wording is a version of its own")
        }
        await model.close()
    }

    @Test("the panel's arrows step through wordings and Escape restores the start")
    func panelKeys() async throws {
        let model = try await open()
        let tension = (draft as NSString).range(of: "tension")
        await model.addAlternative("pressure", at: tension, scope: .word)
        await model.addAlternative("strain", at: tension, scope: .word)
        var closed = false
        let host = NSHostingView(rootView: AlternativesPanel(model: model, theme: .twilight, targets: AlternativesTargets(ranges: [.word: tension], initial: .word)) { closed = true })
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        host.layoutSubtreeIfNeeded()
        for _ in 0..<5 { await Task.yield() }
        let field = try #require(Self.textField(in: host))
        #expect(window.makeFirstResponder(field))
        func key(_ characters: String, _ code: UInt16) -> NSEvent? {
            NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code)
        }
        let arrow = String(UnicodeScalar(NSDownArrowFunctionKey)!)
        window.sendEvent(try #require(key(arrow, 125)))
        #expect(await Self.until { model.storage.markdown == "Much of the pressure in design." })
        window.sendEvent(try #require(key(arrow, 125)))
        #expect(await Self.until { model.storage.markdown == "Much of the strain in design." }, "shown: \(model.storage.markdown)")
        window.sendEvent(try #require(key("\u{1b}", 53)))
        #expect(await Self.until { model.storage.markdown == draft })
        #expect(closed)
        await model.close()
    }

    @Test("a wording that changes the vowel sound fixes a/an in the same undo step")
    func article() async throws {
        let model = try await open()
        let source = "Like a thumbtack, for example."
        model.storage.markdown = source
        model.accept(RectoEditorEdit(markdown: source, structural: true))
        await model.save()
        await model.addAlternative("eraser", at: (source as NSString).range(of: "thumbtack"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        #expect(await Self.until { model.storage.markdown == "Like an eraser, for example." }, "shown: \(model.storage.markdown)")
        await model.keepAlternative()
        #expect(model.state.markdown == "Like an eraser, for example.")
        #expect((model.state.markdown as NSString).substring(with: try #require(model.writing.alternatives.first).range) == "eraser")
        // Back to the original wording restores its article too.
        model.showAlternative(group.candidates[0].id, in: group.id)
        await model.keepAlternative()
        #expect(model.state.markdown == source)
        await model.undo()
        #expect(model.state.markdown == "Like an eraser, for example.")
        await model.undo()
        #expect(model.state.markdown == source)
        await model.close()
    }

    @Test("AI wordings join the passage as AI's, in one undo step, without duplicates")
    func suggested() async throws {
        let model = try await open()
        let tension = (draft as NSString).range(of: "tension")
        await model.addAlternative("pressure", at: tension, scope: .word)
        await model.addSuggestedAlternatives(["pressure", "strain", "friction"], at: tension, scope: .word, on: draft)
        let group = try #require(model.writing.alternatives.first)
        #expect(group.candidates.map(\.text) == ["tension", "pressure", "strain", "friction"])
        #expect(group.candidates.map(\.author) == [.human, .human, .ai, .ai])
        await model.undo()
        #expect(model.writing.alternatives.first?.candidates.map(\.text) == ["tension", "pressure"])
        await model.addSuggestedAlternatives(["strain"], at: tension, scope: .word, on: "stale")
        #expect(model.writing.alternatives.first?.candidates.count == 2)
        await model.close()
    }

    @Test("the panel finds the word, sentence and paragraph at the caret, and a sentence wording replaces the sentence")
    func scopes() async throws {
        let text = "First line here.\n\nShouldn't everything be obvious? Unless you're making a product.\n"
        let view = NSTextView()
        view.string = text
        let caret = (text as NSString).range(of: "everything").location + 2
        view.setSelectedRange(NSRange(location: caret, length: 0))
        let targets = try #require(CloudDocumentView.alternativesTargets(in: view, writing: WritingState()))
        let source = text as NSString
        #expect(source.substring(with: try #require(targets.ranges[.word])) == "everything")
        #expect(source.substring(with: try #require(targets.ranges[.sentence])) == "Shouldn't everything be obvious?")
        #expect(source.substring(with: try #require(targets.ranges[.paragraph])) == "Shouldn't everything be obvious? Unless you're making a product.")
        #expect(targets.initial == .word)

        let model = try await open()
        model.storage.markdown = text
        model.accept(RectoEditorEdit(markdown: text, structural: true))
        await model.save()
        let sentence = try #require(targets.ranges[.sentence])
        await model.addAlternative("Why isn't everything obvious?", at: sentence, scope: .sentence)
        let group = try #require(model.writing.alternatives.first)
        #expect(group.scope == .sentence)
        model.showAlternative(group.candidates[1].id, in: group.id)
        await model.keepAlternative()
        #expect(model.state.markdown == "First line here.\n\nWhy isn't everything obvious? Unless you're making a product.\n")
        await model.close()
    }

    private static func mount(_ model: CloudDocumentModel, _ mirror: RectoTextStorage) async throws -> (NSWindow, NSTextView) {
        let styler = MarkdownStyler(presentation: .rich, theme: .twilight, undo: .external)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: HStack {
            RectoEditorView(storage: model.storage, styler: styler, onEdit: { model.accept($0, from: model.storage) })
            RectoEditorView(storage: mirror, styler: styler, onEdit: { model.accept($0, from: mirror) })
        })
        window.makeKeyAndOrderFront(nil)
        window.contentView?.layoutSubtreeIfNeeded()
        #expect(await until { mirror.textView.nsTextView != nil })
        let view = try #require(model.storage.textView.nsTextView)
        #expect(window.makeFirstResponder(view))
        return (window, view)
    }

    private static func settle(_ window: NSWindow) async {
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
            window.contentView?.layoutSubtreeIfNeeded()
        }
    }

    private static func until(_ condition: () -> Bool) async -> Bool {
        for _ in 0..<60 {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(16))
        }
        return condition()
    }

    private static func textField(in view: NSView) -> NSTextField? {
        if let field = view as? NSTextField, field.isEditable { return field }
        for child in view.subviews { if let found = textField(in: child) { return found } }
        return nil
    }
}

@Suite("Ghost", .serialized)
@MainActor
struct GhostTests {
    @Test("ghosting keeps the text, leaves it out for readers, revives from the caret, and undoes")
    func ghostAndRevive() async throws {
        _ = NSApplication.shared
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "ghost-test")
        let document = try await library.createDocument(title: "Ghost")
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "ghost-test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        let draft = "Keep this. Maybe cut this. Keep that."
        model.storage.markdown = draft
        model.accept(RectoEditorEdit(markdown: draft, structural: true))
        await model.save()

        let cut = (draft as NSString).range(of: "Maybe cut this.")
        await model.toggleGhost(cut)
        #expect(model.state.markdown == draft)
        #expect(model.writing.ghosts.map(\.range) == [cut])
        #expect(model.readerMarkdown == "Keep this. Keep that.")
        let omit = ReaderOmission(markdown: draft, ranges: [cut])
        guard case let .object(fields) = omit.convexValue, case let .string(hash) = fields["markdownSha256"] else {
            Issue.record("omission did not encode as an object with a hash")
            return
        }
        #expect(hash.count == 64)
        #expect(fields["ranges"] == .array([.object(["from": .number(Double(cut.location)), "to": .number(Double(NSMaxRange(cut)))])]))

        await model.toggleGhost(NSRange(location: cut.location + 4, length: 0))
        #expect(model.writing.ghosts.isEmpty)
        #expect(model.readerMarkdown == draft)

        await model.undo()
        #expect(model.writing.ghosts.map(\.range) == [cut])
        await model.undo()
        #expect(model.writing.ghosts.isEmpty)
        await model.close()
    }

    @Test("a ghost asked for with a wording on show takes the words selected, after a/an is corrected")
    func ghostDuringPreview() async throws {
        let store = try RectoStore.inMemory()
        let document = try await DocumentLibrary(store: store, sync: nil, origin: "ghost-test").createDocument(title: "Ghost")
        let model = try await CloudDocumentModel.open(
            localId: document.localId, registry: DocumentSessionRegistry(store: store, sync: nil, origin: "ghost-test"))
        let draft = "Like a thumbtack, for example."
        model.storage.markdown = draft
        model.accept(RectoEditorEdit(markdown: draft, structural: true))
        await model.addAlternative("eraser", at: (draft as NSString).range(of: "thumbtack"), scope: .word)
        let group = try #require(model.writing.alternatives.first)
        model.showAlternative(group.candidates[1].id, in: group.id)
        await model.toggleGhost((model.storage.markdown as NSString).range(of: "for example"))
        #expect(model.state.markdown == "Like an eraser, for example.")
        #expect(model.writing.ghosts.map { (model.state.markdown as NSString).substring(with: $0.range) } == ["for example"])
        await model.close()
    }
}

@Suite("Lab cuts", .serialized)
@MainActor
struct LabCutTests {
    @Test("several cuts apply as one undo step and carry ghosts and alternatives with them")
    func applyCuts() async throws {
        _ = NSApplication.shared
        let store = try RectoStore.inMemory()
        let library = DocumentLibrary(store: store, sync: nil, origin: "lab-test")
        let document = try await library.createDocument(title: "Lab")
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "lab-test")
        let model = try await CloudDocumentModel.open(localId: document.localId, registry: registry)
        let draft = "Much of the struggle, frankly, comes from balance. It all depends. The core should be obvious."
        model.storage.markdown = draft
        model.accept(RectoEditorEdit(markdown: draft, structural: true))
        await model.save()
        let core = (draft as NSString).range(of: "core")
        await model.addAlternative("centre", at: core, scope: .word)

        let cuts = [(draft as NSString).range(of: ", frankly,"), (draft as NSString).range(of: " It all depends.")]
        #expect(await model.applyCuts(cuts, on: draft))
        let cut = "Much of the struggle comes from balance. The core should be obvious."
        #expect(model.state.markdown == cut)
        let group = try #require(model.writing.alternatives.first)
        #expect((cut as NSString).substring(with: group.range) == "core")

        await model.undo()
        #expect(model.state.markdown == draft)
        #expect(await model.applyCuts(cuts, on: "stale text") == false)
        await model.close()
    }

    @Test("a proposal counts words with and without its cuts and forgets kept ones")
    func proposal() {
        let base = "One two three four five six seven eight nine ten."
        let cuts = [
            AIClient.LabCut(from: 3, to: 7, reason: "a"),
            AIClient.LabCut(from: 13, to: 18, reason: "b"),
        ]
        var lab = AIController.LabProposal(target: 20, base: base, cuts: cuts, dropped: 0)
        #expect(lab.wordsBefore == 10)
        #expect(lab.wordsAfter == 8)
        lab.kept.insert(1)
        #expect(lab.cutRanges == [NSRange(location: 3, length: 4)])
        #expect(lab.wordsAfter == 9)
    }
}

@Suite("Lab review")
@MainActor
struct LabReviewTests {
    private func review(_ text: String, findings: [String]) -> AIController.LabReview {
        AIController.LabReview(
            pass: .clarity, assessment: "",
            findings: findings.map {
                AIController.LabReview.Finding(range: (text as NSString).range(of: $0), reason: "r", suggestion: nil)
            },
            opening: nil, openings: [], dropped: 0, text: text)
    }

    @Test("findings follow edits before and inside them and go when an edit cuts across them")
    func follow() {
        let text = "One sentence here. Another sentence there. Last one."
        var moved = review(text, findings: ["Another sentence there.", "Last one."])
        AIController.follow(&moved, to: "So one sentence here. Another sentence there. Last one.")
        #expect(moved.findings.map { (moved.text as NSString).substring(with: $0.range) } == ["Another sentence there.", "Last one."])
        AIController.follow(&moved, to: "So one sentence here. Another long sentence there. Last one.")
        #expect((moved.text as NSString).substring(with: moved.findings[0].range) == "Another long sentence there.")
        AIController.follow(&moved, to: "So one sentence here. Another long sentence thLast one.")
        #expect(moved.findings.count == 1)
    }

    @Test("a suggestion's scope follows the passage it rewrites")
    func scope() {
        #expect(AIController.scope(of: "tension") == .word)
        #expect(AIController.scope(of: "It all depends.") == .sentence)
        #expect(AIController.scope(of: "One.\n\nTwo.") == .paragraph)
    }
}
