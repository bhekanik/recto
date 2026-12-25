import AppKit
import RectoSync
import SwiftUI

/// `components/share-dialog.tsx`: give someone access by email at a role, copy
/// the link to send them, see who has access, remove it.
struct ShareSheet: View {
    enum People: Equatable {
        case loading
        case unsynced
        case failed
        case loaded([RemoteShare])

        /// A failure keeps a list that is already on screen.
        mutating func fail() {
            if case .loaded = self { return }
            self = .failed
        }
    }

    let title: String
    let cloud: CloudDocumentContext?
    let dismiss: () -> Void
    @Environment(\.rectoWebOrigin) private var webOrigin
    @State private var people = People.loading
    @State private var attempt = 0
    @State private var email = ""
    @State private var role: RemoteShare.Role = .suggester
    @State private var error: String?
    @State private var pending = false
    @State private var sharedWith: String?
    @State private var linkCopied = false
    @State private var removal: RemoteShare?
    @State private var removalFailed = false

    private var link: URL? {
        guard let webOrigin, let convexId = cloud?.convexId else { return nil }
        return DocumentLink.webURL(origin: webOrigin, convexId: convexId)
    }

    private var hasNewAccess: Bool {
        guard let sharedWith, case .loaded(let shares) = people else { return false }
        return shares.contains { $0.granteeEmail == sharedWith.lowercased() }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Share “\(title)”").font(.headline)
            Text("Add someone’s email, then send them the link. They sign in with that address to open it.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            form
            Divider()
            peopleSection
            HStack {
                Spacer()
                Button("Done", action: dismiss).keyboardShortcut(.cancelAction)
            }
        }
        .padding(20)
        .frame(width: 440)
        .task(id: attempt) { await follow() }
        .confirmationDialog(
            "Remove access?",
            isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
            titleVisibility: .visible,
            presenting: removal
        ) { share in
            Button("Remove access", role: .destructive) { Task { await revoke(share) } }
        } message: { share in
            Text("\(share.granteeEmail) loses access to this document now. The comments and suggestions they already made stay here.")
        }
        .alert("Access wasn’t removed", isPresented: $removalFailed) {} message: {
            Text("They still have access. Check that you’re online, then try again.")
        }
    }

    @ViewBuilder
    private var form: some View {
        TextField("Email", text: $email, prompt: Text(verbatim: "name@example.com"))
            .textFieldStyle(.roundedBorder)
            .onSubmit { Task { await share() } }
        if let error {
            Text(error)
                .font(.callout)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
        }
        Picker("What they can do", selection: $role) {
            ForEach(RemoteShare.Role.allCases, id: \.self) { role in
                Text("\(role.label): \(role.hint)").tag(role)
            }
        }
        .pickerStyle(.radioGroup)
        Text("AI features are off while a document is shared.")
            .font(.callout)
            .foregroundStyle(.secondary)
        HStack {
            Spacer()
            if let link {
                Button(linkCopied ? "Link copied" : "Copy link") { copy(link) }
            }
            Button(pending ? "Sharing…" : "Share") { Task { await share() } }
                .buttonStyle(.borderedProminent)
                .disabled(pending || cloud?.convexId == nil)
        }
        if let sharedWith, hasNewAccess {
            Text(link == nil
                ? "\(sharedWith) now has access. Recto doesn’t send an email, so let them know."
                : "\(sharedWith) now has access. Recto doesn’t send an email, so copy the link and send it to them.")
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var peopleSection: some View {
        Text("People with access").font(.subheadline.weight(.medium))
        switch people {
        case .loading:
            Text("Loading…").font(.callout).foregroundStyle(.secondary)
        case .unsynced:
            Text("This document hasn’t synced yet. You can share it once it has.")
                .font(.callout).foregroundStyle(.secondary)
        case .failed:
            HStack {
                Text("Recto couldn’t load who has access.").font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Try again") {
                    people = .loading
                    attempt += 1
                }
            }
        case .loaded(let shares) where shares.isEmpty:
            Text("Only you can see this document.").font(.callout).foregroundStyle(.secondary)
        case .loaded(let shares):
            ForEach(shares) { share in
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(share.granteeEmail).lineLimit(1).truncationMode(.middle)
                        Text(share.role.access).font(.callout).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Remove…") { removal = share }
                        .controlSize(.small)
                        .accessibilityLabel("Remove \(share.granteeEmail)")
                }
            }
        }
    }

    private func copy(_ link: URL) {
        NSPasteboard.general.clearContents()
        linkCopied = NSPasteboard.general.setString(link.absoluteString, forType: .string)
    }

    private func follow() async {
        guard let cloud, let convexId = cloud.convexId else {
            people = .unsynced
            return
        }
        let stream: AsyncThrowingStream<[RemoteShare], any Error> =
            await cloud.api.subscribe(ConvexFunction.reviewListShares, args: ["documentId": .string(convexId)])
        do {
            for try await list in stream { people = .loaded(list) }
        } catch {
            people.fail()
        }
    }

    private func share() async {
        guard !pending, let cloud, let convexId = cloud.convexId else { return }
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.wholeMatch(of: /[^\s@]+@[^\s@]+/) != nil else {
            error = "Enter a full email address, such as name@example.com."
            return
        }
        pending = true
        error = nil
        sharedWith = nil
        defer { pending = false }
        do {
            let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.reviewAddShare, args: [
                "documentId": .string(convexId), "email": .string(trimmed), "role": .string(role.rawValue),
            ])
            email = ""
            sharedWith = trimmed
            linkCopied = false
        } catch {
            self.error = "\(trimmed) was not added. Check that it isn’t your own address and that you’re online, then try again."
        }
    }

    private func revoke(_ share: RemoteShare) async {
        guard let cloud else { return }
        do {
            let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.reviewRevokeShare, args: ["shareId": .string(share.id)])
        } catch {
            removalFailed = true
        }
    }
}
