import CoreGraphics

struct MetaphorMarginLayout {
    static let minGutter: CGFloat = 280
    static let maxMarginWidth: CGFloat = 340
    static let marginConnector: CGFloat = 24
    static let marginEdge: CGFloat = 16
    static let noteGap: CGFloat = 10
    static let collapseAfter: CGFloat = 220
    static let connectorY: CGFloat = 14

    struct NoteInput: Equatable, Sendable {
        let id: Int
        let anchor: CGFloat
        let height: CGFloat
        let compactHeight: CGFloat
    }

    struct Placement: Equatable, Sendable {
        let id: Int
        let top: CGFloat
        let anchor: CGFloat
        let condensed: Bool
        let elbow: CGFloat
    }

    static func clamp(_ value: CGFloat, min lower: CGFloat, max upper: CGFloat) -> CGFloat {
        Swift.min(Swift.max(value, lower), Swift.max(lower, upper))
    }

    static func place(
        notes: [NoteInput],
        openId: Int?,
        minTop: CGFloat,
        maxBottom: CGFloat
    ) -> [Placement] {
        guard !notes.isEmpty else { return [] }
        let sorted = notes.sorted { lhs, rhs in
            if lhs.anchor != rhs.anchor { return lhs.anchor < rhs.anchor }
            return lhs.id < rhs.id
        }

        guard let openId, let openIndex = sorted.firstIndex(where: { $0.id == openId }) else {
            var prevBottom = minTop - noteGap
            return sorted.map { note in
                let idealTop = note.anchor - connectorY
                let top = max(idealTop, prevBottom + noteGap)
                let condensed = top - idealTop > collapseAfter
                let height = condensed ? note.compactHeight : note.height
                prevBottom = top + height
                return Placement(
                    id: note.id,
                    top: top,
                    anchor: note.anchor,
                    condensed: condensed,
                    elbow: top + connectorY - note.anchor
                )
            }
        }

        let openNote = sorted[openIndex]
        let openIdeal = openNote.anchor - connectorY
        let openTop = clamp(openIdeal, min: minTop, max: maxBottom - openNote.height)
        var results = Array<Placement?>(repeating: nil, count: sorted.count)
        results[openIndex] = Placement(
            id: openNote.id,
            top: openTop,
            anchor: openNote.anchor,
            condensed: false,
            elbow: openTop + connectorY - openNote.anchor
        )

        var nextTop = openTop
        if openIndex > 0 {
            for index in stride(from: openIndex - 1, through: 0, by: -1) {
                let note = sorted[index]
                let idealTop = note.anchor - connectorY
                var top = min(idealTop, nextTop - noteGap - note.height)
                let condensed = idealTop - top > collapseAfter
                if condensed {
                    top = min(idealTop, nextTop - noteGap - note.compactHeight)
                }
                results[index] = Placement(
                    id: note.id,
                    top: top,
                    anchor: note.anchor,
                    condensed: condensed,
                    elbow: top + connectorY - note.anchor
                )
                nextTop = top
            }
        }

        var prevBottom = openTop + openNote.height
        if openIndex + 1 < sorted.count {
            for index in (openIndex + 1)..<sorted.count {
                let note = sorted[index]
                let idealTop = note.anchor - connectorY
                let top = max(idealTop, prevBottom + noteGap)
                let condensed = top - idealTop > collapseAfter
                let height = condensed ? note.compactHeight : note.height
                results[index] = Placement(
                    id: note.id,
                    top: top,
                    anchor: note.anchor,
                    condensed: condensed,
                    elbow: top + connectorY - note.anchor
                )
                prevBottom = top + height
            }
        }

        return results.compactMap { $0 }
    }
}
