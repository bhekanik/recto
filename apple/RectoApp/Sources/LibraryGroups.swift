import Foundation
import Observation
import RectoStore

/// The sidebar's documents, filtered by the search field and grouped by when
/// they were last edited: Today, Yesterday, Previous 7 days, Previous 30
/// days, then one group per month. Most recent first within each group.
enum LibraryGroups {
    struct Group: Equatable, Sendable {
        let title: String
        let documents: [DocumentRecord]
    }

    static func groups(
        _ documents: [DocumentRecord],
        matching query: String = "",
        now: Date = .now,
        calendar: Calendar = .current
    ) -> [Group] {
        let words = query.split(whereSeparator: \.isWhitespace)
        let matching: [DocumentRecord]
        if words.isEmpty {
            matching = documents.sorted { $0.updatedAt > $1.updatedAt }
        } else {
            var filtered: [DocumentRecord] = []
            for document in documents {
                if Task.isCancelled { return [] }
                if matches(document, words: words) {
                    filtered.append(document)
                }
            }
            if Task.isCancelled { return [] }
            matching = filtered.sorted { $0.updatedAt > $1.updatedAt }
        }
        var order: [String] = []
        var buckets: [String: [DocumentRecord]] = [:]
        for document in matching {
            if !words.isEmpty, Task.isCancelled { return [] }
            let title = bucket(for: Date(timeIntervalSince1970: document.updatedAt / 1000), now: now, calendar: calendar)
            if buckets[title] == nil { order.append(title) }
            buckets[title, default: []].append(document)
        }
        return order.map { Group(title: $0, documents: buckets[$0] ?? []) }
    }

    /// Every word of the query appears in the title or the text, ignoring case
    /// and accents: "cafe draft" finds "Café — second draft".
    static func matches(_ document: DocumentRecord, _ query: String) -> Bool {
        let words = query.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return true }
        return matches(document, words: words)
    }

    private static func matches(_ document: DocumentRecord, words: [Substring]) -> Bool {
        var remaining: [Substring] = []
        for word in words {
            if document.title.range(of: word, options: [.caseInsensitive, .diacriticInsensitive]) == nil {
                remaining.append(word)
            }
        }
        guard !remaining.isEmpty else { return true }
        let body = document.draftMarkdown ?? document.markdown
        return remaining.allSatisfy {
            body.range(of: $0, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }

    private static func bucket(for date: Date, now: Date, calendar: Calendar) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
           calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday" }
        let startOfToday = calendar.startOfDay(for: now)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: startOfToday).day ?? 0
        if days < 7 { return "Previous 7 days" }
        if days < 30 { return "Previous 30 days" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return date.formatted(sameYear ? .dateTime.month(.wide) : .dateTime.month(.wide).year())
    }
}

@MainActor
@Observable
final class LibrarySearchModel {
    struct DocumentSignature: Equatable, Sendable {
        let localId: String
        let convexId: String?
        let title: String
        let titleMode: TitleMode
        let syncState: SyncState
        let updatedAt: Double
        let wordCount: Int
        let head: String
        let draftRevision: Int
        let deletedAt: Double?
        let markdownLength: Int
        let draftLength: Int

        init(_ document: DocumentRecord) {
            localId = document.localId
            convexId = document.convexId
            title = document.title
            titleMode = document.titleMode
            syncState = document.syncState
            updatedAt = document.updatedAt
            wordCount = document.wordCount
            head = document.localHeadNodeId
            draftRevision = document.draftRevision
            deletedAt = document.deletedAt
            markdownLength = document.markdown.utf8.count
            draftLength = document.draftMarkdown?.utf8.count ?? -1
        }
    }

    struct SearchKey: Equatable, Sendable {
        let query: String
        let signatures: [DocumentSignature]
    }

    private(set) var groups: [LibraryGroups.Group] = []
    private(set) var resolvedQuery = ""
    @ObservationIgnored private var generation: UInt64 = 0
    @ObservationIgnored private var unfilteredSignatures: [DocumentSignature] = []
    @ObservationIgnored private var unfilteredGroups: [LibraryGroups.Group] = []

    static func key(documents: [DocumentRecord], query: String) -> SearchKey {
        SearchKey(
            query: query.trimmingCharacters(in: .whitespacesAndNewlines),
            signatures: documents.map(DocumentSignature.init)
        )
    }

    func displayedGroups(documents: [DocumentRecord], query: String) -> [LibraryGroups.Group] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            let signatures = documents.map(DocumentSignature.init)
            if signatures == unfilteredSignatures { return unfilteredGroups }
            return LibraryGroups.groups(documents, matching: "")
        }
        return groups
    }

    func isAwaitingResults(for query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && resolvedQuery != trimmed
    }

    func clearIfEmpty(_ query: String, documents: [DocumentRecord]) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.isEmpty else { return }
        generation &+= 1
        let signatures = documents.map(DocumentSignature.init)
        let computed = LibraryGroups.groups(documents, matching: "")
        unfilteredSignatures = signatures
        unfilteredGroups = computed
        groups = computed
        resolvedQuery = ""
    }

    @discardableResult
    func run(
        documents: [DocumentRecord],
        query: String,
        debounce: Duration = .milliseconds(150),
        now: Date = .now,
        calendar: Calendar = .current
    ) async -> [LibraryGroups.Group]? {
        guard !Task.isCancelled else { return nil }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            clearIfEmpty(query, documents: documents)
            return unfilteredGroups
        }
        generation &+= 1
        let ticket = generation
        if debounce > .zero {
            do { try await Task.sleep(for: debounce) }
            catch { return nil }
        }
        guard !Task.isCancelled, generation == ticket else { return nil }
        let worker = Task.detached(priority: .userInitiated) {
            LibraryGroups.groups(documents, matching: trimmed, now: now, calendar: calendar)
        }
        let computed = await withTaskCancellationHandler {
            await worker.value
        } onCancel: {
            worker.cancel()
        }
        guard !Task.isCancelled, !worker.isCancelled, generation == ticket else { return nil }
        groups = computed
        resolvedQuery = trimmed
        return computed
    }
}
