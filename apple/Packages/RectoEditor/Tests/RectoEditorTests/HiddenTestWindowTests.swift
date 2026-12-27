import AppKit
import SwiftUI
import Testing
@testable import RectoEditor

@Suite("Hidden test windows", .serialized)
@MainActor
struct HiddenTestWindowTests {
    @Test("the harness window stays transparent on screen")
    func harness() {
        let harness = WindowHarness(Text("Hidden"))
        defer { harness.tearDown() }
        #expect(harness.window.isVisible)
        #expect(harness.window.alphaValue == 0)
    }

    @Test("only the harness puts a window on screen in the package tests")
    func onlyTheHarnessShowsWindows() throws {
        let here = URL(filePath: #filePath)
        let packages = here.deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let shows = #/(?:orderFront|orderBack|orderFrontRegardless|makeKeyAndOrderFront|showWindow|runModal|beginSheet|NSPopover)\(/#
        let exempt: Set = [here.lastPathComponent, "WindowHarness.swift"]
        var checked = 0
        for package in try FileManager.default.contentsOfDirectory(at: packages, includingPropertiesForKeys: nil) {
            guard let files = FileManager.default.enumerator(
                at: package.appending(path: "Tests"), includingPropertiesForKeys: nil
            ) else { continue }
            for case let file as URL in files where file.pathExtension == "swift" && !exempt.contains(file.lastPathComponent) {
                checked += 1
                let source = try String(contentsOf: file, encoding: .utf8)
                #expect(source.firstMatch(of: shows) == nil, "\(file.lastPathComponent) must use WindowHarness")
            }
        }
        #expect(checked > 0)
    }
}
