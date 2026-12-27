//
//  RectoTextStorage.swift
//  RectoEditor
//

import AppKit
import MarkdownEngine
import Observation

@MainActor
protocol CompositionReconciler: AnyObject {
    func willApplyExternalEdit()
    func reconcileComposition(from original: String, _ reconcile: () -> Void)
}

/// One editor's text.
///
/// The Markdown string is the document — there is no parallel model to keep in
/// step. This type owns that string, hands edits to the attached editor as
/// patches (never by reassigning the text, which would reset the caret), and
/// re-reads the frontmatter when the header could have changed.
///
/// ### Two windows on one document
///
/// One storage drives one editor view. Marker hiding is a font size and a kern,
/// so presentation-dependent styling is written into the text storage itself
/// and two views over one storage overwrite each other's attributes — TextKit 2
/// rendering attributes cannot collapse a marker's advance, so there is no
/// overlay that would fix it.
///
/// A second window is therefore a second `RectoTextStorage`, and the app keeps
/// the two in step with the halves this type already exposes: ``onEdit``
/// publishes what the reader did, and ``apply(_:)`` takes what someone else
/// did. The Mac app's `DocumentSession` integration will fan that patch stream
/// out to every window's storage. Each window then has its own caret, scroll
/// position, undo stack and presentation — one can be in raw while the other
/// stays rich, which sharing a storage could never allow.
@Observable
@MainActor
public final class RectoTextStorage {
    /// Stable identity. The engine keys per-document state on it.
    public let documentId: String

    /// The newline sequence inserted by native editing and paste operations.
    public private(set) var lineEnding: MarkdownLineEnding

    /// The document, in canonical Markdown.
    ///
    /// Assigning reconciles the attached editor by patch, so a whole-document
    /// replacement from sync or a history jump keeps the reader where they
    /// were. Reads are cheap; the string is the storage.
    public var markdown: String {
        didSet {
            guard !Self.hasSameUTF16(markdown, oldValue) else { return }
            // Assigned only on a real change: every assignment notifies
            // observers, and the editor view reads `frontmatter`, so an
            // unconditional write re-ran its update pass on every keystroke.
            let parsed = Frontmatter.parse(markdown)
            if parsed != frontmatter { frontmatter = parsed }
            let detected = MarkdownLineEnding(detecting: markdown)
            if detected != lineEnding { lineEnding = detected }
            reconcileEditor(replacing: oldValue)
        }
    }

    private var compositionHold: CompositionHold?
    private var compositionReconciler: (any CompositionReconciler)? {
        controller.keyInterceptor as? any CompositionReconciler
    }

    public var hasOpenComposition: Bool {
        compositionHold != nil || controller.textView?.hasMarkedText() == true
    }

    public func applyHistory(
        _ text: String, placingComposition place: @escaping (String, NSRange?) -> (text: String, range: NSRange, caret: Int)?,
        onOverlap: @escaping () -> Void
    ) {
        let before = markdown
        guard !Self.hasSameUTF16(before, text) else { return }
        markdown = text
        compositionHold?.record(.init(before: before, after: text, place: place, onOverlap: onOverlap))
    }

    var editorText: String {
        let text = compositionHold?.viewText ?? markdown
        guard let view = controller.textView, view.hasMarkedText() else { return text }
        return view.string
    }

    @ObservationIgnored
    private var onAcceptedEdit: ((String, Bool) -> Void)?

    /// The leading `---` block as data, or `nil`. Re-read on every change.
    public private(set) var frontmatter: Frontmatter?

    /// Handle on the attached editor. `nil` until a `RectoEditorView` for this
    /// document is on screen.
    @ObservationIgnored
    public let controller = MarkdownEditorController()

    /// The engine's content storage, once the editor is on screen.
    ///
    /// Read-only: layout and drawing belong to the engine. Exposed so tests can
    /// assert the string in the storage matches ``markdown`` byte for byte.
    @ObservationIgnored
    public var contentStorage: NSTextContentStorage? {
        controller.textView?.textContentStorage
    }

    /// Fires for every edit the reader makes, in UTF-16 coordinates, so the
    /// undo tree and the sync outbox see the same descriptors.
    @ObservationIgnored
    public var onEdit: ((MarkdownTextMutation) -> Void)?

    @ObservationIgnored
    private var acceptedChangeObserver: NSObjectProtocol?

    @ObservationIgnored
    private var structuralEditDepth = 0

    /// The editor's text as it stood when a normalising reconcile was refused
    /// mid-transaction, so the transaction's second report of the same edit is
    /// recognised and finishes the reconcile instead of landing the edit again.
    @ObservationIgnored
    private var editorTextAwaitingReconcile: String?

    var currentEditIsStructural: Bool { structuralEditDepth > 0 }

    /// `true` while the storage is applying an external change, so a listener
    /// can tell the reader's typing from a patch it caused itself.
    @ObservationIgnored
    public private(set) var isApplyingExternalEdit = false

    public init(
        documentId: String,
        markdown: String = "",
        lineEnding: MarkdownLineEnding? = nil
    ) {
        self.documentId = documentId
        self.markdown = markdown
        self.lineEnding = lineEnding ?? MarkdownLineEnding(detecting: markdown)
        self.frontmatter = Frontmatter.parse(markdown)
    }

    func withStructuralEdit<T>(_ body: () -> T) -> T {
        structuralEditDepth += 1
        defer { structuralEditDepth -= 1 }
        return body()
    }

    // MARK: - Editing

    /// Apply an edit from outside the editor — a remote change, an undo-tree
    /// navigation, a canonicalisation pass.
    ///
    /// - Returns: `false` when the range does not fit the current text.
    @discardableResult
    public func apply(_ patch: MarkdownTextPatch) -> Bool {
        let ns = markdown as NSString
        guard patch.range.location != NSNotFound, patch.range.length >= 0,
              NSMaxRange(patch.range) <= ns.length else { return false }
        let updated = ns.replacingCharacters(in: patch.range, with: patch.replacement)
        if hasOpenComposition {
            markdown = updated
            return true
        }
        isApplyingExternalEdit = true
        defer { isApplyingExternalEdit = false }
        if controller.isAttached {
            compositionReconciler?.willApplyExternalEdit()
            guard controller.applyPatch(range: patch.range, replacement: patch.replacement) else {
                return false
            }
        }
        // The editor is already there; reconciling would only re-diff it.
        withoutReconciling { markdown = updated }
        return true
    }

    /// The editor writing its text back after an edit. The editor is already
    /// in this state, so `didSet`'s reconciliation is suppressed — patching it
    /// back would be a no-op at best.
    @discardableResult
    func editorDidWriteBack(_ text: String) -> Bool {
        guard !Self.hasSameUTF16(markdown, text) else { return false }
        let patch = MarkdownTextPatch.diff(from: markdown, to: text)
        return editorDidMutate(MarkdownTextMutation(
            range: patch.range,
            replacement: patch.replacement
        ))
    }

    /// One accepted edit, in UTF-16 display coordinates. Suppressed while the
    /// storage is applying a patch of its own, so a listener never sees its
    /// own change come back.
    @discardableResult
    func editorDidMutate(_ mutation: MarkdownTextMutation) -> Bool {
        guard !isApplyingExternalEdit else { return false }
        if compositionHold != nil {
            releaseComposition()
            return false
        }
        if let awaiting = editorTextAwaitingReconcile {
            editorTextAwaitingReconcile = nil
            // The engine reports a programmatic patch twice: from the text view's
            // change notification inside its mutation transaction, and through
            // `onTextMutation` after it. The first arrival normalised `markdown`
            // but could not patch the editor (re-entrant); this is the second,
            // and the editor still holds what it held then. Finish the reconcile
            // rather than applying the edit to the normalised text a second time.
            if editorHasSameUTF16(as: awaiting) {
                reconcileEditor(replacing: awaiting)
                return false
            }
        }
        if editorHasSameUTF16(as: markdown) { return false }
        let normalized = currentEditIsStructural
            ? applyingStructuralMutation(mutation, to: markdown)
            : lineEnding.applying(mutation, to: markdown)
        guard let normalized
        else { return false }

        isApplyingExternalEdit = true
        withoutReconciling { markdown = normalized.markdown }
        if !editorHasSameUTF16(as: normalized.markdown),
           !controller.applyText(normalized.markdown) {
            editorTextAwaitingReconcile = controller.textView?.string
        }
        isApplyingExternalEdit = false
        onEdit?(normalized.mutation)
        return true
    }

    private func applyingStructuralMutation(
        _ mutation: MarkdownTextMutation,
        to markdown: String
    ) -> (markdown: String, mutation: MarkdownTextMutation)? {
        let source = markdown as NSString
        guard mutation.range.location != NSNotFound,
              mutation.range.location >= 0,
              mutation.range.length >= 0,
              NSMaxRange(mutation.range) <= source.length else { return nil }
        return (
            source.replacingCharacters(in: mutation.range, with: mutation.replacement),
            mutation
        )
    }

    func observeAcceptedChanges(
        in textView: NSTextView?,
        onAcceptedEdit: ((String, Bool) -> Void)?
    ) {
        if let acceptedChangeObserver {
            NotificationCenter.default.removeObserver(acceptedChangeObserver)
            self.acceptedChangeObserver = nil
        }
        self.onAcceptedEdit = onAcceptedEdit
        guard let textView else {
            compositionHold?.end()
            compositionHold = nil
            return
        }
        acceptedChangeObserver = NotificationCenter.default.addObserver(
            forName: NSText.didChangeNotification,
            object: textView,
            queue: .main
        ) { [weak self, weak textView] _ in
            MainActor.assumeIsolated {
                guard let self, let textView,
                      self.controller.textView === textView,
                      !textView.hasMarkedText(),
                      self.compositionHold != nil || !Self.hasSameUTF16(textView.string, self.markdown) else { return }
                let patch = MarkdownTextPatch.diff(from: self.markdown, to: textView.string)
                let mutation = MarkdownTextMutation(
                    range: patch.range,
                    replacement: patch.replacement
                )
                if self.editorDidMutate(mutation) {
                    onAcceptedEdit?(self.markdown, self.currentEditIsStructural)
                }
            }
        }
    }

    private var isReconciling = false

    private func editorHasSameUTF16(as markdown: String) -> Bool {
        guard let editorText = controller.textView?.string else { return false }
        return Self.hasSameUTF16(editorText, markdown)
    }

    static func hasSameUTF16(_ lhs: String, _ rhs: String) -> Bool {
        let native = lhs.utf8.withContiguousStorageIfAvailable { l in
            rhs.utf8.withContiguousStorageIfAvailable { r in
                guard l.count == r.count else { return false }
                guard let lp = l.baseAddress, let rp = r.baseAddress, lp != rp else { return true }
                return memcmp(lp, rp, l.count) == 0
            }
        }
        if case .some(.some(let equal)) = native { return equal }
        return (lhs as NSString).isEqual(to: rhs)
    }

    private func withoutReconciling(_ body: () -> Void) {
        isReconciling = true
        body()
        isReconciling = false
    }

    /// Bring the attached editor to `markdown` by patching the one changed run.
    ///
    /// Bracketed by `isApplyingExternalEdit` for the same reason `apply(_:)` is:
    /// the patch runs the engine's edit path, which publishes through
    /// `onTextMutation`, and this change did not come from the reader. Without
    /// the guard a sync or history assignment came back out of `onEdit` as
    /// local input — a duplicate undo entry, or a sync echo.
    private func reconcileEditor(replacing previous: String) {
        guard !isReconciling, controller.isAttached, compositionHold == nil else { return }
        if let textView = controller.textView, textView.hasMarkedText() {
            hold(previous, in: textView)
            return
        }
        compositionReconciler?.willApplyExternalEdit()
        patchEditor()
    }

    @discardableResult
    private func patchEditor() -> Bool {
        isApplyingExternalEdit = true
        defer { isApplyingExternalEdit = false }
        return controller.applyText(markdown)
    }

    private func hold(_ viewText: String, in textView: NSTextView) {
        compositionHold = CompositionHold(viewText: viewText, textView: textView) { [weak self] in
            self?.releaseComposition()
        }
    }

    func releaseComposition() {
        guard let compositionHold, let textView = controller.textView,
              !textView.hasMarkedText() else { return }
        compositionHold.end()
        self.compositionHold = nil

        let (merged, caret, overlap) = compositionHold.resolve(textView.string, onto: markdown)
        var accepted: MarkdownTextMutation?
        if !Self.hasSameUTF16(merged, markdown) {
            let patch = MarkdownTextPatch.diff(from: markdown, to: merged)
            let mutation = MarkdownTextMutation(range: patch.range, replacement: patch.replacement)
            if let normalized = lineEnding.applying(mutation, to: markdown) {
                withoutReconciling { markdown = normalized.markdown }
                accepted = normalized.mutation
            }
        }
        func reconcile() {
            if patchEditor() {
                if let caret, accepted != nil, textView.selectedRange().length == 0, Self.hasSameUTF16(merged, markdown) {
                    textView.setSelectedRange(NSRange(location: caret, length: 0))
                }
            } else if textView.isEditable {
                hold(textView.string, in: textView)
            }
        }
        if let compositionReconciler,
           !editorHasSameUTF16(as: markdown), !editorHasSameUTF16(as: merged) {
            compositionReconciler.reconcileComposition(from: compositionHold.viewText, reconcile)
        } else {
            reconcile()
        }
        if let accepted {
            onEdit?(accepted)
            onAcceptedEdit?(markdown, currentEditIsStructural)
            overlap?()
        }
    }
}
