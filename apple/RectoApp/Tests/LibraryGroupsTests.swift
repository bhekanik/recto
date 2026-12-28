import Foundation
import RectoStore
import Testing
@testable import Recto

@Suite("Library groups and search")
struct LibraryGroupsTests {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/London")!
        return calendar
    }()

    /// Noon, Thursday 24 September 2026, London.
    private var now: Date {
        calendar.date(from: DateComponents(year: 2026, month: 9, day: 24, hour: 12))!
    }

    private func document(_ id: String, _ title: String, daysAgo: Double, text: String = "") -> DocumentRecord {
        let updated = now.addingTimeInterval(-daysAgo * 86_400).timeIntervalSince1970 * 1000
        return DocumentRecord(
            localId: id, title: title, markdown: text, wordCount: 0,
            localHeadNodeId: "head-\(id)", updatedAt: updated, createdAt: updated)
    }

    @Test("most recent first, bucketed by when it was edited")
    func grouping() {
        let documents = [
            document("june", "June notes", daysAgo: 100),
            document("today", "This morning", daysAgo: 0.1),
            document("yesterday", "Last night", daysAgo: 1),
            document("week", "Monday", daysAgo: 3),
            document("month", "Early September", daysAgo: 20),
            document("lastYear", "Old", daysAgo: 400),
        ]
        let groups = LibraryGroups.groups(documents, now: now, calendar: calendar)
        #expect(groups.map(\.title) == [
            "Today", "Yesterday", "Previous 7 days", "Previous 30 days", "June", "August 2025",
        ])
        #expect(groups.map { $0.documents.map(\.localId) } == [
            ["today"], ["yesterday"], ["week"], ["month"], ["june"], ["lastYear"],
        ])
    }

    @Test("search matches every word in the title or text, ignoring case and accents")
    func search() {
        let documents = [
            document("a", "Café — second draft", daysAgo: 0),
            document("b", "Reading list", daysAgo: 0, text: "Notes on quiet software"),
            document("c", "Weekly letter", daysAgo: 0),
        ]
        func ids(_ query: String) -> [String] {
            LibraryGroups.groups(documents, matching: query, now: now, calendar: calendar)
                .flatMap(\.documents).map(\.localId).sorted()
        }
        #expect(ids("") == ["a", "b", "c"])
        #expect(ids("cafe DRAFT") == ["a"])
        #expect(ids("quiet") == ["b"], "the text counts, not just the title")
        #expect(ids("letter draft").isEmpty, "every word has to match")
    }

    @Test("search model runs off MainActor, matches title and body, and clears instantly when empty")
    @MainActor
    func asyncSearchAndInstantClear() async throws {
        let documents = [
            document("a", "Café — second draft", daysAgo: 0, text: "Opening line"),
            document("b", "Reading list", daysAgo: 0, text: "Notes on quiet software"),
            document("c", "Weekly letter", daysAgo: 1, text: "Nothing matching"),
        ]
        let model = LibrarySearchModel()
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b", "c"])

        #expect(model.isAwaitingResults(for: "quiet list"))
        await model.run(documents: documents, query: "quiet list", debounce: .milliseconds(20), now: now, calendar: calendar)
        #expect(!model.isAwaitingResults(for: "quiet list"))
        #expect(model.displayedGroups(documents: documents, query: "quiet list").flatMap(\.documents).map(\.localId) == ["b"])

        let staleTask = Task {
            await model.run(documents: documents, query: "letter", debounce: .milliseconds(200), now: now, calendar: calendar)
        }
        staleTask.cancel()
        #expect(await staleTask.value == nil)
        #expect(model.displayedGroups(documents: documents, query: "quiet list").flatMap(\.documents).map(\.localId) == ["b"])

        model.clearIfEmpty("", documents: documents)
        #expect(!model.isAwaitingResults(for: ""))
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b", "c"])
    }

    @Test("document signature invalidates empty and active search caches on convexId, syncState, and same-length draft changes")
    @MainActor
    func signatureTracksSyncAndDraftMetadata() async {
        let initial = document("a", "Draft", daysAgo: 0, text: "alpha")
        let model = LibrarySearchModel()
        model.clearIfEmpty("", documents: [initial])

        let initialKey = LibrarySearchModel.key(documents: [initial], query: "alpha")
        #expect(model.displayedGroups(documents: [initial], query: "").flatMap(\.documents).first?.convexId == nil)
        #expect(model.displayedGroups(documents: [initial], query: "").flatMap(\.documents).first?.syncState == .pending)

        var synced = initial
        synced.convexId = "cx-1"
        synced.syncState = .failed
        #expect(LibrarySearchModel.key(documents: [synced], query: "alpha") != initialKey)
        let refreshed = model.displayedGroups(documents: [synced], query: "").flatMap(\.documents)
        #expect(refreshed.first?.convexId == "cx-1")
        #expect(refreshed.first?.syncState == .failed)

        model.clearIfEmpty("", documents: [synced])
        var syncedClear = synced
        syncedClear.syncState = .synced
        #expect(model.displayedGroups(documents: [syncedClear], query: "").flatMap(\.documents).first?.syncState == .synced)

        var drafted = syncedClear
        drafted.draftMarkdown = "alpha"
        drafted.draftRevision = syncedClear.draftRevision + 1

        var edited = drafted
        edited.draftMarkdown = "bravo"
        edited.draftRevision = drafted.draftRevision + 1
        #expect(drafted.draftMarkdown?.utf8.count == edited.draftMarkdown?.utf8.count)
        #expect(edited.updatedAt == drafted.updatedAt)
        #expect(LibrarySearchModel.key(documents: [edited], query: "bravo") != LibrarySearchModel.key(documents: [drafted], query: "bravo"))

        await model.run(documents: [drafted], query: "bravo", debounce: .zero, now: now, calendar: calendar)
        #expect(model.displayedGroups(documents: [drafted], query: "bravo").isEmpty)
        await model.run(documents: [edited], query: "bravo", debounce: .zero, now: now, calendar: calendar)
        #expect(model.displayedGroups(documents: [edited], query: "bravo").flatMap(\.documents).map(\.localId) == ["a"])
    }

    @Test("stale search runs cannot overwrite newer or cleared queries and cancellation exits cleanly")
    @MainActor
    func generationGuardAndCancellation() async {
        let documents = [
            document("a", "Alpha notes", daysAgo: 0, text: "First body"),
            document("b", "Beta notes", daysAgo: 0, text: "Second body"),
        ]
        let model = LibrarySearchModel()

        let slow = Task {
            await model.run(documents: documents, query: "alpha", debounce: .milliseconds(120), now: now, calendar: calendar)
        }
        try? await Task.sleep(for: .milliseconds(15))
        await model.run(documents: documents, query: "beta", debounce: .zero, now: now, calendar: calendar)
        #expect(await slow.value == nil)
        #expect(model.resolvedQuery == "beta")
        #expect(model.displayedGroups(documents: documents, query: "beta").flatMap(\.documents).map(\.localId) == ["b"])

        let slowBeforeClear = Task {
            await model.run(documents: documents, query: "alpha", debounce: .milliseconds(120), now: now, calendar: calendar)
        }
        try? await Task.sleep(for: .milliseconds(15))
        model.clearIfEmpty("", documents: documents)
        #expect(await slowBeforeClear.value == nil)
        #expect(model.resolvedQuery == "")
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b"])

        let bulk = (0..<250).map { index in
            document("d\(index)", "Item \(index)", daysAgo: 0, text: String(repeating: "needle ", count: 200))
        }
        let cancelled = Task {
            await model.run(documents: bulk, query: "needle", debounce: .zero, now: now, calendar: calendar)
        }
        cancelled.cancel()
        #expect(await cancelled.value == nil)
        #expect(model.resolvedQuery == "")

        let scan = Task.detached {
            try? await Task.sleep(for: .milliseconds(50))
            return LibraryGroups.groups(bulk, matching: "needle", now: now, calendar: calendar)
        }
        scan.cancel()
        #expect(await scan.value.isEmpty)
    }

    @Test("superseded submit run returns nil instead of letting caller select an earlier query match")
    @MainActor
    func supersededSubmitRunReturnsNilInsteadOfStaleMatch() async {
        let filler = (0..<2500).map { index in
            document("f\(index)", "Filler \(index)", daysAgo: 2, text: String(repeating: "plain text ", count: 20))
        }
        let xDoc = document("x", "Alphabet", daysAgo: 0.01, text: "Earlier match")
        let yDoc = document("y", "Alpha notes", daysAgo: 0.02, text: "Target match")
        let documents = [xDoc, yDoc] + filler

        var updatedY = yDoc
        updatedY.syncState = .synced
        let updatedDocuments = [xDoc, updatedY] + filler

        let model = LibrarySearchModel()
        let initial = await model.run(documents: documents, query: "alph", debounce: .zero, now: now, calendar: calendar)
        #expect(initial?.first?.documents.first?.localId == "x")

        let submit = Task {
            await model.run(documents: documents, query: "alpha n", debounce: .zero, now: now, calendar: calendar)
        }
        await Task.yield()
        let superseding = Task {
            await model.run(documents: updatedDocuments, query: "alpha n", debounce: .milliseconds(50), now: now, calendar: calendar)
        }
        await Task.yield()

        let submitResult = await submit.value
        #expect(submitResult == nil)
        let latestResult = await superseding.value
        #expect(latestResult?.first?.documents.first?.localId == "y")
        #expect(model.displayedGroups(documents: updatedDocuments, query: "alpha n").first?.documents.first?.localId == "y")
    }

    @Test("cancelled empty-query run does not wipe cached unfiltered sidebar groups")
    @MainActor
    func cancelledEmptyRunDoesNotWipeSidebarCache() async {
        let documents = [
            document("a", "Alpha notes", daysAgo: 0, text: "First body"),
            document("b", "Beta notes", daysAgo: 1, text: "Second body"),
        ]
        let model = LibrarySearchModel()
        model.clearIfEmpty("", documents: documents)
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b"])

        let cancelledRun = Task { @MainActor in
            await model.run(documents: documents, query: "", debounce: .zero, now: now, calendar: calendar)
        }
        cancelledRun.cancel()
        #expect(await cancelledRun.value == nil)
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b"])

        let cancelledClear = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(50))
            model.clearIfEmpty("", documents: documents)
        }
        cancelledClear.cancel()
        await cancelledClear.value
        #expect(model.displayedGroups(documents: documents, query: "").flatMap(\.documents).map(\.localId) == ["a", "b"])
    }
}
