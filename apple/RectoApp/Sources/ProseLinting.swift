import Observation
import RectoCoreJS
import RectoEditor
import SwiftUI

struct WritingFix: Decodable, Sendable {
    let from, to: Int
    let text, label, suggestion: String
}

struct WritingIssue: Decodable, Identifiable, Sendable {
    struct Example: Decodable, Sendable {
        let before, after: String
    }

    let from, to: Int
    let id, key, category, label, rule, ruleLabel, text, message: String
    let fixes: [WritingFix]
    let example: Example?

    var range: NSRange { NSRange(location: from, length: to - from) }
    var group: String { rule + "\n" + text.lowercased() }
    var correctness: Bool { ["spelling", "grammar", "punctuation"].contains(category) }
    var dictionaryWord: String? {
        guard rule == "SpellCheck" else { return nil }
        let word = text.replacingOccurrences(of: "['’]s?$", with: "", options: .regularExpression)
        return word.isEmpty || word.utf16.count > 64 ? nil : word
    }
}

struct WritingReport: Decodable, Sendable {
    struct Stats: Decodable, Sendable {
        let grade: Double?
        let characters, words, sentences, paragraphs, hard, veryHard: Int
    }

    let issues: [WritingIssue]
    let stats: Stats?
    let summary: String?
    let engine: String
}

@MainActor
@Observable
final class ProseLint {
    var isOpen = false
    var busy = false
    var failed = false
    var retry = 0
    var report: WritingReport?
    var selected: String?
    var notice: String?
    var undoAction: (() -> Void)?
    var pieceLanguage = ""
    private(set) var issues: [WritingIssue] = []
    private(set) var dismissed: [String] = []
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var count: Int { issues.count }
    @ObservationIgnored weak var chrome: EditorHostController?
    @ObservationIgnored weak var decorations: RectoDecorationController?
    @ObservationIgnored private var source = ""
    @ObservationIgnored private var document = ""
    @ObservationIgnored private var fallback = false
    @ObservationIgnored private var advanceFrom: String?

    func start(_ markdown: String, documentId: String, active: Bool) {
        if document != documentId {
            document = documentId
            dismissed = defaults.stringArray(forKey: "writing.dismissed." + document) ?? []
            undoAction = nil
            selected = nil
            notice = nil
            advanceFrom = nil
        }
        if let advanceFrom, !advanceFrom.utf16.elementsEqual(markdown.utf16) { self.advanceFrom = nil }
        source = markdown
        pieceLanguage = WritingPreferences.Variety.normalizedPieceTag(Frontmatter.parse(markdown)?.lang)
        busy = active
        failed = false
        report = nil
        updateMarks()
    }

    func finish(_ next: WritingReport?, spelling: Bool, inactive: Bool = false) {
        busy = false
        report = next
        failed = !inactive && (next == nil || next?.engine == "unavailable")
        let useFallback = spelling && (failed || next?.engine == "not-english")
        if useFallback != fallback {
            fallback = useFallback
            chrome?.useSystemSpelling(useFallback)
        }
        updateMarks()
        if let selected, !issues.contains(where: { $0.id == selected }) {
            self.selected = nil
        }
        if advanceFrom != nil, isOpen, current {
            selected = nil
            step(1)
        }
        advanceFrom = nil
    }

    private func updateMarks() {
        let hidden = Set(dismissed)
        issues = report?.issues.filter { !hidden.contains($0.key) } ?? []
        decorations?.lintMarks = issues.map {
            .init(range: $0.range, category: $0.category, message: $0.message)
        }
    }

    func disableRule(_ rule: String, in settings: StudioSettings) {
        let previous = settings.checksOff
        let updated = WritingPreferences.clean(previous + [rule], dictionary: false)
        guard updated != previous else { return }
        settings.checksOff = updated
        undoAction = { [weak settings] in
            guard let settings else { return }
            if settings.checksOff == updated {
                settings.checksOff = previous
            } else {
                settings.checksOff.removeAll { $0 == rule }
            }
        }
    }

    func hide(_ group: [WritingIssue]) {
        let old = dismissed
        setDismissed(Array((old + group.map(\.key)).suffix(2000)))
        undoAction = { [weak self] in self?.setDismissed(old) }
        if !issues.contains(where: { $0.id == selected }) { selected = nil }
    }

    func setDismissed(_ keys: [String]) {
        dismissed = keys
        let key = "writing.dismissed." + document
        if keys.isEmpty { defaults.removeObject(forKey: key) }
        else { defaults.set(keys, forKey: key) }
        updateMarks()
    }

    func pick(at location: Int) {
        guard let issue = issues.first(where: { NSLocationInRange(location, $0.range) }), current else { return }
        selected = issue.id
        isOpen = true
    }

    func step(_ delta: Int) {
        isOpen = true
        guard !issues.isEmpty else { return }
        let start = chrome?.seam?.selectedRange.location ?? 0
        let index: Int
        if let here = issues.firstIndex(where: { $0.id == selected }) {
            index = (here + delta + count) % count
        } else if delta < 0 {
            index = issues.lastIndex { $0.from < start } ?? count - 1
        } else {
            index = issues.firstIndex { $0.from >= start } ?? 0
        }
        reveal(issues[index])
    }

    func reveal(_ issue: WritingIssue) {
        guard current, issues.contains(where: { $0.id == issue.id }) else { return }
        selected = issue.id
        chrome?.jump(to: issue.range)
    }

    private var current: Bool {
        guard let live = chrome?.writingController.markdown else { return false }
        return live.utf16.elementsEqual(source.utf16)
    }

    func apply(_ fixes: [WritingFix]) {
        guard current, let chrome, let patch = Self.patch(fixes, in: source),
              chrome.writingController.replace(patch.range, with: patch.text,
                selection: NSRange(location: patch.range.location + patch.text.utf16.count, length: 0),
                actionName: "Writing correction") else {
            notice = "The draft changed or the editor refused this correction. Check the text again."
            return
        }
        advanceFrom = selected == nil ? nil : chrome.writingController.markdown
        notice = nil
        undoAction = nil
        report = nil
        updateMarks()
    }

    static func patch(_ fixes: [WritingFix], in source: String) -> (range: NSRange, text: String)? {
        let ordered = fixes.sorted { $0.from < $1.from }
        guard let first = ordered.first, let last = ordered.last, first.from >= 0,
              last.to <= source.utf16.count else { return nil }
        var end = first.from
        let original = source as NSString
        var replacement = ""
        for fix in ordered {
            guard fix.from >= end, fix.from <= fix.to, fix.to <= last.to else { return nil }
            replacement += original.substring(with: NSRange(location: end, length: fix.from - end)) + fix.text
            end = fix.to
        }
        return (NSRange(location: first.from, length: last.to - first.from), replacement)
    }
}

struct LintTracker: View {
    typealias Linter = @Sendable (String, WritingPreferences) async throws -> WritingReport

    let storage: RectoTextStorage
    let settings: StudioSettings
    let decorations: RectoDecorationController
    let result: ProseLint
    let isLintable: Bool
    var chrome: EditorHostController?
    var linter: Linter = { markdown, preferences in
        let json = try await WritingChecker.shared.check(markdown, options: preferences.options())
        return try JSONDecoder().decode(WritingReport.self, from: Data(json.utf8))
    }

    var body: some View {
        let markdown = storage.markdown
        let options = WritingPreferences(settings)
        let active = (options.lint || options.spellcheck) && isLintable
        Color.clear
            .frame(width: 0, height: 0)
            .accessibilityHidden(true)
            .task(id: LintInput(markdown: markdown, document: storage.documentId, active: active,
                                options: options, retry: result.retry)) {
                result.chrome = chrome
                chrome?.checker = result
                result.decorations = decorations
                result.start(markdown, documentId: storage.documentId, active: active)
                guard active else {
                    if !isLintable { result.isOpen = false }
                    result.finish(nil, spelling: false, inactive: true)
                    return
                }
                do {
                    try await Task.sleep(for: .milliseconds(400))
                    let report = try await linter(markdown, options)
                    try Task.checkCancellation()
                    result.finish(report, spelling: options.spellcheck)
                } catch {
                    guard !Task.isCancelled else { return }
                    result.finish(nil, spelling: options.spellcheck)
                }
            }
    }
}

private struct LintInput: Equatable {
    let markdown, document: String
    let active: Bool
    let options: WritingPreferences
    let retry: Int

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.active == rhs.active && lhs.document == rhs.document && lhs.options == rhs.options
            && lhs.retry == rhs.retry && lhs.markdown.utf16.elementsEqual(rhs.markdown.utf16)
    }
}
