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

    enum Step: Sendable { case undo, redo, key(String), type(String), wait }

    private func take(_ steps: [Step], in model: CloudDocumentModel) async {
        for step in steps {
            switch step {
            case .undo: _ = model.performHistory(.undo)
            case .redo: _ = model.performHistory(.redo)
            case .key(let key): press(key, in: model)
            case .type(let text): type(text, in: model, structural: true)
            case .wait: await model.save()
            }
        }
    }

    @Test("quick moves and keys take effect in the order they were pressed", arguments: [
        ([Step.undo, .undo, .key("q")], "One.q"),
        ([.undo, .key("q"), .undo], "One. Two."),
        ([.undo, .key("q"), .undo, .undo, .key("r")], "One.r"),
        ([.undo, .undo, .redo, .key("q")], "One. Two.q"),
        ([.undo, .redo], "One. Two. Three."),
    ])
    func orderOfMovesAndKeys(steps: [Step], expected: String) async throws {
        let model = try await open(["One.", "One. Two.", "One. Two. Three."]).model
        await take(steps, in: model)
        await model.save()
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("a key that touches words which waiting moves change is placed after the last of them, or kept with a message", arguments: [
        (["Alpha.", "Alpha. New."], [Step.undo, .redo, .type("Alpha. New")], "Alpha. New", nil, "Alpha. New."),
        (["Alpha.", "Alpha. New."], [.undo, .redo, .type("Alpha. New"), .type("Alpha. Ne")], "Alpha. Ne", nil, "Alpha. New"),
        (["Alpha.", "Alpha. New."], [.undo, .redo, .type("Alpha.q New.")], "Alpha.q New.", nil, "Alpha. New."),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .undo, .type("One. Two. Three")], "One. Two. Three", "Undo", "One."),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .undo, .type("One. Two. Three"), .type("One. Two. Thre")],
         "One. Two. Thre", "Undo", "One. Two. Three"),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .key("q"), .undo, .type("One. Two. ThXree.q")],
         "One. Two. ThXree.q", "Undo", "One. Two."),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .key("q"), .undo, .type("One.X Two. Three.q")], "One.X Two.", nil, "One. Two."),
        (["One.", "One. Two."], [.undo, .type("One. TXwo."), .redo], "One. TXwo.", "Undo", "One."),
        (["One.", "One. Two."], [.undo, .type("One. TXwo."), .undo], "One.", nil, ""),
        (["One."], [.undo, .undo, .type("One")], "One", "Undo", ""),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .key("q"), .redo, .type("One. Two. ThXree.q")],
         "One. Two. ThXree.q", "Undo", "One. Two.q"),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .undo, .redo, .type("One. Two. ThXree.")],
         "One. Two. ThXree.", "Undo", "One. Two."),
        (["One. Mid. End.", "One new. Mid. End.", "One new. Mid. End2."], [.undo, .undo, .type("One nXew. Mid. End2.")],
         "One nXew. Mid. End2.", "Undo", "One. Mid. End."),
    ] as [([String], [Step], String, String?, String)])
    func keyTouchingWaitingMoves(versions: [String], steps: [Step], expected: String, notice: String?, undone: String) async throws {
        let model = try await open(versions).model
        await take(steps, in: model)
        await model.save()
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        if let notice { #expect(model.editError?.contains(notice) == true) } else { #expect(model.editError == nil) }
        #expect(try await Set(versions).isSubset(of: history(of: model)))
        await model.undo()
        #expect(model.storage.markdown == undone)
        await model.close()
    }

    @Test("keys between the places that quick moves change stay there, and every move lands", arguments: [
        (["A. Mid. C.", "A1. Mid. C.", "A1. Mid. C2."], [Step.undo, .undo, .type("A1. MiXd. C2.")], "A. MiXd. C.", "A. Mid. C."),
        (["A. Mid. C.", "A1. Mid. C.", "A1. Mid. C2."], [.undo, .undo, .type("A1. MiXd. C2."), .type("A1. MiX. C2.")],
         "A. MiX. C.", "A. MiXd. C."),
        (["A. Mid. C.", "A1. Mid. C.", "A1. Mid. C2."], [.undo, .undo, .type("zA1. Mid. C2."), .type("zA1. MiXd. C2.")],
         "zA. MiXd. C.", "zA. Mid. C."),
        (["A. Mid. C.", "A1. Mid. C.", "A1. Mid. C2."], [.undo, .undo, .type("A1. MiXd. C2."), .undo], "A. Mid. C.", ""),
        (["A. Mid. C.", "A1. Mid. C.", "A1. Mid. C2."], [.undo, .undo, .wait, .redo, .redo, .type("A. MiXd. C.")],
         "A1. MiXd. C2.", "A1. Mid. C2."),
        (["A. Mid. C.", "A. new Mid. C.", "A1. new Mid. C.", "A1. new Mid. C2."],
         [.undo, .undo, .undo, .type("A1. new MiXd. C2.")], "A. MiXd. C.", "A. Mid. C."),
        (["A. Mid. C.", "A. new Mid. C.", "A1. new Mid. C.", "A1. new Mid. C2."],
         [.undo, .undo, .undo, .redo, .type("A1. Xnew Mid. C2.")], "A. Xnew Mid. C.", "A. new Mid. C."),
        (["One.", "One. Two.", "One. Two. Three."], [.undo, .undo, .type("One. Two.X Three.")], "One.X", "One."),
    ] as [([String], [Step], String, String)])
    func keyBetweenMovedPlaces(versions: [String], steps: [Step], expected: String, undone: String) async throws {
        let model = try await open(versions).model
        await take(steps, in: model)
        await model.save()
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        #expect(try await Set(versions).isSubset(of: history(of: model)))
        await model.undo()
        #expect(model.storage.markdown == undone)
        await model.close()
    }

    @Test("a key inside the words that a rewrite deletes does not blame a Redo that moved nothing")
    func keyInsideRewrittenWordsBeforeAnIdleRedo() async throws {
        let model = try await open(["Alpha. Old."]).model
        let rewriting = Task { try await model.applyRewrite("Alpha.", of: "Alpha. Old.", origin: "ai:test") }
        await Task.yield()
        _ = model.performHistory(.redo)
        type("Alpha. OXld.", in: model, structural: true)
        try #require(model.state.markdown == "Alpha. Old." && model.pendingEditCount == 0)
        #expect(try await rewriting.value != nil)
        await model.save()
        #expect(model.storage.markdown == "Alpha. OXld.")
        #expect(model.editError == "You typed inside words that were changing, so Recto kept your text as it was.")
        #expect(try await history(of: model).contains("Alpha."))
        await model.close()
    }

    @Test("a key typed after Undo, while a rewrite deletes words, lands once", arguments: [
        ([Step.undo, .type("Alpha. OXld.")], "Alpha. OXld."),
        ([.undo, .type("Alpha. Old.q")], "Alpha. Old.q"),
        ([.type("aAlpha. Old."), .undo, .undo, .type("aAlpha. OXld.")], "Alpha. OXld."),
    ])
    func keyAfterUndoOfARewrite(steps: [Step], expected: String) async throws {
        let model = try await open(["Alpha. Old."]).model
        let rewriting = Task { try await model.applyRewrite("Alpha.", of: "Alpha. Old.", origin: "ai:test") }
        await Task.yield()
        await take(steps, in: model)
        try #require(model.state.markdown == "Alpha. Old." && model.pendingEditCount == 0)
        #expect(try await rewriting.value != nil)
        await model.save()
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        #expect(try await history(of: model).contains("Alpha."))
        await model.undo()
        #expect(model.storage.markdown == "Alpha. Old.")
        await model.close()
    }

    private struct SeededNumbers: RandomNumberGenerator {
        var state: UInt64

        mutating func next() -> UInt64 {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return state ^ (state >> 29)
        }
    }

    @Test("quick moves and keys in any order, also during a rewrite, double no character and lose no key", arguments: 1...100)
    func randomMovesAndKeys(seed: Int) async throws {
        var numbers = SeededNumbers(state: UInt64(seed))
        var unused = (0x4E00..<0x4F00).compactMap(UnicodeScalar.init).map(Character.init)[...]
        func edited(_ text: String, longest: Int) -> String {
            var characters = Array(text)
            let place = Int.random(in: 0...characters.count, using: &numbers)
            if characters.count > 2, Int.random(in: 0..<3, using: &numbers) == 0 {
                let end = min(place + Int.random(in: 1...longest, using: &numbers), characters.count)
                characters.removeSubrange(min(place, end - 1)..<end)
            } else {
                let count = Int.random(in: 1...longest, using: &numbers)
                characters.insert(contentsOf: unused.prefix(count), at: place)
                unused = unused.dropFirst(count)
            }
            return String(characters)
        }
        var versions = [String(unused.prefix(6))]
        unused = unused.dropFirst(6)
        for _ in 0..<3 { versions.append(edited(versions[versions.count - 1], longest: 4)) }
        let model = try await open(versions).model
        var rewriting: Task<String?, any Error>?
        if Bool.random(using: &numbers) {
            let text = model.storage.markdown
            let next = edited(text, longest: 4)
            rewriting = Task { try await model.applyRewrite(next, of: text, origin: "ai:test") }
            await Task.yield()
        }
        var typed: Set<Character> = []
        for _ in 0..<Int.random(in: 2...8, using: &numbers) {
            switch Int.random(in: 0..<10, using: &numbers) {
            case 0..<4: _ = model.performHistory(.undo)
            case 4..<6: _ = model.performHistory(.redo)
            case 6..<9:
                let before = model.storage.markdown
                let after = edited(before, longest: 1)
                typed.formUnion(Set(after).subtracting(before))
                type(after, in: model, structural: true)
            default: for _ in 0..<Int.random(in: 1...30, using: &numbers) { await Task.yield() }
            }
        }
        _ = try await rewriting?.value
        await model.save()
        let texts = try await history(of: model)
        for text in texts + [model.storage.markdown] { #expect(Set(text).count == text.count, "doubled text in \(text)") }
        #expect(typed.isSubset(of: Set(texts.joined())))
        #expect(model.state.markdown == model.storage.markdown)
        await model.close()
    }

    private func recordConflict(in world: World, with text: String) async throws {
        let document = try #require(try await world.store.document(localId: world.model.localId))
        let root = try #require(try await world.store.nodes(documentLocalId: document.localId).first { $0.parentNodeId == nil })
        let remote = DocNodeRecord(
            documentLocalId: document.localId, nodeId: ulid(), parentNodeId: root.nodeId,
            patch: computePatch("", text).encoded, origin: "web", createdAt: root.createdAt + 1, synced: true)
        try await world.store.mergeRemoteNodes(documentLocalId: document.localId, nodes: [remote])
        let commit = try #require(try await world.store.pendingJobs(documentLocalId: document.localId).last { $0.kind == .commitEdit }?.id)
        try #require(try await world.store.recordCommitDivergence(
            documentLocalId: document.localId, jobId: commit, syncedNodeId: document.localHeadNodeId,
            remoteHeadNodeId: remote.nodeId, remotePointerRevision: 2))
    }

    private func whileStoreIsBusy(_ store: RectoStore, _ body: () async -> Void) async {
        let (started, start) = AsyncStream<Void>.makeStream()
        let release = DispatchSemaphore(value: 0)
        let writer = store.writer
        Thread.detachNewThread {
            try? writer.write { _ in
                start.finish()
                release.wait()
            }
        }
        for await _ in started {}
        await body()
        release.signal()
    }

    @Test("a conflict choice waits for Undo and the keys typed after it",
          arguments: [true, false], [("OnXe. Two.", true), ("OnXe. Two.", false), ("One. TXwo.", true), ("One. TXwo.", false)])
    func choiceDuringUndo(keepsLocal: Bool, key: (typed: String, undoIsRunning: Bool)) async throws {
        let (typed, undoIsRunning) = key
        let world = try await open(["One.", "One. Two."])
        let model = world.model
        try await recordConflict(in: world, with: "Remote.")
        var choice: Task<Void, Never>?
        func choose() -> Task<Void, Never> {
            Task { keepsLocal ? await model.keepLocalBranch() : await model.keepRemoteBranch() }
        }
        if undoIsRunning {
            await whileStoreIsBusy(world.store) {
                _ = model.performHistory(.undo)
                type(typed, in: model)
                for _ in 0..<20 { await Task.yield() }
                choice = choose()
                for _ in 0..<20 { await Task.yield() }
            }
            let deadline = ContinuousClock.now + .milliseconds(300)
            while try world.store.documentSynchronously(localId: model.localId)?.divergedRemoteHeadNodeId != nil,
                  ContinuousClock.now < deadline { usleep(1_000) }
        } else {
            _ = model.performHistory(.undo)
            type(typed, in: model)
            choice = choose()
        }
        await choice?.value
        await model.save()

        let kept = typed == "OnXe. Two." ? "OnXe." : typed
        let expected = keepsLocal ? kept : "Remote."
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(try await world.store.document(localId: model.localId)?.divergedRemoteHeadNodeId == nil)
        #expect(try await Set(["One. Two.", "Remote.", kept]).isSubset(of: history(of: model)))
        #expect((model.editError?.contains("Undo") == true) == (keepsLocal && kept == typed))
        await model.close()
    }

    @Test("a stash and a move from Overflow wait for Undo and keep the place that the writer chose")
    func overflowDuringUndo() async throws {
        let world = try await open(["Keep.\n\nSet aside.\n\nEnd.", "Keep.\n\nSet aside.\n\nEnd.\n\nNew."])
        let model = world.model
        let notes = try OverflowModel.open(store: world.store, localId: model.localId)
        _ = model.performHistory(.undo)
        type("Keep.q\n\nSet aside.\n\nEnd.\n\nNew.", in: model)
        await model.stashInOverflow((model.storage.markdown as NSString).range(of: "Set aside.\n\n"))
        notes.refresh()
        #expect(model.editError == nil)
        #expect(model.storage.markdown == "Keep.q\n\nEnd.")
        #expect(notes.record.markdown == "Set aside.\n\n")

        type("Keep.q\n\nEnd.\n\nMore.", in: model, structural: true)
        await model.save()
        _ = model.performHistory(.undo)
        type("aKeep.q\n\nEnd.\n\nMore.", in: model)
        let place = (model.storage.markdown as NSString).range(of: "End.").location
        await model.moveFromOverflow(notes, notesRange: NSRange(location: 0, length: 12), into: NSRange(location: place, length: 0))
        notes.refresh()
        #expect(model.editError == nil)
        #expect(model.storage.markdown == "aKeep.q\n\nSet aside.\n\nEnd.")
        #expect(notes.record.markdown.isEmpty)
        await model.undo()
        #expect(model.storage.markdown == "aKeep.q\n\nEnd.")
        await model.close()
    }

    @Test("Overflow text moves into an empty draft and to the end of a draft", arguments: [[], ["One."]])
    func overflowAtTheEnd(versions: [String]) async throws {
        let world = try await open(versions)
        let notes = try OverflowModel.open(store: world.store, localId: world.model.localId)
        #expect(notes.accept("note"))
        let end = (world.model.storage.markdown as NSString).length
        await world.model.moveFromOverflow(notes, notesRange: NSRange(location: 0, length: 4), into: NSRange(location: end, length: 0))
        #expect(world.model.editError == nil)
        #expect(world.model.storage.markdown == versions.joined() + "note")
        await world.model.close()
    }

    @Test("an Overflow move of words that Undo removes moves nothing and says so", arguments: [true, false])
    func overflowOfUndoneWords(stashes: Bool) async throws {
        let world = try await open(["Keep.", "Keep.\n\nNew words."])
        let model = world.model
        let notes = try OverflowModel.open(store: world.store, localId: model.localId)
        #expect(notes.accept("note"))
        _ = model.performHistory(.undo)
        let words = (model.storage.markdown as NSString).range(of: "words")
        if stashes {
            await model.stashInOverflow(words)
        } else {
            await model.moveFromOverflow(notes, notesRange: NSRange(location: 0, length: 4), into: NSRange(location: words.location, length: 0))
        }
        notes.refresh()
        #expect(model.storage.markdown == "Keep.")
        #expect(notes.record.markdown == "note")
        #expect(model.editError?.contains("The draft changed") == true)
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
        let (window, view, vim) = try await mount(model, presentation)
        defer { window.close() }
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
        #expect(model.storage.markdown == expected)
        #expect(view.selectedRange() == NSRange(location: atStart ? 1 : (expected as NSString).length, length: 0))
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("marked text follows Undo and Redo by position, or keeps the draft with a warning", arguments: [
        (["🎩.", "🎩. New"], RectoHistoryDirection.undo, 7, "e\u{301}", "🎩.e\u{301}", 5, nil),
        (["🎩.", "🎩. New"], .redo, 3, "日本", "🎩. New日本", 9, nil),
        (["🎩", "🎓🎩"], .undo, 2, "é", "é🎩", 1, nil),
        (["A.Z", "A.NewZ"], .undo, 2, "語", "A.語Z", 3, nil),
        (["A.Z", "A.NewZ"], .undo, 2, "N", "A.NZ", 3, nil),
        (["A.Z", "A.NewZ"], .undo, 5, "語", "A.語Z", 3, nil),
        (["A.Z", "A.NewZ"], .undo, 3, "語", "A.N語ewZ", 4, "Undo"),
        (["A.NewZ", "A.Z"], .redo, 3, "語", "A.N語ewZ", 4, "Redo"),
        (["A.", "A. New"], .undo, 6, "", "A.", 2, nil),
        (["A.", "A.é"], .redo, 2, "é", "A.éé", 4, nil),
    ] as [([String], RectoHistoryDirection, Int, String, String, Int, String?)])
    func markedText(
        versions: [String], direction: RectoHistoryDirection, location: Int,
        letter: String, expected: String, caret: Int, notice: String?
    ) async throws {
        let model = try await open(versions).model
        if direction == .redo { await model.undo() }
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        let mirror = model.makeMirror()
        view.setSelectedRange(NSRange(location: location, length: 0))
        _ = model.performHistory(direction)
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: view.selectedRange())
        await model.save()
        let moved = direction == .undo ? versions[0] : versions[1]
        #expect(model.state.markdown == moved)
        #expect(mirror.markdown == moved)
        try #require(view.hasMarkedText())
        if letter.isEmpty {
            view.setMarkedText("", selectedRange: NSRange(location: 0, length: 0), replacementRange: view.markedRange())
            await nextRunLoopIdle()
            #expect(!model.storage.hasOpenComposition)
        } else {
            view.insertText(letter, replacementRange: view.markedRange())
        }
        await settle(window)
        await model.save()
        #expect(!view.hasMarkedText())
        #expect(view.string.utf16.elementsEqual(expected.utf16))
        #expect(view.selectedRange() == NSRange(location: caret, length: 0))
        #expect(model.state.markdown.utf16.elementsEqual(expected.utf16))
        #expect(mirror.markdown == expected)
        if let notice { #expect(model.editError?.contains(notice) == true) } else { #expect(model.editError == nil) }
        if letter.isEmpty {
            await model.redo()
            #expect(model.storage.markdown == versions[1])
        } else {
            await model.undo()
            #expect(model.storage.markdown == moved)
            #expect(model.editError == nil)
            await model.redo()
            #expect(model.storage.markdown == expected)
        }
        await model.close()
    }

    @Test("Replace overwrites both letters after a web edit or Undo during composition", arguments: [false, true])
    func replaceAfterComposition(undo: Bool) async throws {
        let model = try await open(undo ? ["ab\n", "ab\nold\n"] : ["ab\n"]).model
        let (window, view, vim) = try await mount(model, .vim)
        defer { window.close() }
        view.setSelectedRange(NSRange(location: 0, length: 0))
        press("R", on: view)
        try #require(vim.status?.mode == "replace")
        if undo { _ = model.performHistory(.undo) }
        view.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0), replacementRange: view.selectedRange())
        if !undo { model.storage.markdown = "ab\nweb\n" }
        await model.save()
        try #require(view.hasMarkedText())
        let suffix = undo ? "\n" : "\nweb\n"
        #expect(model.storage.markdown == "ab" + suffix)
        view.insertText("日", replacementRange: view.markedRange())
        #expect(vim.status?.mode == "replace")
        #expect(view.string == "日ab" + suffix)
        #expect(view.selectedRange() == NSRange(location: 1, length: 0))

        for (key, expected, caret) in [("x", "日xb", 2), ("y", "日xy", 3)] {
            press(key, on: view)
            await model.save()
            #expect(vim.status?.mode == "replace")
            #expect(view.string == expected + suffix)
            #expect(view.selectedRange() == NSRange(location: caret, length: 0))
            #expect(model.storage.markdown == view.string)
            #expect(model.state.markdown == view.string)
            #expect(model.editError == nil)
        }
        press("\u{1B}", on: view)
        press(".", on: view)
        await model.save()
        #expect(vim.status?.mode == "normal")
        #expect(view.string == "日x日xy" + suffix)
        #expect(view.selectedRange() == NSRange(location: 4, length: 0))
        #expect(model.state.markdown == view.string)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("Dot repeats only the composed letter and subsequent typing across Redo",
          arguments: ["é", "z"], ["", "x"])
    func repeatAfterRedo(restored: String, typed: String) async throws {
        let model = try await open(["A.", "A." + restored]).model
        await model.undo()
        let (window, view, vim) = try await mount(model, .vim)
        defer { window.close() }
        press("A", on: view)
        _ = model.performHistory(.redo)
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: view.selectedRange())
        await model.save()
        try #require(view.hasMarkedText())
        #expect(model.state.markdown == "A." + restored)

        view.insertText("é", replacementRange: view.markedRange())
        #expect(view.selectedRange() == NSRange(location: 4, length: 0))
        if !typed.isEmpty { press(typed, on: view) }
        let local = "é" + typed
        let first = "A." + restored + local
        #expect(vim.status?.mode == "insert")
        #expect(view.string == first)
        press("\u{1B}", on: view)
        press(".", on: view)
        await model.save()
        let expected = first + local
        #expect(vim.status?.mode == "normal")
        #expect(view.string == expected)
        #expect(view.selectedRange() == NSRange(location: expected.utf16.count - 1, length: 0))
        #expect(model.storage.markdown == expected)
        #expect(model.state.markdown == expected)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("Insert keeps both keys typed immediately after cancelling across Undo", arguments: ["", "Z"])
    func insertAfterCancellation(suffix: String) async throws {
        let model = try await open(["A." + suffix, "A. New" + suffix]).model
        let (window, view, vim) = try await mount(model, .vim)
        defer { window.close() }
        view.setSelectedRange(NSRange(location: 6, length: 0))
        press(suffix.isEmpty ? "A" : "i", on: view)
        _ = model.performHistory(.undo)
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: view.selectedRange())
        await model.save()
        try #require(view.hasMarkedText())
        #expect(model.state.markdown == "A." + suffix)
        view.setMarkedText("", selectedRange: NSRange(location: 0, length: 0), replacementRange: view.markedRange())
        #expect(!view.hasMarkedText())
        #expect(model.storage.hasOpenComposition)

        for (expected, caret) in [("A.x", 3), ("A.xx", 4)] {
            press("x", on: view)
            #expect(!model.storage.hasOpenComposition)
            #expect(vim.status?.mode == "insert")
            #expect(view.selectedRange() == NSRange(location: caret, length: 0))
            await model.save()
            #expect(view.string == expected + suffix)
            #expect(model.storage.markdown == view.string)
            #expect(model.state.markdown == view.string)
            #expect(model.editError == nil)
        }
        await model.close()
    }

    @Test("Typing immediately after cancellation keeps Undo and adds one step")
    func keyAfterCancellation() async throws {
        let model = try await open(["A.", "A. New"]).model
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        let mirror = model.makeMirror()
        view.setSelectedRange(NSRange(location: 6, length: 0))
        _ = model.performHistory(.undo)
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: view.selectedRange())
        await model.save()
        try #require(view.hasMarkedText())
        #expect(model.state.markdown == "A.")

        view.setMarkedText("", selectedRange: NSRange(location: 0, length: 0), replacementRange: view.markedRange())
        press("q", on: view)
        #expect(!model.storage.hasOpenComposition)
        #expect(view.string == "A.q")
        #expect(view.selectedRange() == NSRange(location: 3, length: 0))
        await model.save()
        #expect(model.storage.markdown == "A.q")
        #expect(model.state.markdown == "A.q")
        #expect(mirror.markdown == "A.q")
        #expect(model.editError == nil)
        await model.undo()
        #expect(model.storage.markdown == "A.")
        await model.redo()
        #expect(model.storage.markdown == "A.q")
        await model.close()
    }

    @Test("Undo then Redo under a marked letter puts the letter back only once")
    func reversedMoveDuringComposition() async throws {
        let model = try await open(["A.Z", "A.NewZ"]).model
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        view.setSelectedRange(NSRange(location: 3, length: 0))
        _ = model.performHistory(.undo)
        view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0), replacementRange: view.selectedRange())
        await model.save()
        #expect(model.state.markdown == "A.Z")
        await model.redo()
        #expect(model.state.markdown == "A.NewZ")
        try #require(view.hasMarkedText())
        view.insertText("é", replacementRange: view.markedRange())
        await model.save()
        #expect(model.state.markdown == "A.NéewZ")
        #expect(view.string == model.state.markdown)
        #expect(view.selectedRange() == NSRange(location: 4, length: 0))
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("an external change after Undo still merges by word while the letter stays open")
    func externalChangeAfterUndo() async throws {
        let model = try await open(["Alpha. Word", "Alpha. Word More"]).model
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        _ = model.performHistory(.undo)
        view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0),
                           replacementRange: NSRange(location: view.string.utf16.count, length: 0))
        await model.save()
        #expect(model.storage.markdown == "Alpha. Word")
        model.storage.markdown = "Alpha."
        try #require(view.hasMarkedText())
        view.insertText("é", replacementRange: view.markedRange())
        await model.save()
        #expect(model.state.markdown == "Alpha. Wordé")
        #expect(view.string == model.state.markdown)
        #expect(model.editError == nil)
        await model.close()
    }

    @Test("an overlap keeps the draft intact through another Undo or an incoming edit", arguments: [
        (["A.", "A. Two.", "A. Two. Three."], 11, nil, "A. Two. Thréee."),
        (["A. New.", "A.", "A. Mid."], 5, nil, "A. Miéd."),
        (["Alpha.", "Alpha. Undone1"], 10, "Alpha. Web", "Alpha. Undéone1"),
        (["Old.\n\nAlpha.", "Old.\n\nAlpha. Undone1"], 16, "New.\n\nAlpha. Web", "Old.\n\nAlpha. Undéone1"),
        (["Old.\nKeep.\nAlpha.", "Old.\nKeep.\nAlpha. Undone1"], 21, "New.\nKeep.\nAlpha. Web", "New.\nKeep.\nAlpha. Undéone1"),
        (["New.\nKeep.\nAlpha.", "Old.\nKeep.\nAlpha.", "Old.\nKeep.\nAlpha. Undone1"], 21,
         "New.\nKeep.\nAlpha. Web", "New.\nKeep.\nAlpha. Undéone1"),
    ] as [([String], Int, String?, String)])
    func overlapThenChange(versions: [String], at: Int, web: String?, expected: String) async throws {
        let model = try await open(versions).model
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0),
                           replacementRange: NSRange(location: at, length: 0))
        await model.undo()
        #expect(model.state.markdown == versions[versions.count - 2])
        if let web {
            let base = versions[versions.count - 1]
            let typed = (base as NSString).replacingCharacters(in: NSRange(location: at, length: 0), with: "é")
            #expect(RectoTextStorage.replaying([typed], typedOver: base, onto: web) == [expected])
            model.storage.markdown = web
            #expect(model.storage.markdown == web)
        }
        if versions.count == 3 {
            await model.undo()
            #expect(model.storage.markdown == versions[0])
        }
        try #require(view.hasMarkedText())
        view.insertText("é", replacementRange: view.markedRange())
        await model.save()
        #expect(model.state.markdown == expected)
        #expect(view.string == expected)
        #expect(view.selectedRange() == NSRange(location: at + 1, length: 0))
        #expect(model.editError?.contains("Undo") == true)
        #expect(try await Set(versions).isSubset(of: history(of: model)))
        await model.undo()
        #expect(model.state.markdown == versions[0])
        await model.close()
    }

    @Test("a held key and a letter committed between two queued Undos or after both keep their places",
          arguments: [false, true], [false, true])
    func queuedKeyAndComposition(between: Bool, immediate: Bool) async throws {
        let world = try await open(["Alpha", "Alpha One", "Alpha One Two"])
        let model = world.model
        let mirror = model.makeMirror()
        let (window, view, _) = try await mount(model, .raw, in: mirror)
        defer { window.close() }
        await whileStoreIsBusy(world.store) {
            _ = model.performHistory(.undo)
            _ = model.performHistory(.undo)
            view.insertText("q", replacementRange: NSRange(location: 13, length: 0))
            if !immediate { await settle(window) }
            #expect(view.string == "Alpha One Twoq")
            #expect(model.storage.markdown == view.string)
            view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0),
                               replacementRange: NSRange(location: 14, length: 0))
        }
        try #require(view.hasMarkedText())
        if between {
            commitBeforeNextMove(in: model, view: view)
        } else {
            await model.save()
            #expect(model.state.markdown == "Alphaq")
            try #require(view.hasMarkedText())
            view.insertText("é", replacementRange: view.markedRange())
        }
        await model.save()
        #expect(!view.hasMarkedText())
        #expect(model.state.markdown == "Alphaqé")
        #expect(model.storage.markdown == "Alphaqé")
        #expect(mirror.markdown == "Alphaqé")
        #expect(view.string == "Alphaqé")
        #expect(view.selectedRange() == NSRange(location: 7, length: 0))
        #expect(model.editError == nil)
        await model.close()
    }

    private func commitBeforeNextMove(in model: CloudDocumentModel, view: NSTextView) {
        withObservationTracking { _ = model.state } onChange: {
            MainActor.assumeIsolated {
                if model.readyEditCount == 1 {
                    #expect(model.state.markdown == "Alpha One")
                    #expect(view.hasMarkedText())
                    view.insertText("é", replacementRange: view.markedRange())
                    #expect(view.string == "Alpha One Twoqé")
                } else {
                    commitBeforeNextMove(in: model, view: view)
                }
            }
        }
    }

    @Test("placement after a web merge returns a valid UTF-16 caret before AppKit adjusts it")
    func emojiPlacement() throws {
        let placed = try #require(CloudDocumentModel.placeComposition(
            "Web A 🎓🎩", replacing: nil, typedOver: "Web A 🎩", onto: "Web A 🎩."))
        #expect(placed.text == "Web A 🎓🎩.")
        #expect(placed.range == NSRange(location: 6, length: 0))
        #expect(placed.caret == 8)
        #expect(Range(NSRange(location: placed.caret, length: 0), in: placed.text) != nil)
    }

    @Test("a web change then Undo leaves the caret between emoji with the same high surrogate")
    func emojiAfterWebChange() async throws {
        let model = try await open(["Web A 🎩.", "A 🎩"]).model
        let (window, view, _) = try await mount(model, .raw)
        defer { window.close() }
        view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0),
                           replacementRange: NSRange(location: 2, length: 0))
        model.storage.markdown = "Web A 🎩"
        await model.undo()
        #expect(model.storage.markdown == "Web A 🎩.")
        try #require(view.hasMarkedText())
        view.insertText("🎓", replacementRange: view.markedRange())
        await model.save()
        #expect(model.state.markdown == "Web A 🎓🎩.")
        #expect(view.string == model.state.markdown)
        #expect(view.selectedRange() == NSRange(location: 8, length: 0))
        #expect(Range(view.selectedRange(), in: view.string) != nil)
        await model.close()
    }

    private func mount(
        _ model: CloudDocumentModel, _ presentation: Presentation, in pane: RectoTextStorage? = nil
    ) async throws -> (NSWindow, NSTextView, RectoVimController) {
        let storage = pane ?? model.storage
        let vim = RectoVimController()
        vim.history = model
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: RectoEditorView(
            storage: storage, styler: MarkdownStyler(presentation: presentation, theme: .twilight, undo: .external),
            onAttach: { if presentation == .vim { vim.attach(to: $0) } },
            onEdit: { model.accept($0, from: storage) }))
        window.makeKeyAndOrderFront(nil)
        await settle(window)
        let view = try #require(storage.textView.nsTextView)
        #expect(window.makeFirstResponder(view))
        return (window, view, vim)
    }

    private func press(_ key: String, on view: NSTextView) {
        guard let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: view.window?.windowNumber ?? 0,
            context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: 0)
        else { return }
        view.keyDown(with: event)
    }

    private func nextRunLoopIdle() async {
        await withCheckedContinuation { continuation in
            let observer = CFRunLoopObserverCreateWithHandler(
                kCFAllocatorDefault, CFRunLoopActivity.beforeWaiting.rawValue, false, 1
            ) { _, _ in continuation.resume() }
            CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        }
    }

    private func settle(_ window: NSWindow) async {
        for _ in 0..<2 {
            await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
            window.contentView?.layoutSubtreeIfNeeded()
        }
    }
}
