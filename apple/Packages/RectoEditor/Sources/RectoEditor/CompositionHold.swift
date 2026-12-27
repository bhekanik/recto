import AppKit

@MainActor
final class CompositionHold {
    struct Move {
        let before: String
        let after: String
        let place: (String, NSRange?) -> (text: String, range: NSRange, caret: Int)?
        let onOverlap: () -> Void
    }

    let viewText: String
    private let replaced: NSRange?
    private var moves: [Move] = []
    private var tokens: [NSObjectProtocol] = []
    private var idleObserver: CFRunLoopObserver?

    init(viewText: String, textView: NSTextView, whenIdle: @escaping @MainActor () -> Void) {
        self.viewText = viewText
        let mark = textView.markedRange()
        let length = viewText.utf16.count + mark.length - textView.string.utf16.count
        replaced = mark.location != NSNotFound && length >= 0 ? NSRange(location: mark.location, length: length) : nil
        var endings: [(Notification.Name, AnyObject)] = [(NSText.didEndEditingNotification, textView)]
        if let window = textView.window { endings.append((NSWindow.willCloseNotification, window)) }
        tokens = endings.map { name, object in
            NotificationCenter.default.addObserver(forName: name, object: object, queue: nil) { [weak textView] _ in
                MainActor.assumeIsolated {
                    guard let textView, textView.hasMarkedText() else { return }
                    textView.inputContext?.discardMarkedText()
                    textView.unmarkText()
                }
            }
        }
        let observer = CFRunLoopObserverCreateWithHandler(
            kCFAllocatorDefault, CFRunLoopActivity.beforeWaiting.rawValue, true, 0
        ) { _, _ in
            MainActor.assumeIsolated { whenIdle() }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        idleObserver = observer
    }

    func record(_ move: Move) {
        if let last = moves.last, RectoTextStorage.hasSameUTF16(last.before, move.after),
           RectoTextStorage.hasSameUTF16(last.after, move.before) {
            moves.removeLast()
        } else {
            moves.append(move)
        }
    }

    func resolve(_ composed: String, onto current: String) -> (text: String, caret: Int?, overlap: (() -> Void)?) {
        guard !RectoTextStorage.hasSameUTF16(composed, viewText) else { return (current, nil, nil) }
        var base = viewText
        var lastShown = viewText
        var text = composed
        var range = replaced
        var caret: Int?
        var overlap: (() -> Void)?
        func mergeExternalChange(onto target: String) {
            guard !RectoTextStorage.hasSameUTF16(lastShown, target) else { return }
            if !RectoTextStorage.hasSameUTF16(text, target) {
                text = RectoTextStorage.replaying([text], typedOver: base, onto: target)[0]
            }
            base = target
            range = nil
            caret = nil
        }
        for move in moves {
            mergeExternalChange(onto: move.before)
            lastShown = move.after
            guard overlap == nil else { continue }
            if let placed = move.place(text, range) {
                text = placed.text
                range = placed.range
                caret = placed.caret
            } else if !RectoTextStorage.hasSameUTF16(text, move.after) {
                overlap = move.onOverlap
                continue
            } else {
                range = nil
                caret = nil
            }
            base = move.after
        }
        mergeExternalChange(onto: current)
        return (text, caret, overlap)
    }

    isolated deinit { end() }

    func end() {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
        tokens = []
        if let idleObserver { CFRunLoopObserverInvalidate(idleObserver) }
        idleObserver = nil
    }
}
