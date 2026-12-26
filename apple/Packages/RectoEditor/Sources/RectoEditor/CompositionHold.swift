import AppKit
import MarkdownEngine

extension RectoTextStorage {
    public static func replaying(_ edited: String, typedOver base: String, onto current: String) -> String {
        let patch = CompositionHold.rebase(
            MarkdownTextPatch.diff(from: base, to: edited), from: base, onto: current)
        return (current as NSString).replacingCharacters(in: patch.range, with: patch.replacement)
    }
}

@MainActor
final class CompositionHold {
    let viewText: String
    private var tokens: [NSObjectProtocol] = []
    private var idleObserver: CFRunLoopObserver?

    init(viewText: String, textView: NSTextView, whenIdle: @escaping @MainActor () -> Void) {
        self.viewText = viewText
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

    isolated deinit { end() }

    func end() {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
        tokens = []
        if let idleObserver { CFRunLoopObserverInvalidate(idleObserver) }
        idleObserver = nil
    }

    static func rebase(_ composed: MarkdownTextPatch, from base: String, onto current: String) -> MarkdownTextPatch {
        let start = position(of: composed.range.location, from: base, in: current)
        let target = NSRange(location: start, length: composed.range.length)
        let text = current as NSString
        let untouched = NSMaxRange(target) <= text.length
            && (text.substring(with: target) as NSString)
                .isEqual(to: (base as NSString).substring(with: composed.range))
        return MarkdownTextPatch(
            range: NSRange(location: start, length: untouched ? target.length : 0),
            replacement: composed.replacement)
    }

    private static func position(of offset: Int, from base: String, in current: String) -> Int {
        let change = MarkdownTextPatch.diff(from: base, to: current)
        if let shifted = shift(offset, by: change) { return shifted }

        let old = (base as NSString).components(separatedBy: "\n")
        let new = (current as NSString).components(separatedBy: "\n")
        var line = 0
        var column = offset
        while line < old.count - 1, column > (old[line] as NSString).length {
            column -= (old[line] as NSString).length + 1
            line += 1
        }
        var removed: Set<Int> = []
        var inserted: [Int] = []
        for step in new.difference(from: old) {
            switch step {
            case .remove(let index, _, _): removed.insert(index)
            case .insert(let index, _, _): inserted.append(index)
            }
        }
        var target = line - removed.count { $0 < line }
        for index in inserted.sorted() where index < target || (index == target && !removed.contains(line)) {
            target += 1
        }
        if removed.contains(line) {
            func kept(_ index: Int) -> Int {
                (old[line] as NSString).length - MarkdownTextPatch.diff(from: old[line], to: new[index]).range.length
            }
            let closest = inserted.max { (kept($0), -abs($0 - target)) < (kept($1), -abs($1 - target)) }
            if let closest, kept(closest) > 0 { target = closest }
        }
        guard target < new.count else { return (current as NSString).length }
        if removed.contains(line) {
            let edit = MarkdownTextPatch.diff(from: old[line], to: new[target])
            column = shift(column, by: edit) ?? edit.range.location + (edit.replacement as NSString).length
        }
        let lineStart = new[..<target].reduce(0) { $0 + ($1 as NSString).length + 1 }
        return lineStart + min(column, (new[target] as NSString).length)
    }

    private static func shift(_ offset: Int, by change: MarkdownTextPatch) -> Int? {
        if offset <= change.range.location { return offset }
        guard offset >= NSMaxRange(change.range) else { return nil }
        return offset - change.range.length + (change.replacement as NSString).length
    }
}
