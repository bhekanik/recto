import AppKit
import SwiftUI
import Testing

@objc(HiddenTestWindows)
final class HiddenTestWindows: NSObject {
    static let isEnabled = ["RECTO_SNAPSHOT_DIR", "RECTO_BENCH_DOC"].allSatisfy {
        ProcessInfo.processInfo.environment[$0, default: ""].isEmpty
    }

    override init() {
        super.init()
        guard Self.isEnabled else { return }
        MainActor.assumeIsolated {
            NSApplication.shared.setActivationPolicy(.accessory)
            Self.exchange(
                #selector(NSWindow.init(contentRect:styleMask:backing:defer:)),
                #selector(NSWindow.hiddenTestWindow(contentRect:styleMask:backing:defer:)))
            Self.exchange(
                #selector(setter: NSWindow.alphaValue),
                #selector(NSWindow.setHiddenTestWindowAlpha(_:)))
        }
    }

    private static func exchange(_ original: Selector, _ replacement: Selector) {
        guard let from = class_getInstanceMethod(NSWindow.self, original),
              let to = class_getInstanceMethod(NSWindow.self, replacement) else {
            preconditionFailure("NSWindow no longer has \(original)")
        }
        method_exchangeImplementations(from, to)
    }
}

private extension NSWindow {
    @objc(initHiddenTestWindowWithContentRect:styleMask:backing:defer:)
    dynamic func hiddenTestWindow(
        contentRect: NSRect, styleMask: NSWindow.StyleMask, backing: NSWindow.BackingStoreType, defer flag: Bool
    ) -> NSWindow {
        let window = hiddenTestWindow(contentRect: contentRect, styleMask: styleMask, backing: backing, defer: flag)
        window.alphaValue = 0
        return window
    }

    @objc dynamic func setHiddenTestWindowAlpha(_ alpha: CGFloat) {
        setHiddenTestWindowAlpha(0)
    }
}

@Suite("Hidden test windows", .serialized, .enabled(if: HiddenTestWindows.isEnabled))
@MainActor
struct HiddenTestWindowsTests {
    @Test("windows and panels stay transparent on screen")
    func windowsAndPanels() {
        let windows = [NSWindow.self, NSPanel.self].map { type in
            type.init(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100),
                      styleMask: [.titled], backing: .buffered, defer: false)
        }
        for window in windows {
            window.isReleasedWhenClosed = false
            window.makeKeyAndOrderFront(nil)
            window.alphaValue = 1
            #expect(window.isVisible)
            #expect(window.alphaValue == 0)
            window.orderOut(nil)
        }
    }

    @Test("popovers stay transparent on screen", arguments: [true, false])
    func popovers(animates: Bool) async throws {
        let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 200, height: 100),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.orderFront(nil)
        defer { window.orderOut(nil) }
        let anchor = try #require(window.contentView)
        let popover = NSPopover()
        popover.animates = animates
        popover.contentViewController = NSHostingController(rootView: Text("Popover"))
        popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
        defer { popover.close() }
        let shown = try #require(popover.contentViewController?.view.window)
        for _ in 0..<30 {
            #expect(shown.alphaValue == 0)
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(shown.isVisible)
    }

    @Test("the test host does not take over the desktop")
    func activationPolicy() {
        #expect(NSApplication.shared.activationPolicy() == .accessory)
    }
}
