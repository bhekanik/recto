//
//  RectoDecorationController.swift
//  RectoEditor
//

import AppKit
import MarkdownEngine

/// Display-only marks over the source: focus dimming and prose-lint
/// underlines (plan 024 C3). Nothing here touches the Markdown, the selection,
/// Find, copy output or undo.
///
/// Dimming has two layers. Layout fragments wholly outside the lit text draw
/// at the engine's dim alpha (`MarkdownEditorController.focusLitRange`), which
/// dims the bullets, checkboxes and images they paint themselves. In sentence
/// scope the lit fragments can also hold the neighbouring sentences, and those
/// are dimmed with a TextKit 2 rendering attribute, which colors text without
/// affecting layout. Lint underlines are drawn by the engine's fragments
/// (`MarkdownEditorController.underlines`): TextKit 2 does not reliably draw
/// underline rendering attributes (FB9692714).
@MainActor
public final class RectoDecorationController: NSObject {
    public struct LintMark: Equatable, Sendable {
        public var range: NSRange
        public var category: String
        public var message: String

        public init(range: NSRange, category: String, message: String) {
            self.range = range
            self.category = category
            self.message = message
        }
    }

    /// A located comment: its source range, its id, and whether it is the one
    /// the comments panel has in focus.
    public struct CommentMark: Equatable, Sendable {
        public var range: NSRange
        public var id: String
        public var isFocused: Bool

        public init(range: NSRange, id: String, isFocused: Bool = false) {
            self.range = range
            self.id = id
            self.isFocused = isFocused
        }
    }

    /// The web's `comment-wash` / `comment-wash-strong` tokens.
    static func commentWash(focused: Bool, dark: Bool) -> NSColor {
        (dark ? NSColor.oklch(0.82, 0.09, 195) : NSColor.oklch(0.55, 0.1, 195))
            .withAlphaComponent(focused ? 0.28 : 0.16)
    }

    public var commentMarks: [CommentMark] = [] {
        didSet { if commentMarks != oldValue { apply() } }
    }

    /// A click landed inside a comment's highlight: the web's
    /// `dispatchOpenComment`, so the embedder can open the panel on it.
    public var onOpenComment: ((String) -> Void)?

    /// The web's `.recto-lint--*` colours (`packages/design-tokens`), dark and light.
    static func lintColor(_ category: String, dark: Bool) -> NSColor {
        switch (category, dark) {
        case ("passive", true): .oklch(0.74, 0.1, 290)
        case ("passive", false): .oklch(0.5, 0.13, 290)
        case ("readability", true): .oklch(0.84, 0.1, 85)
        case ("readability", false): .oklch(0.58, 0.12, 70)
        case ("adverb", true): .oklch(0.78, 0.08, 250)
        case ("adverb", false): .oklch(0.52, 0.11, 250)
        case ("weasel", true): .oklch(0.7, 0.09, 330)
        default: .oklch(0.52, 0.12, 330)
        }
    }

    /// `nil` dims nothing.
    public var focusDim: FocusDimScope? {
        didSet { if focusDim != oldValue { apply() } }
    }

    public var lintMarks: [LintMark] = [] {
        didSet { if lintMarks != oldValue { apply() } }
    }

    /// A passage with saved wordings: a quiet underline while it shows its
    /// original, the accent once it shows another.
    public struct AlternativeMark: Equatable, Sendable {
        public var range: NSRange
        public var count: Int
        public var isOnOriginal: Bool

        public init(range: NSRange, count: Int, isOnOriginal: Bool) {
            self.range = range
            self.count = count
            self.isOnOriginal = isOnOriginal
        }

        var message: String {
            "\(count) wordings · showing \(isOnOriginal ? "the original" : "an alternative") · ⌃⇧A to compare"
        }
    }

    public var alternativeMarks: [AlternativeMark] = [] {
        didSet { if alternativeMarks != oldValue { apply() } }
    }

    /// Passages set aside in place, drawn at about a tenth of the ink.
    public var ghostRanges: [NSRange] = [] {
        didSet { if ghostRanges != oldValue { apply() } }
    }

    /// Passages a Lab review points at, underlined in the second accent.
    public var findingRanges: [NSRange] = [] {
        didSet { if findingRanges != oldValue { apply() } }
    }

    public struct MetaphorStopMark: Equatable, Sendable {
        public var group: Int
        public var range: NSRange

        public init(group: Int, range: NSRange) {
            self.group = group
            self.range = range
        }
    }

    public struct Metaphors: Equatable {
        var passage: NSRange?
        var current, quiet, remaining: [NSRange]
        var stops: [MetaphorStopMark]

        public init(
            passage: NSRange?,
            current: [NSRange],
            quiet: [NSRange],
            remaining: [NSRange],
            stops: [MetaphorStopMark] = []
        ) {
            self.passage = passage
            self.current = current
            self.quiet = quiet
            self.remaining = remaining
            self.stops = stops
        }
    }

    public var metaphors: Metaphors? {
        didSet { if metaphors != oldValue { apply() } }
    }

    public var onOpenMetaphor: ((Int) -> Void)?

    /// Cuts a Lab pass proposes, faded so the draft reads as if they were gone.
    public var proposedCuts: [NSRange] = [] {
        didSet { if proposedCuts != oldValue { apply() } }
    }

    public var theme: RectoEditorTheme = .twilight {
        didSet { if theme != oldValue { apply() } }
    }

    /// Tint writing flags' source (`<!--flag: …-->`) in the flag colour, for
    /// the presentations that show source (raw, vim), as the web's
    /// `.recto-flag-token`. Rich draws flags as glyphs and needs none of this.
    public var tintsFlags = false {
        didSet { if tintsFlags != oldValue { apply() } }
    }

    /// The web's `flagDecorator`: a flag token and any guard in front of it.
    private static let flagToken = try! NSRegularExpression(pattern: #"\u2060?<!--flag(?::[^\n]*?)?-->"#)

    /// The lit range last computed, for tests and for the embedder's status.
    public private(set) var litRange: NSRange?

    private var seam: RectoTextView?
    private weak var textView: NSTextView?
    private var observers: [NSObjectProtocol] = []
    private var toolTip: NSView.ToolTipTag?
    /// What this controller set, so clearing never touches another owner's
    /// rendering attributes (marked text, say).
    private var appliedDim: [NSRange] = []
    private var appliedComments: [NSRange] = []
    private var appliedFlags: [NSRange] = []
    private var appliedGhosts: [NSRange] = []
    private var appliedCuts: [NSRange] = []

    public override init() {
        super.init()
    }

    isolated deinit {
        detach()
    }

    public func attach(to seam: RectoTextView?) {
        if let incoming = seam?.nsTextView, incoming === textView {
            self.seam = seam
            return
        }
        detach()
        self.seam = seam
        textView = seam?.nsTextView
        guard let textView else { return }
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: NSTextView.didChangeSelectionNotification, object: textView, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                if self?.focusDim != nil { self?.apply() }
                self?.openCommentUnderClick()
                self?.openMetaphorUnderClick()
            }
        })
        if let storage = textView.textStorage {
            observers.append(center.addObserver(
                forName: NSTextStorage.didProcessEditingNotification, object: storage, queue: .main
            ) { [weak self] notification in
                guard let storage = notification.object as? NSTextStorage else { return }
                let edited = storage.editedMask.contains(.editedCharacters)
                let range = storage.editedRange
                let delta = storage.changeInLength
                MainActor.assumeIsolated { if edited { self?.textDidChange(editedRange: range, delta: delta) } }
            })
        }
        textView.postsFrameChangedNotifications = true
        observers.append(center.addObserver(
            forName: NSView.frameDidChangeNotification, object: textView, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.installToolTip() }
        })
        installToolTip()
        apply()
    }

    private func detach() {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        if let toolTip, let textView { textView.removeToolTip(toolTip) }
        toolTip = nil
        clear()
        seam?.focusLitRange = nil
        seam?.underlines = []
        textView = nil
        seam = nil
    }

    /// A mouse click (not a caret moved by typing) that lands inside a comment.
    private func openCommentUnderClick() {
        guard let onOpenComment, let textView,
              let type = NSApp.currentEvent?.type, type == .leftMouseDown || type == .leftMouseUp
        else { return }
        let caret = textView.selectedRange()
        guard caret.length == 0,
              let mark = commentMarks.first(where: { NSLocationInRange(caret.location, $0.range) })
        else { return }
        onOpenComment(mark.id)
    }

    private func openMetaphorUnderClick() {
        guard let onOpenMetaphor, let textView, let stops = metaphors?.stops, !stops.isEmpty,
              let type = NSApp.currentEvent?.type, type == .leftMouseDown || type == .leftMouseUp
        else { return }
        let caret = textView.selectedRange()
        guard caret.length == 0,
              let mark = stops.first(where: { NSLocationInRange(caret.location, $0.range) })
        else { return }
        onOpenMetaphor(mark.group)
    }

    /// Carry the lint marks through an edit so the underlines stay on their
    /// words while typing; the embedder's next lint pass replaces them. A
    /// mark the edit touched is dropped rather than guessed at.
    private func textDidChange(editedRange: NSRange, delta: Int) {
        let oldEnd = NSMaxRange(editedRange) - delta
        let editStart = editedRange.location
        func shift(_ range: NSRange) -> NSRange? {
            if NSMaxRange(range) <= editStart { return range }
            if range.location >= oldEnd { return NSRange(location: range.location + delta, length: range.length) }
            return nil
        }
        lintMarks = lintMarks.compactMap { mark in
            shift(mark.range).map { var moved = mark; moved.range = $0; return moved }
        }
        // A comment the edit touched keeps its highlight until the embedder
        // relocates it from the new text; it is only shifted when untouched.
        commentMarks = commentMarks.compactMap { mark in
            shift(mark.range).map { var moved = mark; moved.range = $0; return moved }
        }
        // Until the embedder's next state arrives; a touched passage is hidden.
        alternativeMarks = alternativeMarks.compactMap { mark in
            shift(mark.range).map { var moved = mark; moved.range = $0; return moved }
        }
        ghostRanges = ghostRanges.compactMap(shift)
        proposedCuts = proposedCuts.compactMap(shift)
        findingRanges = findingRanges.compactMap(shift)
        if let marks = metaphors {
            metaphors = Metaphors(
                passage: marks.passage.flatMap(shift),
                current: marks.current.compactMap(shift),
                quiet: marks.quiet.compactMap(shift),
                remaining: marks.remaining.compactMap(shift),
                stops: marks.stops.compactMap { stop in
                    shift(stop.range).map { MetaphorStopMark(group: stop.group, range: $0) }
                }
            )
        }
        // Rendering attributes are laid down against TextKit's own locations;
        // lay them again once this edit has been processed.
        DispatchQueue.main.async { [weak self] in self?.apply() }
    }

    // MARK: - Painting

    private func apply() {
        guard let textView, let seam else { return }
        let text = textView.string as NSString
        clear()

        let passage = metaphors?.passage
        let active = passage ?? focusDim.flatMap {
            FocusRange.active(in: text, caret: textView.selectedRange().location, scope: $0)
        }
        if let lit = active, NSMaxRange(lit) <= text.length {
            litRange = lit
            seam.focusLitRange = lit
            if passage != nil || focusDim == .sentence {
                // Only inside the lit lines: the fragments beyond them already
                // draw dimmed, and a second dim there would all but hide them.
                let lines = text.lineRange(for: lit)
                let before = NSRange(location: lines.location, length: lit.location - lines.location)
                let after = NSRange(location: NSMaxRange(lit), length: NSMaxRange(lines) - NSMaxRange(lit))
                for range in [before, after] where range.length > 0 {
                    setRendering([.foregroundColor: theme.ink.withAlphaComponent(0.35)], for: range)
                    appliedDim.append(range)
                }
            }
        } else {
            litRange = nil
            seam.focusLitRange = nil
        }

        let dark = theme.sheet.usingColorSpace(.sRGB).map { $0.brightnessComponent < 0.5 } ?? true
        for mark in commentMarks where NSMaxRange(mark.range) <= text.length && mark.range.length > 0 {
            setRendering([.backgroundColor: Self.commentWash(focused: mark.isFocused, dark: dark)], for: mark.range)
            appliedComments.append(mark.range)
        }
        for range in ghostRanges where NSMaxRange(range) <= text.length && range.length > 0 {
            setRendering([.foregroundColor: theme.ink.withAlphaComponent(0.12)], for: range)
            appliedGhosts.append(range)
        }
        for range in proposedCuts where NSMaxRange(range) <= text.length && range.length > 0 {
            setRendering([.foregroundColor: theme.ink.withAlphaComponent(0.28)], for: range)
            appliedCuts.append(range)
        }
        if tintsFlags {
            for match in Self.flagToken.matches(in: text as String, range: NSRange(location: 0, length: text.length)) {
                setRendering([.foregroundColor: theme.flagColor], for: match.range)
                appliedFlags.append(match.range)
            }
        }
        var underlines: [MarkdownUnderline] = []
        if let marks = metaphors {
            for range in marks.current where NSMaxRange(range) <= text.length {
                setRendering([.backgroundColor: theme.accent.withAlphaComponent(0.24)], for: range)
                appliedComments.append(range)
            }
            for range in marks.remaining + marks.current where NSMaxRange(range) <= text.length {
                underlines.append(MarkdownUnderline(range: range, color: theme.accent2))
            }
            for range in marks.quiet where NSMaxRange(range) <= text.length {
                underlines.append(MarkdownUnderline(range: range, color: theme.ink3.withAlphaComponent(0.5)))
            }
        } else {
            underlines = lintMarks
                .filter { NSMaxRange($0.range) <= text.length && $0.range.length > 0 }
                .map { mark in
                    let color: NSColor = switch mark.category {
                    case "spelling": .systemRed
                    case "grammar", "punctuation": theme.accent
                    default: Self.lintColor(mark.category, dark: dark)
                    }
                    return MarkdownUnderline(range: mark.range, color: color)
                }
        }
        seam.underlines = underlines + alternativeMarks
            .filter { NSMaxRange($0.range) <= text.length && $0.range.length > 0 }
            .map { MarkdownUnderline(range: $0.range, color: $0.isOnOriginal ? theme.ink3 : theme.accent) }
            + findingRanges
            .filter { NSMaxRange($0) <= text.length && $0.length > 0 }
            .map { MarkdownUnderline(range: $0, color: theme.accent2) }
    }

    private func clear() {
        guard let textView else { return }
        let length = (textView.string as NSString).length
        for range in appliedDim {
            removeRendering(.foregroundColor, for: clamp(range, to: length))
        }
        for range in appliedComments {
            removeRendering(.backgroundColor, for: clamp(range, to: length))
        }
        for range in appliedFlags {
            removeRendering(.foregroundColor, for: clamp(range, to: length))
        }
        for range in appliedGhosts + appliedCuts {
            removeRendering(.foregroundColor, for: clamp(range, to: length))
        }
        appliedDim.removeAll()
        appliedComments.removeAll()
        appliedFlags.removeAll()
        appliedGhosts.removeAll()
        appliedCuts.removeAll()
    }

    private func clamp(_ range: NSRange, to length: Int) -> NSRange {
        let start = min(range.location, length)
        return NSRange(location: start, length: min(NSMaxRange(range), length) - start)
    }

    private func textRange(_ range: NSRange) -> (NSTextLayoutManager, NSTextRange)? {
        guard range.length > 0,
              let manager = textView?.textLayoutManager,
              let content = manager.textContentManager,
              let start = content.location(content.documentRange.location, offsetBy: range.location),
              let end = content.location(start, offsetBy: range.length),
              let textRange = NSTextRange(location: start, end: end)
        else { return nil }
        return (manager, textRange)
    }

    private func setRendering(_ attributes: [NSAttributedString.Key: Any], for range: NSRange) {
        guard let (manager, textRange) = textRange(range) else { return }
        for (key, value) in attributes {
            manager.addRenderingAttribute(key, value: value, for: textRange)
        }
    }

    private func removeRendering(_ key: NSAttributedString.Key, for range: NSRange) {
        guard let (manager, textRange) = textRange(range) else { return }
        manager.removeRenderingAttribute(key, for: textRange)
    }

    // MARK: - Lint messages on hover

    /// One tooltip rect over the whole text view, answered per point: cheaper
    /// than a rect per mark, and it survives edits and scrolling untouched.
    private func installToolTip() {
        guard let textView else { return }
        if let toolTip { textView.removeToolTip(toolTip) }
        toolTip = textView.addToolTip(textView.bounds, owner: self, userData: nil)
    }

    /// The message of the lint mark under `point`, if any.
    public func lintMessage(at point: NSPoint) -> String? {
        guard let textView, metaphors == nil, !lintMarks.isEmpty || !alternativeMarks.isEmpty else { return nil }
        let index = textView.characterIndexForInsertion(at: point)
        guard index != NSNotFound else { return nil }
        let messages = lintMarks
            .filter { index >= $0.range.location && index < NSMaxRange($0.range) }
            .map(\.message)
            + alternativeMarks
            .filter { index >= $0.range.location && index < NSMaxRange($0.range) }
            .map(\.message)
        return messages.isEmpty ? nil : messages.joined(separator: "\n")
    }
}

extension RectoDecorationController: NSViewToolTipOwner {
    public nonisolated func view(
        _ view: NSView, stringForToolTip tag: NSView.ToolTipTag, point: NSPoint, userData data: UnsafeMutableRawPointer?
    ) -> String {
        MainActor.assumeIsolated { lintMessage(at: point) ?? "" }
    }
}
