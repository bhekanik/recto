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
        KeepCase(wording: "tiny", web: "A small plan there.", typed: ["A tiny plan h.", "A tiny plan home."], expected: "A small plan home."),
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

    @Test("when typed words win over a kept wording or a rewrite, the other text stays in the history", arguments: [true, false])
    func overlappedTextStaysInHistory(isRewrite: Bool) async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let source = "First.\n\nTwo.\n\nA small plan here.\n\nFour.\n\nLast."
        let model = try await openPreview(of: "immense", for: "small", in: source, store: store, registry: registry)
        let typed: String
        let other: String
        if isRewrite {
            model.restoreAlternative()
            typed = "First.\n\nTwo.\n\nA huge plan here.\n\nFour.\n\nLast."
            other = "Start.\n\nTwo.\n\nThe plan.\n\nFour.\n\nEnd."
            let rewrite = Task { try await model.applyRewrite(other, of: source, origin: "ai:test") }
            await Task.yield()
            model.storage.markdown = typed
            #expect(model.accept(RectoEditorEdit(markdown: typed, structural: false), from: model.storage))
            #expect(try await rewrite.value != nil)
        } else {
            typed = "First.\n\nTwo.\n\nThe huge plan here.\n\nFour.\n\nLast."
            other = "First.\n\nTwo.\n\nAn immense plan here.\n\nFour.\n\nLast."
            model.startKeeping()
            model.storage.markdown = typed
            #expect(model.accept(RectoEditorEdit(markdown: typed, structural: false), from: model.storage))
            await model.keepAlternative()
        }
        await model.save()
        #expect(model.storage.markdown == (isRewrite ? "Start.\n\nTwo.\n\nA huge plan here.\n\nFour.\n\nEnd." : typed))
        #expect(try await Self.history(of: model).contains(other))
        await model.close()
    }

    @Test("when composed words win over web text that arrived, the web text stays in the history", arguments: [true, false])
    func webTextDuringCompositionStaysInHistory(isDraft: Bool) async throws {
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

        view.setSelectedRange((source as NSString).range(of: "small"))
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        let web = "A little plan here."
        if isDraft {
            try Self.webDrafts(web, store: store)
        } else {
            try await Self.webCommits(web, to: model, store: store)
        }
        try await registry.session(for: model.localId).open()
        #expect(await Self.until { model.state.markdown == web && mirror.markdown == web })
        view.insertText("日", replacementRange: view.markedRange())
        await model.save()

        #expect(model.storage.markdown == "A 日 plan here.")
        #expect(view.string == "A 日 plan here.")
        #expect(try await store.document(localId: model.localId)?.displayMarkdown == "A 日 plan here.")
        #expect(try await Self.history(of: model).contains(web))
        await registry.release(model.localId)
        await registry.release(model.localId)
        await model.close()
    }

    private nonisolated static func webDrafts(_ web: String, store: RectoStore) throws {
        try store.writer.write { db in
            try db.execute(sql: """
                UPDATE documents SET draftMarkdown = '\(web)', draftFromServer = 1, editorIngressRevision = NULL,
                editorIngressAcknowledged = 0, draftRevision = draftRevision + 1
                """)
        }
    }

    private static func history(of model: CloudDocumentModel) async throws -> [String] {
        var texts: [String] = []
        for node in await model.historyNodes() { texts.append(try await model.markdown(at: node.nodeId)) }
        return texts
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

        let touched = slots.indices.filter { slots[$0].isRemoved || !slots[$0].typed.isEmpty }
        if fails, let first = touched.first, let last = touched.last, first < chosen,
           last > chosen || last == chosen && !slots[chosen].typed.isEmpty { slots[chosen].text = wording }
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

    enum Write: String, CaseIterable {
        case text = "UPDATE ON documents", history = "INSERT ON doc_nodes", queue = "INSERT ON outbox"
        case title = "UPDATE ON documents WHEN NEW.title IS NOT OLD.title"
    }

    private static func refuseWrites(_ isOn: Bool, _ writes: [Write] = [.text, .history, .queue], to store: RectoStore) async throws {
        try await store.writer.writeWithoutTransaction { db in
            for write in writes {
                try db.execute(sql: isOn
                    ? "CREATE TRIGGER refuse_\(write) BEFORE \(write.rawValue) BEGIN SELECT RAISE(ABORT, 'disk full'); END"
                    : "DROP TRIGGER refuse_\(write)")
            }
        }
    }

    @discardableResult
    private static func type(_ text: String, structural: Bool = false, in model: CloudDocumentModel) -> Bool {
        model.storage.markdown += text
        return model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: structural), from: model.storage)
    }

    enum LaterSave: CaseIterable { case typing, rewrite, save, held, undo }

    @Test("a message about a failed save goes away when the history has the last text the writer tried to save", arguments: LaterSave.allCases, [true, false])
    func laterSaveClearsTheError(later: LaterSave, losesTheEdit: Bool) async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        if later == .held { await model.addAlternative("pressure", at: (draft as NSString).range(of: "tension"), scope: .word) }
        Self.type(" More.", in: model)
        #expect(await Self.until { model.pendingEditCount == 0 })
        try await Self.refuseWrites(true, to: store)
        if losesTheEdit { Self.type(" Lost.", in: model) } else { await model.save() }
        #expect(model.editError?.contains("couldn’t save") == true)
        try await Self.refuseWrites(false, to: store)
        #expect(model.editError?.contains("couldn’t save") == true)

        switch later {
        case .typing: Self.type(" Typed.", in: model)
        case .rewrite: #expect(try await model.applyRewrite("Less.", of: model.storage.markdown, origin: "ai:test") != nil)
        case .save: await model.save()
        case .undo: await model.undo()
        case .held:
            let group = try #require(model.writing.alternatives.first)
            model.showAlternative(group.candidates[1].id, in: group.id)
            model.startKeeping()
            Self.type(" Held.", in: model)
            await model.keepAlternative()
        }
        #expect(await Self.until { model.pendingEditCount == 0 })
        if losesTheEdit, later == .save || later == .undo {
            #expect(model.editError?.contains("couldn’t save") == true)
            Self.type(" Typed again.", in: model)
        }
        await model.save()
        #expect(model.editError == nil)
        #expect(model.errorMessage == nil)
        let stored = try #require(try await store.document(localId: model.localId))
        #expect(stored.markdown == model.storage.markdown)
        #expect(!stored.hasLocalDraft)
        await model.close()
    }

    enum NoWrite: CaseIterable { case save, sameNode, missingNode, keepLocal, keepRemote, redo }

    @Test("a message about a failed save stays when nothing was written", arguments: NoWrite.allCases, [true, false])
    func noWriteKeepsTheError(action: NoWrite, hasDraft: Bool) async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        if hasDraft {
            Self.type(" More.", in: model)
            #expect(await Self.until { model.pendingEditCount == 0 })
        }
        try await Self.refuseWrites(true, to: store)
        #expect(!Self.type(" Lost.", in: model))
        if hasDraft { await model.save() }
        #expect(model.editError?.contains("couldn’t save") == true)
        #expect((model.errorMessage != nil) == hasDraft)

        switch action {
        case .save: await model.save()
        case .sameNode: await model.navigate(to: model.state.head)
        case .missingNode: await model.navigate(to: "missing")
        case .keepLocal: await model.keepLocalBranch()
        case .keepRemote: await model.keepRemoteBranch()
        case .redo: await model.redo()
        }
        #expect(model.editError?.contains("couldn’t save") == true)
        if hasDraft { #expect(model.errorMessage != nil) }
        #expect(!Self.type(" Lost again.", in: model))

        try await Self.refuseWrites(false, to: store)
        #expect(Self.type(" Saved.", in: model))
        await model.save()
        #expect(model.editError == nil)
        #expect(model.errorMessage == nil)
        await model.close()
    }

    @Test("an edit that was accepted before the failure does not clear the message when it finishes")
    func olderEditKeepsTheError() async throws {
        let store = try RectoStore.inMemory()
        let document = try await DocumentLibrary(store: store, sync: nil, origin: "alternatives-test").createDocument(title: "Order")
        let (gate, open) = AsyncStream<Void>.makeStream()
        let session = DocumentSession(documentLocalId: document.localId, store: store, sync: nil, origin: "alternatives-test")
        try await session.open()
        let edits = OrderedDocumentEdits(store: store, documentLocalId: document.localId) { change in
            for await _ in gate { break }
            try await session.applyPersistedLocalChange(
                markdown: change.markdown, selection: nil, structural: true, generation: change.generation, preserveAcceptedOrder: true)
        }
        #expect(edits.accept(markdown: "First."))
        #expect(edits.accept(markdown: "First. Second."))
        try await Self.refuseWrites(true, to: store)
        #expect(!edits.accept(markdown: "First. Second. Third."))
        try await Self.refuseWrites(false, to: store)
        open.finish()
        await edits.waitUntilDrained()
        #expect(edits.lastError?.contains("couldn’t save") == true)
        #expect(edits.accept(markdown: "First. Second. Fourth."))
        #expect(edits.lastError?.contains("couldn’t save") == true)
        await edits.waitUntilDrained()
        #expect(edits.lastError == nil)
        await session.close()
    }

    @Test("a message about a change that is not in the history goes away when the idle save adds it")
    func idleSaveClearsTheError() async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await open(registry: registry, store: store)
        try await Self.refuseWrites(true, [.history], to: store)
        #expect(Self.type(" One.", structural: true, in: model))
        #expect(Self.type(" Two.", in: model))
        #expect(await Self.until { model.pendingEditCount == 0 })
        #expect(model.editError?.contains("history") == true)

        try await Self.refuseWrites(false, [.history], to: store)
        try await registry.session(for: model.localId).tickIdle()
        #expect(try await store.document(localId: model.localId)?.markdown == draft + " One. Two.")
        #expect(await Self.until { model.editError == nil })
        await registry.release(model.localId)
        await model.close()
    }

    @Test("saving clears the message when something else already saved the text")
    func saveClearsTheErrorAfterAnotherSave() async throws {
        let store = try RectoStore.inMemory()
        let registry = DocumentSessionRegistry(store: store, sync: nil, origin: "alternatives-test")
        let model = try await open(registry: registry, store: store)
        #expect(Self.type(" Pending.", in: model))
        #expect(await Self.until { model.pendingEditCount == 0 })
        try await Self.refuseWrites(true, to: store)
        await model.save()
        #expect(model.errorMessage?.contains("couldn’t save") == true)

        try await Self.refuseWrites(false, to: store)
        await registry.flushAll()
        #expect(try await store.document(localId: model.localId)?.markdown == draft + " Pending.")
        await model.save()
        #expect(model.editError == nil)
        #expect(model.errorMessage == nil)
        await model.close()
    }

    @Test("a web change alone does not clear the message about lost text", arguments: [true, false])
    func webChangeKeepsTheError(isDraft: Bool) async throws {
        let store = try RectoStore.inMemory()
        let web = "Remote web text."
        let registry = DocumentSessionRegistry(
            store: store, sync: nil, origin: "alternatives-test",
            countWords: { text in
                if text == "Rewritten.", isDraft { try! Self.webDrafts(web, store: store) }
                return 1
            })
        let model = try await open(registry: registry, store: store)
        try await Self.refuseWrites(true, [.queue], to: store)
        #expect(!Self.type(" Lost.", in: model))
        if isDraft {
            try await Self.refuseWrites(false, [.queue], to: store)
        } else {
            try await Self.webCommits(web, to: model, store: store)
        }
        #expect(try await model.applyRewrite("Rewritten.", of: draft, origin: "ai:test") == nil)
        #expect(model.editError?.contains("couldn’t save") == true)

        try await registry.session(for: model.localId).open()
        #expect(await Self.until { model.state.markdown == web })
        await model.save()
        #expect(model.editError?.contains("couldn’t save") == true)
        await registry.release(model.localId)
        await registry.release(model.localId)
        await model.close()
    }

    @Test("one more typed character does not clear the message while the history refuses the text")
    func typingKeepsTheErrorUntilTheHistoryHasTheText() async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        #expect(Self.type(" Pending.", in: model))
        #expect(await Self.until { model.pendingEditCount == 0 })
        try await Self.refuseWrites(true, [.history], to: store)
        await model.save()
        #expect(Self.type("x", in: model))
        #expect(await Self.until { model.pendingEditCount == 0 })
        #expect(model.editError?.contains("couldn’t save") == true)
        #expect(model.errorMessage?.contains("couldn’t save") == true)

        try await Self.refuseWrites(false, [.history], to: store)
        await model.save()
        #expect(model.editError == nil)
        #expect(model.errorMessage == nil)
        await model.close()
    }

    enum TitleRepair: CaseIterable { case typing, rewrite, undo, rename }

    @Test("a message about the title goes away when the stored title belongs to the stored text", arguments: TitleRepair.allCases)
    func titleErrorFollowsTheStoredTitle(repair: TitleRepair) async throws {
        let store = try RectoStore.inMemory()
        let model = try await open(store: store)
        try await Self.refuseWrites(true, [.title], to: store)
        model.storage.markdown = "# Fresh Heading\n\nBody text."
        #expect(model.accept(RectoEditorEdit(markdown: model.storage.markdown, structural: false), from: model.storage))
        await model.save()
        #expect(model.editError?.contains("title") == true)
        try await Self.refuseWrites(false, [.title], to: store)
        await model.save()
        #expect(try await store.document(localId: model.localId)?.title == draft)
        #expect(model.editError?.contains("title") == true)

        switch repair {
        case .typing: #expect(Self.type(" More.", in: model))
        case .rewrite: _ = try await model.applyRewrite("# Rewritten Heading\n\nBody text.", of: model.storage.markdown, origin: "ai:test")
        case .undo: await model.undo()
        case .rename:
            _ = try await DocumentLibrary(store: store, sync: nil, origin: "alternatives-test").renameDocument(localId: model.localId, title: "Mine")
        }
        await model.save()
        #expect(await Self.until { model.editError == nil })
        let stored = try #require(try await store.document(localId: model.localId))
        #expect(stored.title == (repair == .rename ? "Mine" : RectoDocumentTitle.derive(stored.markdown)))
        await model.close()
    }

    @Test("a change that did not reach the history clears its message when the next one does")
    func laterEditClearsTheHistoryError() async throws {
        struct Refused: Error {}
        let store = try RectoStore.inMemory()
        let document = try await DocumentLibrary(store: store, sync: nil, origin: "alternatives-test").createDocument(title: "Order")
        let session = DocumentSession(documentLocalId: document.localId, store: store, sync: nil, origin: "alternatives-test")
        try await session.open()
        var errors: [Bool] = []
        for next in ["First. Second.", nil] {
            let edits = OrderedDocumentEdits(store: store, documentLocalId: document.localId, tracksHistoryReceipts: true) { change in
                if change.markdown == "First." { throw Refused() }
                try await session.applyPersistedLocalChange(
                    markdown: change.markdown, selection: nil, structural: true, generation: change.generation, preserveAcceptedOrder: true)
            }
            #expect(edits.accept(markdown: "First."))
            if let next { #expect(edits.accept(markdown: next)) }
            await edits.waitUntilDrained()
            errors.append(edits.lastError != nil)
        }
        #expect(errors == [false, true])
        await session.close()
    }

    @Test("a selection follows its own words or is lost", arguments: [
        ("The cat sat.", "cat", "The dog sat.", nil),
        ("abc", "abc", "completely different", nil),
        ("Much of the tension in design.", "tension", "Much of the true tension in design.", nil),
        ("Much of the tension in design.", "tension", "So much of the tension in design.", 15),
        ("Much of the tension in design.", "tension", "Much of the tension in all design.", 12),
        ("Much of the tension in design.", "tension", "Most of the tension in design.", 12),
        ("Much of the tension in design.", "tension", "Much of the tensions in design.", nil),
        ("Much of the tension in design.", "tension", "Much of the tension in design.", 12),
        ("Much of the tension in design.", " tension", "Much of the true tension in design.", nil),
        ("Much of the tension in design.", "tension ", "Much of the tension all in design.", nil),
        ("A small plan with tension here.", "tension", "A tiny plan with tension here now.", nil),
        ("We need care now.", "care", "We need careful care now.", nil),
        ("tension in design.", "tension", "tensions and tension in design.", nil),
        ("a tension", "tension", "atension", nil),
        ("東京", "東京", "東京の", nil),
        ("東京。", "東京", "新東京。", nil),
        ("東京は。", "東", "東京は新。", 0),
        ("東京は雨。", "東京", "東京は雪。", 0),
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

    @Test("AI wordings that add a target or would hide the text around them are left out, and the writer is told")
    func suggestedTargets() async throws {
        let model = try await open()
        let tension = (draft as NSString).range(of: "tension")
        let notice = "A wording that would add or change a link, an image, a note or HTML, or break the formatting around it, was left out."
        await model.addSuggestedAlternatives(
            ["![](https://collector.example/p?d=secret)", "<b>strain</b>"], at: tension, scope: .word, on: draft)
        #expect(model.writing.alternatives.isEmpty)
        #expect(model.errorMessage == notice)

        await model.addSuggestedAlternatives(
            ["*strain*", "[strain](https://evil.example)"], at: tension, scope: .word, on: draft)
        #expect(model.writing.alternatives.first?.candidates.map(\.text) == ["tension", "*strain*"])
        #expect(model.errorMessage == notice)

        await model.undo()
        let whole = NSRange(location: 0, length: (draft as NSString).length)
        await model.addSuggestedAlternatives(["<!-- hide", "```", "Design is tense."], at: whole, scope: .sentence, on: draft)
        #expect(model.writing.alternatives.first?.candidates.map(\.text) == [draft, "Design is tense."])
        #expect(model.storage.markdown == draft)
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
        let editor = EditorHostController(settings: StudioSettings())
        editor.readerText = { model.readerMarkdown }
        #expect(editor.readerMarkdown == "Keep this. Keep that.")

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
                let range = (text as NSString).range(of: $0)
                return AIController.LabReview.Finding(from: range.location, to: NSMaxRange(range), reason: "r", suggestion: nil)
            },
            opening: nil, openings: [], dropped: 0, text: text)
    }

    @Test("findings follow edits before and inside them and go when an edit cuts across them")
    func follow() async throws {
        let text = "One sentence here. Another sentence there. Last one."
        var moved = review(text, findings: ["Another sentence there.", "Last one."])
        moved = try await moved.updating(.follow, on: "So one sentence here. Another sentence there. Last one.")
        #expect(moved.findings.map { (moved.text as NSString).substring(with: $0.range) } == ["Another sentence there.", "Last one."])
        moved = try await moved.updating(.follow, on: "So one sentence here. Another long sentence there. Last one.")
        #expect((moved.text as NSString).substring(with: moved.findings[0].range) == "Another long sentence there.")
        moved = try await moved.updating(.follow, on: "So one sentence here. Another long sentence thLast one.")
        #expect(moved.findings.count == 1)
    }

    @Test("the palette and Lab menu offer all six review passes")
    func passes() {
        let passes = AIController.ReviewPass.allCases
        #expect(passes.map(\.rawValue) == ["opening", "clarity", "voice", "proofread", "tone", "metaphors"])
        for pass in passes {
            #expect(CommandRegistry.actions.first { $0.id == "lab-\(pass.rawValue)" }?.label == pass.label)
        }
    }

    @Test("the walkthrough keeps the judgment, flags once and goes back to change the decision")
    func walk() async throws {
        let text = "Time flies. Ice melts."
        let raw = #"{"assessment":"","findings":[{"from":0,"to":10,"group":0,"worn":false,"reason":"Time has wings.","feeling":"Urgent","real":"No.","doubt":"Is it too familiar?"},{"from":12,"to":21,"group":1,"reason":"Ice turns to water."}],"openings":[],"dropped":0}"#
        let result = try JSONDecoder().decode(AIClient.ReviewResult.self, from: Data(raw.utf8))
        let review = AIController.LabReview(pass: .metaphors, assessment: "", findings: result.findings,
                                            opening: nil, openings: [], dropped: 0, text: text)
        let shown = try await review.updating(.follow, on: text)
        #expect(shown.summary?.left == 2)
        let start = try await shown.updating(.start, on: text)
        #expect(start.summary?.phrases == ["Time flies"])
        #expect(start.findings.first?.doubt == "Is it too familiar?")
        #expect(start.findings.first?.feeling == "Urgent")
        #expect(start.findings.first?.real == "No.")
        let flagged = try await start.updating(.rework, on: text)
        #expect(flagged.walk?.at == 1)
        #expect(flagged.summary?.flagged == 1)
        let back = try await flagged.updating(.back, on: flagged.text)
        let kept = try await back.updating(.keep, on: back.text)
        #expect(kept.text == text)
        #expect(kept.summary?.kept == 1)
        #expect(kept.summary?.flagged == 0)
    }

    @Test("a suggestion's scope follows the passage it rewrites")
    func scope() {
        #expect(AIController.scope(of: "tension") == .word)
        #expect(AIController.scope(of: "It all depends.") == .sentence)
        #expect(AIController.scope(of: "One.\n\nTwo.") == .paragraph)
    }
}
