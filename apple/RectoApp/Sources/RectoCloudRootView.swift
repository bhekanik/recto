import RectoAuth
import SwiftUI

struct RectoCloudRootView: View {
    enum Route: Equatable {
        case opening
        case startupFailure(String)
        case signedOut
        case signedIn
        case blocked(owner: String, count: Int)
        case convexLoginRequired
    }

    let model: RectoApplicationModel

    var body: some View {
        Group {
            switch Self.route(startup: model.startupState, auth: model.authStatus) {
            case .opening:
                ProgressView("Opening Recto…")
                    .task { await model.start() }
            case .startupFailure(let message):
                ContentUnavailableView {
                    Label("Recto couldn’t open your library", systemImage: "exclamationmark.icloud")
                } description: {
                    Text(message).textSelection(.enabled)
                } actions: {
                    Button("Try again") { model.retryStartup() }
                }
            case .signedOut:
                EmailSignInView(model: model)
            case .signedIn:
                CloudLibraryView(model: model).id(model.authStatus.userId)
            case .blocked(_, let count):
                RetainedWorkView(model: model, count: count)
            case .convexLoginRequired:
                ContentUnavailableView {
                    Label("Recto can’t check your account", systemImage: "icloud.slash")
                } description: {
                    Text(model.connectionRetryFailed && !model.isRetryingConnection
                        ? "That didn’t work. Check your internet connection, then try again. Changes that haven’t synced are safe on this Mac."
                        : "Your documents stay locked until it can. Recto tries again when your connection comes back. Changes that haven’t synced are safe on this Mac.")
                } actions: {
                    Button(model.isRetryingConnection ? "Trying…" : "Try again") {
                        Task { await model.retryConnection() }
                    }
                    .disabled(model.isRetryingConnection)
                }
            }
        }
        .frame(minWidth: 800, minHeight: 560)
    }

    static func route(
        startup: RectoApplicationModel.StartupState, auth: AuthStatus
    ) -> Route {
        switch startup {
        case .idle, .loading: .opening
        case .failed(let message): .startupFailure(message)
        case .ready:
            switch auth {
            case .loading: .opening
            case .signedOut: .signedOut
            case .signedIn, .offlineCached: .signedIn
            case .blockedByRetainedWork(let owner, let count): .blocked(owner: owner, count: count)
            case .convexLoginRequired: .convexLoginRequired
            }
        }
    }
}

private struct RetainedWorkView: View {
    let model: RectoApplicationModel
    let count: Int
    @State private var confirmingDiscard = false

    private var changes: String { count == 1 ? "1 change" : "\(count) changes" }

    var body: some View {
        ContentUnavailableView {
            Label("This Mac has unsynced changes from another account", systemImage: "externaldrive.badge.exclamationmark")
        } description: {
            Text("\(changes) never left this Mac. Sign in with that account to keep the work, or delete it to continue.")
            if let errorMessage = model.errorMessage {
                Text(errorMessage).foregroundStyle(.red).textSelection(.enabled)
            }
        } actions: {
            Button("Sign in with the other account") {
                Task { await model.cancelBlockedSignIn() }
            }
            Button("Delete the changes…", role: .destructive) {
                confirmingDiscard = true
            }
        }
        .confirmationDialog(
            "Delete \(changes) from this Mac?",
            isPresented: $confirmingDiscard,
            titleVisibility: .visible
        ) {
            Button("Delete the changes", role: .destructive) {
                Task { await model.discardRetainedWork() }
            }
        } message: {
            Text("This work was never synced, so you can’t get it back.")
        }
    }
}
