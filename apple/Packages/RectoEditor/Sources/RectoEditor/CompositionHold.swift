import AppKit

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
}
