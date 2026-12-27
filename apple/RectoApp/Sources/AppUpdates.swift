import Combine
import Sparkle
import SwiftUI

@MainActor
final class AppUpdates: ObservableObject {
    static let shared = AppUpdates()

    private let controller = SPUStandardUpdaterController(
        startingUpdater: false, updaterDelegate: nil, userDriverDelegate: nil)

    @Published private(set) var canCheck = false
    @Published private(set) var checksAutomatically = false
    @Published private(set) var installsAutomatically = false

    private init() {
        let updater = controller.updater
        updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheck)
        updater.publisher(for: \.automaticallyChecksForUpdates).assign(to: &$checksAutomatically)
        updater.publisher(for: \.automaticallyDownloadsUpdates).assign(to: &$installsAutomatically)
    }

    func start() {
        controller.startUpdater()
    }

    func checkNow() {
        controller.checkForUpdates(nil)
    }

    func setChecks(_ enabled: Bool) {
        if !enabled { setInstalls(false) }
        controller.updater.automaticallyChecksForUpdates = enabled
    }

    func setInstalls(_ enabled: Bool) {
        controller.updater.automaticallyDownloadsUpdates = enabled
    }
}

struct UpdateSettings: View {
    @ObservedObject private var updates = AppUpdates.shared

    var body: some View {
        Section("Updates") {
            Toggle("Check for updates automatically", isOn: Binding(
                get: { updates.checksAutomatically }, set: updates.setChecks))
            Toggle(isOn: Binding(
                get: { updates.installsAutomatically }, set: updates.setInstalls)) {
                SettingLabel(
                    title: "Install updates automatically",
                    caption: "Recto downloads updates in the background and installs them when you quit.",
                    symbol: "arrow.down.circle", tint: .blue)
            }
            .disabled(!updates.checksAutomatically)
            LabeledContent("Version \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")") {
                Button("Check for Updates…", action: updates.checkNow)
                    .disabled(!updates.canCheck)
            }
        }
    }
}
