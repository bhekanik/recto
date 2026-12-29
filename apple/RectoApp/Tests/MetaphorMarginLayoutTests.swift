import Foundation
import Testing
@testable import Recto

@Suite("Metaphor marginalia")
struct MetaphorMarginLayoutTests {
    @Test("places overview notes beside their lines without overlap")
    func overviewPlacement() {
        let placed = MetaphorMarginLayout.place(
            notes: [
                .init(id: 0, anchor: 100, height: 70, compactHeight: 28),
                .init(id: 1, anchor: 120, height: 70, compactHeight: 28),
                .init(id: 2, anchor: 340, height: 70, compactHeight: 28),
            ],
            openId: nil,
            minTop: 20,
            maxBottom: 800
        )

        #expect(placed.count == 3)
        #expect(placed[0].top == 100 - MetaphorMarginLayout.connectorY)
        #expect(placed[0].elbow == 0)
        #expect(placed[1].top == placed[0].top + 70 + MetaphorMarginLayout.noteGap)
        #expect(placed[1].elbow > 0)
        #expect(placed[2].top == 340 - MetaphorMarginLayout.connectorY)
        #expect(placed[2].elbow == 0)
    }

    @Test("clamps the open card inside the pane and pushes neighbors clear")
    func openCardClamping() {
        let placed = MetaphorMarginLayout.place(
            notes: [
                .init(id: 0, anchor: 200, height: 70, compactHeight: 28),
                .init(id: 1, anchor: 540, height: 260, compactHeight: 28),
                .init(id: 2, anchor: 560, height: 70, compactHeight: 28),
            ],
            openId: 1,
            minTop: 16,
            maxBottom: 600
        )

        let open = placed.first(where: { $0.id == 1 })
        let before = placed.first(where: { $0.id == 0 })
        let after = placed.first(where: { $0.id == 2 })

        #expect(open?.top == CGFloat(600 - 260))
        #expect(open?.condensed == false)
        #expect((before?.top ?? 0) + 70 + MetaphorMarginLayout.noteGap <= (open?.top ?? 0))
        #expect((after?.top ?? 0) >= (open?.top ?? 0) + 260 + MetaphorMarginLayout.noteGap)
    }

    @Test("condenses notes pushed past the collapse threshold")
    func condensedNotes() {
        let notes = (0..<6).map { id in
            MetaphorMarginLayout.NoteInput(
                id: id,
                anchor: 100 + CGFloat(id * 4),
                height: 90,
                compactHeight: 28
            )
        }
        let placed = MetaphorMarginLayout.place(notes: notes, openId: nil, minTop: 16, maxBottom: 900)
        let displaced = placed.filter {
            $0.top - ($0.anchor - MetaphorMarginLayout.connectorY) > MetaphorMarginLayout.collapseAfter
        }

        let allCondensed = displaced.allSatisfy(\.condensed)
        #expect(!displaced.isEmpty)
        #expect(allCondensed)
    }

    @Test("supports direct stop selection, stepping forward, and closing back to overview")
    func directSelectionAndNavigation() async throws {
        let text = "Time flies. Ice melts."
        let raw = #"{"assessment":"","findings":[{"from":0,"to":10,"group":0,"worn":false,"reason":"Time has wings."},{"from":12,"to":21,"group":1,"worn":false,"reason":"Ice turns to water."}],"openings":[],"dropped":0}"#
        let result = try JSONDecoder().decode(AIClient.ReviewResult.self, from: Data(raw.utf8))
        let review = AIController.LabReview(
            pass: .metaphors,
            assessment: "",
            findings: result.findings,
            opening: nil,
            openings: [],
            dropped: 0,
            text: text
        )

        let overview = try await review.updating(.follow, on: text)
        #expect(overview.summary?.stopList.count == 2)
        #expect(overview.summary?.stopList.first?.reason == "Time has wings.")

        let jumped = try await overview.updating(.select(1), on: text)
        #expect(jumped.walk?.at == 1)

        let closed = try await jumped.updating(.close, on: text)
        #expect(closed.walk?.at == nil)

        let started = try await closed.updating(.start, on: text)
        #expect(started.walk?.at == 0)

        let stepped = try await started.updating(.next, on: text)
        #expect(stepped.walk?.at == 1)
    }
}
