import Foundation
import Observation
import RectoCoreJS

/// One row of the palette.
struct PaletteItem: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case action(String)
        case document(localId: String)
        /// A document heading, for the `go-to-heading` finder.
        case heading(OutlineHeading)
    }

    enum Detail: Equatable, Sendable {
        /// A keyboard hint, drawn as a key cap.
        case shortcut(String)
        /// Plain trailing text, e.g. a document's word count.
        case text(String)
    }

    let id: String
    let kind: Kind
    let label: String
    let detail: Detail?
    var aliases: [String] = []
    var section: String?
}

extension PaletteItem {
    init(action: CommandAction, isOn: Bool? = nil) {
        let shortcut = CommandRegistry.shortcut(for: action.id)
        let state = action.toggle == nil ? isOn : nil
        self.init(
            id: action.id,
            kind: .action(action.id),
            label: action.title(isOn: isOn),
            detail: shortcut.isEmpty ? state.map { .text($0 ? "On" : "Off") } : .shortcut(shortcut),
            aliases: [action.label] + action.aliases,
            section: action.section.rawValue
        )
    }
}

/// A command that can't run now: why, and the command that would let it.
struct BlockedPaletteItem: Equatable, Sendable {
    let item: PaletteItem
    let reason: String
    var fix: String?
}

struct PaletteSection: Equatable, Sendable {
    let title: String
    let items: [PaletteItem]
}

/// The palette's state, without any of its window: the query, what it leaves
/// visible, and which row is selected. A query ranks every item into one list
/// as the web does (`lib/keyboard/palette-search.ts`), and the selection wraps.
@MainActor
@Observable
final class PaletteModel {
    var query = "" {
        didSet {
            guard query != oldValue else { return }
            visibleSections = Self.filter(sections, query: query)
            notice = nil
            if visibleSections.isEmpty { explainNoMatch() }
            selectedIndex = 0
        }
    }

    private(set) var visibleSections: [PaletteSection]
    /// Said above the list when the query names nothing that can run.
    private(set) var notice: String?
    /// Index into ``visibleItems``.
    private(set) var selectedIndex = 0

    @ObservationIgnored private let sections: [PaletteSection]
    @ObservationIgnored private let blocked: [BlockedPaletteItem]
    @ObservationIgnored private let onRun: (PaletteItem) -> Void
    @ObservationIgnored private let onClose: () -> Void

    init(sections: [PaletteSection], blocked: [BlockedPaletteItem] = [], run: @escaping (PaletteItem) -> Void, close: @escaping () -> Void) {
        self.sections = sections
        self.blocked = blocked
        onRun = run
        onClose = close
        visibleSections = sections
    }

    var visibleItems: [PaletteItem] { visibleSections.flatMap(\.items) }

    var selectedItem: PaletteItem? {
        let items = visibleItems
        return items.indices.contains(selectedIndex) ? items[selectedIndex] : nil
    }

    var hasMatches: Bool { !visibleSections.isEmpty }

    private func explainNoMatch() {
        guard let best = PaletteSearch.rank(blocked.map(\.item), query: query).first,
              let match = blocked.first(where: { $0.item.id == best.id }) else {
            notice = "Nothing matches “\(query.trimmingCharacters(in: .whitespaces))”."
            return
        }
        let name = match.item.label.replacingOccurrences(of: "…", with: "")
        notice = "“\(name)” isn’t available now. \(match.reason)"
        if let fix = sections.flatMap(\.items).first(where: { $0.id == match.fix }) {
            visibleSections = [PaletteSection(title: "Do this first", items: [fix])]
        }
    }

    func moveSelection(by delta: Int) {
        let count = visibleItems.count
        guard count > 0 else { return }
        selectedIndex = ((selectedIndex + delta) % count + count) % count
    }

    func select(_ item: PaletteItem) {
        guard let index = visibleItems.firstIndex(of: item) else { return }
        selectedIndex = index
    }

    /// Return on the keyboard, or a click on a row. Runs inside the gesture,
    /// then closes, so an action that needs the window (copy) still has it.
    func run(_ item: PaletteItem) {
        onRun(item)
        onClose()
    }

    func runSelected() {
        guard let selectedItem else { return }
        run(selectedItem)
    }

    func cancel() {
        onClose()
    }

    static func filter(_ sections: [PaletteSection], query: String) -> [PaletteSection] {
        guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { return sections }
        let items = PaletteSearch.rank(sections.flatMap(\.items), query: query)
        return items.isEmpty ? [] : [PaletteSection(title: "Results", items: items)]
    }
}

enum PaletteSearch {
    private static let labelStart = 10.0
    private static let labelWord = 8.0
    private static let aliasWord = 5.0
    private static let sectionWord = 2.0
    private static let documentPenalty = 1.0
    private static let wholePhrase = 6.0
    private static let limit = 40

    static func rank(_ items: [PaletteItem], query: String) -> [PaletteItem] {
        let terms = words(query)
        var matches: [(index: Int, score: Double)] = []
        for (index, item) in items.enumerated() {
            let score = score(item, terms: terms)
            if score > 0 { matches.append((index, score)) }
        }
        matches.sort { $0.score == $1.score ? $0.index < $1.index : $0.score > $1.score }
        return matches.prefix(limit).map { items[$0.index] }
    }

    private static func score(_ item: PaletteItem, terms: [String]) -> Double {
        guard !terms.isEmpty else { return 0 }
        let label = words(item.label)
        let aliases = item.aliases.map(words)
        let section = item.section.map(words) ?? []
        var total = 0.0
        for term in terms {
            if let index = label.firstIndex(where: { $0.hasPrefix(term) }) {
                total += index == 0 ? labelStart : labelWord
            } else if aliases.contains(where: { $0.contains { $0.hasPrefix(term) } }) {
                total += aliasWord
            } else if section.contains(where: { $0.hasPrefix(term) }) {
                total += sectionWord
            } else {
                return 0
            }
        }
        let phrase = terms.joined(separator: " ")
        let exact = " \(label.joined(separator: " "))".contains(" \(phrase)") || aliases.contains(terms)
        let isDocument = if case .document = item.kind { true } else { false }
        return total / Double(terms.count) + (exact ? wholePhrase : 0) - (isDocument ? documentPenalty : 0)
    }

    private static func words(_ text: String) -> [String] {
        text.lowercased().decomposedStringWithCompatibilityMapping.unicodeScalars
            .filter { !CharacterSet.nonBaseCharacters.contains($0) }
            .split { !CharacterSet.alphanumerics.contains($0) }
            .map { String(String.UnicodeScalarView($0)) }
    }
}
