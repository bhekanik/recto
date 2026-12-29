import AppKit
import RectoEditor
import SwiftUI

struct MetaphorMarginView: View {
    let ai: AIController
    let review: AIController.LabReview
    let summary: AIController.LabReview.Summary
    let chrome: EditorHostController
    let styler: MarkdownStyler

    @State private var revision = 0
    @State private var summaryHeight: CGFloat = 112
    @State private var noteHeights: [Int: CGFloat] = [:]
    @State private var lastOpenSide: OffscreenSide = .above

    private enum OffscreenSide { case above, below }

    private static let topPad: CGFloat = 16
    private static let bottomPad: CGFloat = 16
    private static let summaryGap: CGFloat = 14
    private static let fallbackSidenoteHeight: CGFloat = 76
    private static let fallbackCompactHeight: CGFloat = 28
    private static let fallbackOpenHeight: CGFloat = 310

    var body: some View {
        GeometryReader { proxy in
            let _ = revision
            let layout = computeLayout(in: proxy.size)
            switch layout {
            case .sheet:
                sheetOverlay(maxHeight: max(200, proxy.size.height * 0.58))
            case let .margin(left, width, placements, openOffscreen):
                marginOverlay(
                    left: left,
                    width: width,
                    paneHeight: proxy.size.height,
                    placements: placements,
                    openOffscreen: openOffscreen
                )
            }
        }
        .background {
            MarginScrollObserver(seam: chrome.seam) {
                revision &+= 1
            }
        }
        .onChange(of: review) {
            DispatchQueue.main.async { revision &+= 1 }
        }
    }

    private enum LayoutMode {
        case sheet
        case margin(
            left: CGFloat,
            width: CGFloat,
            placements: [Int: MetaphorMarginLayout.Placement],
            openOffscreen: Bool
        )
    }

    private func computeLayout(in size: CGSize) -> LayoutMode {
        guard styler.presentation != .preview,
              size.height >= 220,
              let seam = chrome.seam,
              let scrollView = seam.scrollView
        else { return .sheet }

        let columnRight = seam.textColumnRightEdgeInScrollView() ?? {
            let width = min(styler.readingWidth ?? size.width, size.width)
            return (size.width + width) / 2
        }()
        let sheetRight: CGFloat = if styler.showsSheet, let sheetWidth = styler.sheetWidth {
            (size.width + min(sheetWidth, size.width)) / 2
        } else {
            columnRight
        }
        let edgeRight = max(columnRight, sheetRight)
        let gutter = size.width - edgeRight
        guard gutter >= MetaphorMarginLayout.minGutter else { return .sheet }

        let left = (edgeRight + MetaphorMarginLayout.marginConnector).rounded()
        let width = min(
            MetaphorMarginLayout.maxMarginWidth,
            gutter - MetaphorMarginLayout.marginConnector - MetaphorMarginLayout.marginEdge
        ).rounded()

        let headerOffset = max(0, size.height - scrollView.bounds.height)
        let openGroup = review.walk?.at
        let minTop = Self.topPad + (openGroup == nil ? summaryHeight + Self.summaryGap : 0)
        let maxBottom = max(minTop + 120, size.height - Self.bottomPad)

        var notes: [MetaphorMarginLayout.NoteInput] = []
        var openOffscreen = false
        var sideUpdate: OffscreenSide?

        for stop in summary.stopList {
            let isOpen = stop.group == openGroup
            let height = noteHeights[stop.group]
                ?? (isOpen ? Self.fallbackOpenHeight : Self.fallbackSidenoteHeight)
            let anchor = seam.viewportAnchor(forSourceRange: stop.range)

            switch anchor {
            case let .visible(yInScroll):
                let y = yInScroll + headerOffset
                if isOpen {
                    if y < 0 {
                        openOffscreen = true
                        sideUpdate = .above
                    } else if y > size.height {
                        openOffscreen = true
                        sideUpdate = .below
                    }
                }
                notes.append(.init(
                    id: stop.group,
                    anchor: y,
                    height: height,
                    compactHeight: Self.fallbackCompactHeight
                ))
            case .above:
                if isOpen {
                    openOffscreen = true
                    sideUpdate = .above
                    notes.append(.init(
                        id: stop.group,
                        anchor: minTop + MetaphorMarginLayout.connectorY,
                        height: height,
                        compactHeight: Self.fallbackCompactHeight
                    ))
                }
            case .below:
                if isOpen {
                    openOffscreen = true
                    sideUpdate = .below
                    notes.append(.init(
                        id: stop.group,
                        anchor: maxBottom - height + MetaphorMarginLayout.connectorY,
                        height: height,
                        compactHeight: Self.fallbackCompactHeight
                    ))
                }
            case nil:
                if isOpen {
                    openOffscreen = true
                    let fallbackAnchor = lastOpenSide == .below
                        ? maxBottom - height + MetaphorMarginLayout.connectorY
                        : minTop + MetaphorMarginLayout.connectorY
                    notes.append(.init(
                        id: stop.group,
                        anchor: fallbackAnchor,
                        height: height,
                        compactHeight: Self.fallbackCompactHeight
                    ))
                }
            }
        }

        if let sideUpdate, sideUpdate != lastOpenSide {
            DispatchQueue.main.async { lastOpenSide = sideUpdate }
        }

        let placed = MetaphorMarginLayout.place(
            notes: notes,
            openId: openGroup,
            minTop: minTop,
            maxBottom: maxBottom
        )
        let byId = Dictionary(uniqueKeysWithValues: placed.map { ($0.id, $0) })
        return .margin(left: left, width: width, placements: byId, openOffscreen: openOffscreen)
    }

    @ViewBuilder
    private func sheetOverlay(maxHeight: CGFloat) -> some View {
        let stops = summary.stopList
        let activeStop = review.walk?.at.flatMap { group in
            stops.first(where: { $0.group == group })
        }
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            ScrollView {
                if let activeStop {
                    MetaphorStopCardView(
                        ai: ai,
                        review: review,
                        summary: summary,
                        stop: activeStop,
                        theme: styler.theme,
                        offscreen: false
                    )
                    .id(activeStop.group)
                } else {
                    MetaphorSummaryCardView(
                        ai: ai,
                        review: review,
                        summary: summary,
                        theme: styler.theme,
                        inMargin: false
                    )
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxWidth: 460, maxHeight: maxHeight)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16)
            .padding(.bottom, 14)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func marginOverlay(
        left: CGFloat,
        width: CGFloat,
        paneHeight: CGFloat,
        placements: [Int: MetaphorMarginLayout.Placement],
        openOffscreen: Bool
    ) -> some View {
        let stops = summary.stopList
        let openGroup = review.walk?.at
        let maxCardHeight = max(200, paneHeight - Self.topPad - Self.bottomPad)

        return ZStack(alignment: .topLeading) {
            if openGroup == nil {
                MetaphorSummaryCardView(
                    ai: ai,
                    review: review,
                    summary: summary,
                    theme: styler.theme,
                    inMargin: true
                )
                .frame(width: width, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    if abs(height - summaryHeight) > 1 { summaryHeight = height }
                }
                .offset(x: left, y: Self.topPad)
            }

            ForEach(Array(stops.enumerated()), id: \.element.group) { index, stop in
                if let placement = placements[stop.group] {
                    let isOpen = stop.group == openGroup
                    ZStack(alignment: .topLeading) {
                        if !(isOpen && openOffscreen) {
                            MarginConnectorView(
                                elbow: placement.elbow,
                                active: isOpen,
                                theme: styler.theme
                            )
                            .allowsHitTesting(false)
                        }

                        if isOpen {
                            ScrollView {
                                MetaphorStopCardView(
                                    ai: ai,
                                    review: review,
                                    summary: summary,
                                    stop: stop,
                                    theme: styler.theme,
                                    offscreen: openOffscreen
                                )
                                .id(stop.group)
                            }
                            .scrollBounceBehavior(.basedOnSize)
                            .frame(width: width)
                            .frame(maxHeight: maxCardHeight)
                            .fixedSize(horizontal: false, vertical: true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                                if abs((noteHeights[stop.group] ?? 0) - height) > 1 {
                                    noteHeights[stop.group] = height
                                }
                            }
                        } else {
                            MetaphorSidenoteView(
                                stop: stop,
                                index: index,
                                condensed: placement.condensed,
                                dimmed: openGroup != nil,
                                theme: styler.theme
                            ) {
                                Task { await ai.moveMetaphor(.select(stop.group), seen: review) }
                            }
                            .frame(width: width, alignment: .leading)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                                if abs((noteHeights[stop.group] ?? 0) - height) > 1 {
                                    noteHeights[stop.group] = height
                                }
                            }
                        }
                    }
                    .offset(x: left, y: placement.top.rounded())
                    .zIndex(isOpen ? 2 : 1)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .clipped()
    }
}

@MainActor
private enum MetaphorColors {
    static func dot(choice: String?, theme: RectoEditorTheme) -> Color {
        switch choice {
        case "keep":
            Color(nsColor: theme.isLight ? .oklch(0.5, 0.11, 155) : .oklch(0.8, 0.095, 155))
        case "rework":
            Color(nsColor: theme.isLight ? .oklch(0.51, 0.11, 70) : .oklch(0.84, 0.1, 85))
        default:
            Color(nsColor: theme.accent2)
        }
    }
}

private struct MarginConnectorView: View {
    let elbow: CGFloat
    let active: Bool
    let theme: RectoEditorTheme

    var body: some View {
        let connectorWidth = MetaphorMarginLayout.marginConnector
        let yCard = MetaphorMarginLayout.connectorY
        let yAnchor = yCard - elbow
        let top = min(yCard, yAnchor) - 4
        let height = abs(yCard - yAnchor) + 8
        let startY = yAnchor - top
        let endY = yCard - top
        let midX = (connectorWidth / 2).rounded()

        Canvas { context, _ in
            var path = Path()
            path.move(to: CGPoint(x: 2, y: startY))
            if abs(startY - endY) < 1.5 {
                path.addLine(to: CGPoint(x: connectorWidth, y: endY))
            } else {
                path.addLine(to: CGPoint(x: midX, y: startY))
                path.addLine(to: CGPoint(x: midX, y: endY))
                path.addLine(to: CGPoint(x: connectorWidth, y: endY))
            }
            let strokeColor = active
                ? Color(nsColor: theme.accent2).opacity(0.9)
                : Color(nsColor: theme.line).opacity(0.85)
            context.stroke(
                path,
                with: .color(strokeColor),
                style: StrokeStyle(lineWidth: active ? 1.5 : 1, lineCap: .round, lineJoin: .round)
            )
            if active {
                let dot = CGRect(x: -0.5, y: startY - 2.5, width: 5, height: 5)
                context.fill(Path(ellipseIn: dot), with: .color(Color(nsColor: theme.accent2)))
            }
        }
        .frame(width: connectorWidth, height: height)
        .offset(x: -connectorWidth, y: top)
    }
}

private struct MetaphorSummaryCardView: View {
    let ai: AIController
    let review: AIController.LabReview
    let summary: AIController.LabReview.Summary
    let theme: RectoEditorTheme
    let inMargin: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(headline)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Color(nsColor: theme.ink))
                    if summary.kept + summary.flagged > 0 {
                        Text("\(summary.kept) kept · \(summary.flagged) flagged")
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(Color(nsColor: theme.ink2))
                    }
                }
                Spacer(minLength: 0)
                Button(action: ai.dismissReview) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .medium))
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color(nsColor: theme.ink3))
                .accessibilityLabel("Done")
                .help("Done")
            }

            Text(helperText)
                .font(.system(size: 13))
                .lineSpacing(2)
                .foregroundStyle(Color(nsColor: theme.ink3))

            HStack(spacing: 8) {
                if summary.count > 0 {
                    Button(summary.left > 0 ? "Walk through" : "Walk through again") {
                        Task { await ai.moveMetaphor(.start, seen: review) }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(nsColor: theme.accent))
                    .disabled(ai.deciding)
                }
                Button("Done", action: ai.dismissReview)
                    .buttonStyle(.bordered)
                    .keyboardShortcut(.cancelAction)
            }
            .controlSize(.regular)
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color(nsColor: theme.raised))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(Color(nsColor: theme.line), lineWidth: 1)
        )
        .shadow(color: .black.opacity(theme.isLight ? 0.12 : 0.4), radius: 18, y: 8)
    }

    private var headline: String {
        if summary.left > 0 {
            return "Metaphors · \(summary.left) to look at"
        }
        if summary.count == 0 {
            return "Metaphors · none to stop at"
        }
        return "Metaphors · all \(summary.count) looked at"
    }

    private var helperText: String {
        var parts: [String] = []
        if summary.flagged > 0 {
            parts.append("Your flags are in Notes.")
        }
        if inMargin && summary.count > 0 && summary.left > 0 {
            parts.append("Select any note in the margin, or walk through in order.")
        }
        if summary.worn > 0 {
            parts.append(
                "\(summary.worn) more \(summary.worn == 1 ? "phrase has" : "phrases have") a faint dotted line and no stop."
            )
        }
        if review.dropped > 0 {
            parts.append(
                "\(review.dropped) could not be placed exactly and \(review.dropped == 1 ? "is" : "are") not marked."
            )
        }
        parts.append("Assist can miss some.")
        return parts.joined(separator: " ")
    }
}

private struct MetaphorStopCardView: View {
    let ai: AIController
    let review: AIController.LabReview
    let summary: AIController.LabReview.Summary
    let stop: AIController.LabReview.Summary.Stop
    let theme: RectoEditorTheme
    let offscreen: Bool

    @State private var showsView = false

    private var hasPrevious: Bool { summary.index > 0 }
    private var hasNext: Bool { summary.index >= 0 && summary.index < summary.count - 1 }
    private var quoted: String { stop.phrases.map { "“\($0)”" }.joined(separator: " ") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Circle()
                    .fill(MetaphorColors.dot(choice: stop.choice, theme: theme))
                    .frame(width: 7, height: 7)
                Text("\(summary.index + 1) of \(summary.count)")
                    .font(.system(size: 13, weight: .medium).monospacedDigit())
                    .foregroundStyle(Color(nsColor: theme.ink2))
                if let choice = stop.choice {
                    Text("· \(choice == "keep" ? "kept" : "flagged")")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MetaphorColors.dot(choice: choice, theme: theme))
                }
                Spacer(minLength: 0)
                if offscreen {
                    Button {
                        ai.revealCurrentMetaphor()
                    } label: {
                        Label("Show", systemImage: "scope")
                            .font(.system(size: 12))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color(nsColor: theme.ink2))
                    .help("Scroll to passage")
                }
                Button {
                    Task { await ai.moveMetaphor(.back, seen: review) }
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 11, weight: .medium))
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color(nsColor: hasPrevious ? theme.ink2 : theme.ink3).opacity(hasPrevious ? 1 : 0.45))
                .disabled(!hasPrevious || ai.deciding)
                .accessibilityLabel("Back")
                .help("Previous metaphor")

                Button {
                    Task { await ai.moveMetaphor(.next, seen: review) }
                } label: {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .medium))
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color(nsColor: hasNext ? theme.ink2 : theme.ink3).opacity(hasNext ? 1 : 0.45))
                .disabled(!hasNext || ai.deciding)
                .accessibilityLabel("Next metaphor")
                .help("Next metaphor")

                Button {
                    Task { await ai.moveMetaphor(.close, seen: review) }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .medium))
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color(nsColor: theme.ink3))
                .disabled(ai.deciding)
                .accessibilityLabel("Return to overview")
                .help("Overview")
            }

            Divider().overlay(Color(nsColor: theme.line))

            VStack(alignment: .leading, spacing: 8) {
                Text(quoted)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Color(nsColor: theme.ink))
                    .fixedSize(horizontal: false, vertical: true)

                if !stop.reason.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("TAKEN LITERALLY")
                            .font(.system(size: 11, weight: .medium))
                            .tracking(0.5)
                            .foregroundStyle(Color(nsColor: theme.ink3))
                        Text(stop.reason)
                            .font(.system(size: 14))
                            .lineSpacing(3)
                            .foregroundStyle(Color(nsColor: theme.ink2))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                if showsView {
                    VStack(alignment: .leading, spacing: 6) {
                        if let feeling = stop.feeling, !feeling.isEmpty {
                            labeledLine("Feeling: ", feeling)
                        }
                        if let real = stop.real, !real.isEmpty {
                            labeledLine("Could it happen? ", real)
                        }
                        labeledLine("Assist’s view: ", viewOf(stop))
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color(nsColor: theme.sheet).opacity(0.75))
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(Color(nsColor: theme.line), lineWidth: 1)
                    )
                }
            }
            .textSelection(.enabled)

            Divider().overlay(Color(nsColor: theme.line))

            VStack(alignment: .leading, spacing: 10) {
                Text("Does this picture do the job here?")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Color(nsColor: theme.ink))

                HStack(spacing: 8) {
                    decisionButton("Keep it", systemImage: "checkmark", active: stop.choice == "keep", action: .keep)
                    decisionButton("Flag to rework", systemImage: "flag", active: stop.choice == "rework", action: .rework)
                }
                .controlSize(.regular)

                HStack {
                    if !showsView {
                        Button {
                            showsView = true
                        } label: {
                            Label("Show Assist’s view", systemImage: "chevron.down")
                                .font(.system(size: 13))
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Color(nsColor: theme.ink2))
                    }
                    Spacer(minLength: 0)
                    Button("Done", action: ai.dismissReview)
                        .buttonStyle(.plain)
                        .font(.system(size: 13))
                        .foregroundStyle(Color(nsColor: theme.ink2))
                }
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color(nsColor: theme.raised))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(Color(nsColor: theme.line), lineWidth: 1)
        )
        .shadow(color: .black.opacity(theme.isLight ? 0.14 : 0.45), radius: 22, y: 10)
        .onKeyPress(.escape) {
            Task { await ai.moveMetaphor(.close, seen: review) }
            return .handled
        }
        .onKeyPress(.leftArrow) {
            guard hasPrevious else { return .ignored }
            Task { await ai.moveMetaphor(.back, seen: review) }
            return .handled
        }
        .onKeyPress(.rightArrow) {
            guard hasNext else { return .ignored }
            Task { await ai.moveMetaphor(.next, seen: review) }
            return .handled
        }
    }

    @ViewBuilder
    private func decisionButton(
        _ title: String,
        systemImage: String,
        active: Bool,
        action: AIController.LabReview.Action
    ) -> some View {
        let button = Button {
            Task { await ai.moveMetaphor(action, seen: review) }
        } label: {
            Label(title, systemImage: systemImage)
                .frame(maxWidth: .infinity)
        }
        .disabled(ai.deciding)

        if active {
            button
                .buttonStyle(.borderedProminent)
                .tint(Color(nsColor: theme.accent))
        } else {
            button.buttonStyle(.bordered)
        }
    }

    private func labeledLine(_ label: String, _ value: String) -> some View {
        Text(
            "\(Text(label).foregroundStyle(Color(nsColor: theme.ink3)))\(Text(value).foregroundStyle(Color(nsColor: theme.ink2)))"
        )
            .font(.system(size: 13.5))
            .lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func viewOf(_ stop: AIController.LabReview.Summary.Stop) -> String {
        if let doubt = stop.doubt, !doubt.isEmpty { return doubt }
        if stop.real?.range(of: #"(?i)^no\b"#, options: .regularExpression) != nil {
            return "It found no fault, but the picture could not happen. Look closely."
        }
        return "It sees no problem here."
    }
}

private struct MetaphorSidenoteView: View {
    let stop: AIController.LabReview.Summary.Stop
    let index: Int
    let condensed: Bool
    let dimmed: Bool
    let theme: RectoEditorTheme
    let onSelect: () -> Void

    @State private var hovered = false

    private var quoted: String { stop.phrases.map { "“\($0)”" }.joined(separator: " ") }

    var body: some View {
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(MetaphorColors.dot(choice: stop.choice, theme: theme))
                        .frame(width: 6, height: 6)
                    Text("\(index + 1)")
                        .font(.system(size: 12).monospacedDigit())
                        .foregroundStyle(Color(nsColor: theme.ink3))
                    Text(quoted)
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Color(nsColor: hovered ? theme.ink : theme.ink2))
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let choice = stop.choice {
                        Text("· \(choice == "keep" ? "kept" : "flagged")")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Color(nsColor: theme.ink3))
                    }
                    Spacer(minLength: 0)
                }
                if !condensed && !stop.reason.isEmpty {
                    Text(stop.reason)
                        .font(.system(size: 13.5))
                        .lineSpacing(2)
                        .foregroundStyle(Color(nsColor: theme.ink2))
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(hovered ? Color(nsColor: theme.raised).opacity(0.65) : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(noteOpacity)
        .onHover { hovered = $0 }
    }

    private var noteOpacity: Double {
        if hovered { return 1 }
        if dimmed { return 0.45 }
        return stop.choice == nil ? 1 : 0.62
    }
}

private struct MarginScrollObserver: NSViewRepresentable {
    let seam: RectoTextView?
    let onChange: @MainActor () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onChange: onChange) }

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        context.coordinator.attach(to: seam)
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        context.coordinator.onChange = onChange
        context.coordinator.attach(to: seam)
    }

    static func dismantleNSView(_ nsView: NSView, coordinator: Coordinator) {
        coordinator.detach()
    }

    @MainActor
    final class Coordinator {
        var onChange: @MainActor () -> Void
        private weak var observedScrollView: NSScrollView?
        private var observers: [NSObjectProtocol] = []
        private var scheduled = false

        init(onChange: @escaping @MainActor () -> Void) {
            self.onChange = onChange
        }

        func attach(to seam: RectoTextView?) {
            let scrollView = seam?.scrollView
            if scrollView === observedScrollView { return }
            detach()
            observedScrollView = scrollView
            guard let scrollView else { return }

            let clipView = scrollView.contentView
            clipView.postsBoundsChangedNotifications = true
            scrollView.postsFrameChangedNotifications = true
            let center = NotificationCenter.default

            observers.append(center.addObserver(
                forName: NSView.boundsDidChangeNotification,
                object: clipView,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.schedule() }
            })
            observers.append(center.addObserver(
                forName: NSView.frameDidChangeNotification,
                object: scrollView,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.schedule() }
            })
            if let storage = seam?.nsTextView?.textStorage {
                observers.append(center.addObserver(
                    forName: NSTextStorage.didProcessEditingNotification,
                    object: storage,
                    queue: .main
                ) { [weak self] _ in
                    MainActor.assumeIsolated { self?.schedule() }
                })
            }
            schedule()
        }

        func detach() {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
            observers.removeAll()
            observedScrollView = nil
        }

        private func schedule() {
            guard !scheduled else { return }
            scheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.scheduled = false
                self.onChange()
            }
        }
    }
}
