import AppKit
import RectoEditor
import RectoStore
import SwiftUI

/// The web status bar's sync slot: a 6 pt dot that is always present, plus a
/// label in a frame as wide as the longest word, so Saving ↔ Saved never
/// shoves its neighbours. No animation — the motion itself was the bug.
struct SyncIndicator: View {
    let state: SyncState
    let pendingCount: Int
    let theme: RectoEditorTheme
    /// Nothing in this document can sync until the writer acts.
    var isBlocked = false
    var isOffline = false

    private static let font = NSFont.systemFont(ofSize: 12)
    private static let dotSize: CGFloat = 6
    private static let spacing: CGFloat = 8
    /// Widest of the four words, measured in the bar's 12 pt system font.
    static let labelMinWidth: CGFloat = {
        let labels = ["Saving", "Saved", "Unsynced", "Not synced", "Offline"]
        let attributes: [NSAttributedString.Key: Any] = [.font: font]
        return labels.map { ($0 as NSString).size(withAttributes: attributes).width }.max() ?? 60
    }()

    /// Tokens' danger, once, because the editor theme has no danger slot.
    /// Twilight `oklch(0.7 0.16 20)`, Paper `oklch(0.52 0.19 25)`.
    private static let twilightDanger = NSColor.oklch(0.7, 0.16, 20)
    private static let paperDanger = NSColor.oklch(0.52, 0.19, 25)
    /// Tokens' warning. Twilight `oklch(0.84 0.1 85)`, Paper `oklch(0.51 0.11 70)`.
    private static let twilightWarning = NSColor.oklch(0.84, 0.1, 85)
    private static let paperWarning = NSColor.oklch(0.51, 0.11, 70)

    static func label(
        state: SyncState,
        pendingCount: Int,
        isBlocked: Bool = false,
        isOffline: Bool = false
    ) -> String {
        if isBlocked { return "Not synced" }
        if state == .diverged && pendingCount == 0 { return "Not synced" }
        if isOffline { return "Offline" }
        if pendingCount > 0 { return "Saving" }
        return switch state {
        case .pending, .syncing: "Saving"
        case .synced: "Saved"
        case .failed: "Unsynced"
        case .diverged: "Not synced"
        }
    }

    var body: some View {
        HStack(spacing: Self.spacing) {
            Circle()
                .fill(Color(nsColor: dotColor))
                .frame(width: Self.dotSize, height: Self.dotSize)
                .accessibilityHidden(true)
            Text(Self.label(state: state, pendingCount: pendingCount, isBlocked: isBlocked, isOffline: isOffline))
                .foregroundStyle(Color(nsColor: textColor))
                .lineLimit(1)
                .frame(minWidth: Self.labelMinWidth, maxWidth: Self.labelMinWidth, alignment: .leading)
        }
        .font(.system(size: 12))
        .fixedSize()
        .help(helpText)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.label(state: state, pendingCount: pendingCount, isBlocked: isBlocked, isOffline: isOffline))
        .accessibilityValue(helpText)
    }

    private var isPaper: Bool { theme == .paper }

    private var warningColor: NSColor {
        isPaper ? Self.paperWarning : Self.twilightWarning
    }

    private var dangerColor: NSColor {
        isPaper ? Self.paperDanger : Self.twilightDanger
    }

    private var presentation: (dot: NSColor, text: NSColor) {
        if isBlocked { return (dangerColor, dangerColor) }
        if state == .diverged && pendingCount == 0 { return (dangerColor, dangerColor) }
        if isOffline { return (warningColor, warningColor) }
        if pendingCount > 0 {
            return (theme.ink3, theme.ink3)
        }
        return switch state {
        case .pending, .syncing, .synced: (theme.ink3, theme.ink3)
        case .failed: (warningColor, warningColor)
        case .diverged: (dangerColor, dangerColor)
        }
    }

    private var dotColor: NSColor { presentation.dot }
    private var textColor: NSColor { presentation.text }

    private var helpText: String {
        if isBlocked { return "This document can’t sync. Your changes are safe on this Mac." }
        if isOffline { return "You’re offline. Your changes stay on this Mac and sync once you reconnect." }
        return switch state {
        case .synced: "This document matches Recto on the web."
        case .pending, .syncing: "Changes are saved locally and waiting to sync."
        case .diverged: "This document changed in another window or device. Choose which version to keep."
        case .failed: "Your changes are safe on this Mac. Recto keeps trying to sync them."
        }
    }
}

/// How long the save in progress has taken.
enum SaveWait {
    case brief, slow, stuck

    func shown(_ state: SyncState, lastSettled: SyncState) -> SyncState {
        switch self {
        case .brief: lastSettled
        case .slow: state
        case .stuck: .failed
        }
    }
}

/// Tells a save that is stuck from steady typing on a slow link, where a newer
/// edit always waits although the server keeps accepting saves.
struct SaveProgress {
    static let unsyncedDelay: Duration = .seconds(10)

    private var lastAcceptedAt: Double?
    private var lastProgress: ContinuousClock.Instant

    init(now: ContinuousClock.Instant) { lastProgress = now }

    mutating func wait(acceptedAt: Double?, now: ContinuousClock.Instant) -> SaveWait {
        if acceptedAt != lastAcceptedAt {
            lastAcceptedAt = acceptedAt
            lastProgress = now
        }
        return now - lastProgress < Self.unsyncedDelay ? .slow : .stuck
    }
}
