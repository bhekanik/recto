import ClerkKit
@preconcurrency import ConvexMobile
import Foundation
import RectoStore
import Testing

@testable import RectoAuth

/// A JWT with the given claims. Unsigned — nothing here verifies signatures;
/// Convex does that server-side.
private func makeJWT(audience: String?, subject: String = "user_1", ttl: TimeInterval = 60)
  -> String
{
  func segment(_ object: [String: Any]) -> String {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
  let issuedAt = Date().timeIntervalSince1970
  var claims: [String: Any] = [
    "sub": subject,
    "iss": "https://musical-flounder-88.clerk.accounts.dev",
    "iat": issuedAt,
    "exp": issuedAt + ttl,
  ]
  if let audience { claims["aud"] = audience }
  return "\(segment(["alg": "RS256", "typ": "JWT"])).\(segment(claims)).signature"
}

@Suite("JWT claims", .timeLimit(.minutes(1)))
struct JWTClaimsTests {
  @Test("a convex-template token is recognised")
  func templatedToken() throws {
    let claims = try #require(JWTClaims(token: makeJWT(audience: "convex")))
    #expect(claims.audience == "convex")
    #expect(claims.subject == "user_1")
    #expect(claims.lifetimeSeconds == 60)
    #expect(claims.isExpired() == false)
    #expect(claims.fingerprint.count == 8)
  }

  @Test("the default session token has no convex audience")
  func defaultToken() throws {
    // This is what `clerk-convex-swift`'s stock provider produces, and what
    // Convex rejects as a silent one-second reconnect loop (N0a).
    let claims = try #require(JWTClaims(token: makeJWT(audience: nil)))
    #expect(claims.audience == nil)
    #expect(claims.description.contains("aud=<none>"))
  }

  @Test("expiry is reported with leeway")
  func expiry() throws {
    let claims = try #require(JWTClaims(token: makeJWT(audience: "convex", ttl: 30)))
    #expect(claims.isExpired() == false)
    // Clerk's convex-template tokens live 60s; anything treating one as durable
    // across an app suspend is wrong.
    #expect(claims.isExpired(leeway: 45))
  }

  @Test("fingerprints identify a token without revealing it")
  func fingerprints() throws {
    let token = makeJWT(audience: "convex")
    let other = makeJWT(audience: "convex", subject: "user_2")
    let a = try #require(JWTClaims(token: token))
    let b = try #require(JWTClaims(token: token))
    let c = try #require(JWTClaims(token: other))
    #expect(a.fingerprint == b.fingerprint)
    #expect(a.fingerprint != c.fingerprint)
    #expect(!token.contains(a.fingerprint))
  }

  @Test("garbage is rejected rather than half-parsed")
  func garbage() {
    #expect(JWTClaims(token: "") == nil)
    #expect(JWTClaims(token: "not.a.jwt") == nil)
    #expect(JWTClaims(token: "onlyonesegment") == nil)
  }
}

@Suite("auth features", .timeLimit(.minutes(1)))
struct AuthFeatureTests {
  @Test("Apple and passkeys are off until the Clerk dashboard is configured")
  func defaultsOff() {
    #expect(AuthFeatures.current.appleSignIn == false)
    #expect(AuthFeatures.current.passkeys == false)
  }

  @Test("a disabled method reports why instead of failing at the provider")
  func disabledMethodsThrow() async throws {
    let auth = await RectoAuth(store: try RectoStore.inMemory(), features: AuthFeatures())
    await #expect(throws: RectoAuthError.featureDisabled("Sign in with Apple")) {
      try await auth.signInWithApple()
    }
    await #expect(throws: RectoAuthError.featureDisabled("Passkeys")) {
      try await auth.signInWithPasskey()
    }
  }

  @Test("status starts as loading, not signed out")
  func startsLoading() async throws {
    // Showing the signed-out screen before Clerk has restored the keychain
    // session is the difference between "sign in again" and a cold launch.
    let auth = await RectoAuth(store: try RectoStore.inMemory())
    #expect(await auth.status == .loading)
    #expect(await auth.status.userId == nil)
  }
}

@Suite("cold session restoration", .timeLimit(.minutes(1)))
struct ColdSessionRestorationTests {
  @MainActor
  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor RestoreGate {
    private var entered = false
    private var entryWaiters: [CheckedContinuation<Void, Never>] = []
    private var releaseWaiter: CheckedContinuation<Void, Never>?

    func suspend() async {
      entered = true
      let waiters = entryWaiters
      entryWaiters.removeAll()
      waiters.forEach { $0.resume() }
      await withCheckedContinuation { releaseWaiter = $0 }
    }

    func waitUntilEntered() async {
      guard !entered else { return }
      await withCheckedContinuation { entryWaiters.append($0) }
    }

    func release() {
      releaseWaiter?.resume()
      releaseWaiter = nil
    }
  }

  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private(set) var events: [String] = []
    func stop() async { events.append("sync.stop") }
    func start() async { events.append("sync.start") }
    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      events.append("sessions.freeze")
      return EditSessionFreezeToken()
    }
    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      events.append("sessions.resume")
      return true
    }
    func invalidateAll() async { events.append("sessions.invalidate") }
  }

  @Test("a restored Clerk session authenticates Convex and starts sync")
  func restoredSessionStartsSync() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    let logins = Counter()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLogin = { await logins.bump(); return true }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")

    #expect(await logins.value == 1)
    #expect(await auth.status == .signedIn(userId: "user-restored"))
    #expect(await coordinator.events == ["sessions.freeze", "sessions.resume", "sync.start"])
  }

  @Test("a transient offline failure on relaunch opens the cached mirror without starting sync")
  func restoredSessionOfflineOpensCachedMirror() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-cached", title: "Cached", markdown: "offline copy", wordCount: 2,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")

    #expect(await auth.status == .offlineCached(userId: "user-restored"))
    #expect(await auth.status.hasLibraryAccess)
    #expect(await coordinator.events == ["sessions.freeze", "sessions.resume"])
    #expect(await coordinator.events.contains("sync.start") == false)
    #expect(try await store.document(localId: "doc-cached")?.markdown == "offline copy")
  }

  @Test("relaunch with a transient failure for an uncached user blocks instead of opening offline")
  func restoredSessionOfflineUncachedUserBlocks() async throws {
    let store = try RectoStore.inMemory()
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-new" }
      auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    }

    await auth.restoreSessionForTesting(userId: "user-new")

    #expect(await auth.status == .convexLoginRequired(userId: "user-new"))
    #expect(await coordinator.events.contains("sessions.resume") == false)
    #expect(await coordinator.events.contains("sync.start") == false)
  }

  @Test("relaunch with a hard auth failure stays signed out and clears the cached mirror")
  func restoredSessionHardAuthFailureSignsOutAndPurges() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-cached", title: "Private", markdown: "secret", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    let accountEnded = Counter()
    let convexLogouts = Counter()
    await MainActor.run {
      auth.onAccountEnd = { Task { await accountEnded.bump() } }
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLoginResult = { .hardAuthFailure }
      auth.convexAuthProvider.convexLogout = { await convexLogouts.bump() }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")

    #expect(await auth.status == .signedOut)
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == nil)
    #expect(await coordinator.events.contains("sessions.resume") == false)
    #expect(await coordinator.events.contains("sessions.invalidate"))
    #expect(await coordinator.events.contains("sync.start") == false)
    #expect(await convexLogouts.value >= 1)
    for _ in 0..<50 where await accountEnded.value == 0 { await Task.yield() }
    #expect(await accountEnded.value == 1)
  }

  @Test("offline relaunch revalidates and starts sync when connectivity returns")
  func offlineRelaunchRevalidatesOnReconnect() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    let attempts = Counter()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLoginResult = {
        await attempts.bump() == 1 ? .transientFailure : .succeeded
      }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(await auth.status == .offlineCached(userId: "user-restored"))
    #expect(await coordinator.events.contains("sync.start") == false)

    #expect(await auth.recoverConvexLoginIfNeeded())
    #expect(await auth.status == .signedIn(userId: "user-restored"))
    #expect(await coordinator.events.contains("sync.start"))
    #expect(await attempts.value == 2)
  }

  @Test("offline relaunch signs out and purges cached data if Clerk later rejects with hard auth failure")
  func offlineRelaunchHardRejectionOnReconnectSignsOutAndPurges() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-cached", title: "Cached", markdown: "private", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    let attempts = Counter()
    let accountEnded = Counter()
    await MainActor.run {
      auth.onAccountEnd = { Task { await accountEnded.bump() } }
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLoginResult = {
        await attempts.bump() == 1 ? .transientFailure : .hardAuthFailure
      }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(await auth.status == .offlineCached(userId: "user-restored"))
    #expect(try await store.documents().count == 1)

    #expect(await auth.recoverConvexLoginIfNeeded() == false)
    #expect(await auth.status == .signedOut)
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == nil)
    #expect(await coordinator.events.contains("sessions.invalidate"))
    #expect(await coordinator.events.contains("sync.start") == false)
    for _ in 0..<50 where await accountEnded.value == 0 { await Task.yield() }
    #expect(await accountEnded.value == 1)
  }

  @Test("offline relaunch preserves cross-user isolation when cached mirror belongs to another account")
  func offlineRelaunchCrossUserIsolation() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    try await store.save(
      DocumentRecord(
        localId: "doc-A", title: "A's doc", markdown: "A's secret", wordCount: 2,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-B" }
      auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    }

    await auth.restoreSessionForTesting(userId: "user-B")

    #expect(await auth.status == .convexLoginRequired(userId: "user-B"))
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == "user-B")
    #expect(await coordinator.events.contains("sessions.resume") == false)
    #expect(await coordinator.events.contains("sync.start") == false)
  }

  @Test("refused sign-out in offline cached mode resumes editing without starting sync")
  func refusedSignOutOfflineDoesNotStartSync() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "Draft", markdown: "base", draftMarkdown: "edited offline",
        wordCount: 2, localHeadNodeId: "root", syncState: .pending, updatedAt: 1, createdAt: 1))
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    }

    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(await auth.status == .offlineCached(userId: "user-restored"))

    await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) {
      try await auth.signOut()
    }
    #expect(await auth.status == .offlineCached(userId: "user-restored"))
    #expect(await coordinator.events.contains("sync.start") == false)
  }

  @MainActor
  @Test("offline relaunch retains unsynced edits on hard auth rejection and recovers them on re-sign-in")
  func offlineRelaunchHardRejectionRetainsUnsyncedEditsForOwner() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-cached", title: "Cached", markdown: "original", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let attempts = Counter()
    let accountEnded = Counter()
    let keychainClears = Counter()
    let session = ActiveSession("session-restored")
    auth.onAccountEnd = { Task { await accountEnded.bump() } }
    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLoginResult = {
      await attempts.bump() == 1 ? .transientFailure : .hardAuthFailure
    }
    auth.convexAuthProvider.clerkSignOut = { throw URLError(.notConnectedToInternet) }
    auth.convexAuthProvider.clearClerkKeychain = {
      await keychainClears.bump()
      session.id = nil
    }

    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(auth.status == .offlineCached(userId: "user-restored"))

    _ = try await store.saveDraft(
      documentLocalId: "doc-cached", markdown: "edited offline", selection: nil, wordCount: 2,
      job: OutboxJob(
        documentLocalId: "doc-cached", kind: .commitEdit, clientMutationId: "m-offline",
        payload: "{}", createdAt: 2))

    #expect(await auth.recoverConvexLoginIfNeeded() == false)
    #expect(auth.status == .signedOut)
    #expect(auth.retainedUnsyncedWork == 2)
    #expect(try await store.mirrorOwner() == "user-restored")
    #expect(try await store.document(localId: "doc-cached")?.draftMarkdown == "edited offline")
    #expect(try await store.pendingJobCount() == 1)
    #expect(await coordinator.events.contains("sessions.invalidate"))
    #expect(await keychainClears.value == 1)
    for _ in 0..<50 where await accountEnded.value == 0 { await Task.yield() }
    #expect(await accountEnded.value == 1)

    session.id = "session-new"
    auth.convexAuthProvider.cachedLoginResult = { .succeeded }
    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(auth.status == .signedIn(userId: "user-restored"))
    #expect(try await store.document(localId: "doc-cached")?.draftMarkdown == "edited offline")
    #expect(try await store.pendingJobCount() == 1)
  }

  @MainActor
  @Test("offline sign-out drops Convex bridge, clears local Clerk keychain, and stays signed out across relaunch")
  func offlineSignOutDropsConvexBridgeAndClearsLocalClerkKeychain() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    try await store.save(
      DocumentRecord(
        localId: "doc-cached", title: "Cached", markdown: "synced", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let session = ActiveSession("session-restored")
    let order = OrderRecorder()
    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    auth.convexAuthProvider.convexLogout = { await order.append("convex.logout") }
    auth.convexAuthProvider.clerkSignOut = {
      await order.append("clerk.signOut")
      throw URLError(.notConnectedToInternet)
    }
    auth.convexAuthProvider.clearClerkKeychain = {
      await order.append("clerk.clearKeychain")
      session.id = nil
    }

    await auth.restoreSessionForTesting(userId: "user-restored")
    #expect(auth.status == .offlineCached(userId: "user-restored"))

    try await auth.signOut()
    #expect(auth.status == .signedOut)
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == nil)
    #expect(session.id == nil)
    let recorded = await order.events
    let dropIndex = try #require(recorded.lastIndex(of: "convex.logout"))
    let signOutIndex = try #require(recorded.firstIndex(of: "clerk.signOut"))
    let clearIndex = try #require(recorded.firstIndex(of: "clerk.clearKeychain"))
    #expect(dropIndex < signOutIndex)
    #expect(signOutIndex < clearIndex)

    await auth.restoreSessionForTesting(userId: nil)
    #expect(auth.status == .signedOut)
  }

  @MainActor
  @Test("in-process offline sign-out resets Clerk runtime state and allows a clean subsequent sign-in")
  func inProcessOfflineSignOutResetsClerkRuntimeAndAllowsReSignIn() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    try await store.save(
      DocumentRecord(
        localId: "doc-A", title: "A", markdown: "synced", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 1, createdAt: 1))
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let session = ActiveSession("session-A")
    let resets = Counter()
    let keychainFallbacks = Counter()
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLoginResult = { .transientFailure }
    auth.convexAuthProvider.clerkSignOut = { throw URLError(.notConnectedToInternet) }
    auth.convexAuthProvider.resetClerkRuntime = {
      await resets.bump()
      session.id = nil
      continuation.yield(.sessionChanged(userId: nil, sessionID: nil))
    }
    auth.convexAuthProvider.clearClerkKeychain = {
      await keychainFallbacks.bump()
    }

    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)
    #expect(auth.status == .offlineCached(userId: "user-A"))

    try await auth.signOut()
    #expect(auth.status == .signedOut)
    #expect(auth.convexAuthProvider.activeSessionID() == nil)
    #expect(await resets.value == 1)
    #expect(await keychainFallbacks.value == 0)
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == nil)

    auth.convexAuthProvider.cachedLoginResult = { .succeeded }
    session.id = "session-B"
    continuation.yield(.sessionChanged(userId: "user-B", sessionID: "session-B"))
    continuation.finish()
    await auth.waitForEventListenerForTesting()

    #expect(auth.status == .signedIn(userId: "user-B"))
    #expect(try await store.mirrorOwner() == "user-B")
    #expect(await coordinator.events.contains("sync.start"))
  }

  @MainActor
  @Test("endClerkSession falls back to clearing Clerk keychain when runtime reconfiguration throws")
  func endClerkSessionFallsBackToKeychainClearWhenRuntimeResetThrows() async throws {
    let provider = ConvexTemplateAuthProvider()
    let order = OrderRecorder()
    provider.clerkSignOut = {
      await order.append("signOut")
      throw URLError(.notConnectedToInternet)
    }
    provider.resetClerkRuntime = {
      await order.append("reconfigure")
      throw URLError(.cannotWriteToFile)
    }
    provider.clearClerkKeychain = {
      await order.append("clearKeychain")
    }

    let remoteSignedOut = try await provider.endClerkSession(clearingLocalCacheOnFailure: true)
    #expect(remoteSignedOut == false)
    #expect(await order.events == ["signOut", "reconfigure", "clearKeychain"])
  }

  @Test("login failure classifier separates transient network and 5xx errors from hard auth rejections")
  func loginFailureClassification() throws {
    func clerkError(_ code: String, message: String) throws -> ClerkAPIError {
      let json = Data(#"{"code":"\#(code)","message":"\#(message)"}"#.utf8)
      return try JSONDecoder().decode(ClerkAPIError.self, from: json)
    }

    struct WrappedClerkError: ClerkError {
      let message: String? = "wrapped"
      let context: [String: String]? = nil
      let underlyingError: (any Error)?
    }

    let transientErrors: [any Error] = [
      URLError(.notConnectedToInternet),
      URLError(.dnsLookupFailed),
      URLError(.timedOut),
      URLError(.networkConnectionLost),
      URLError(.cannotFindHost),
      URLError(.cannotConnectToHost),
      URLError(.dataNotAllowed),
      URLError(.internationalRoamingOff),
      URLError(.callIsActive),
      URLError(.cannotLoadFromNetwork),
      URLError(.resourceUnavailable),
      URLError(.badServerResponse),
      CancellationError(),
      DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "captive portal html")),
      RectoAuthError.clerkNotLoaded,
      RectoAuthError.httpStatus(408),
      RectoAuthError.httpStatus(429),
      RectoAuthError.httpStatus(500),
      RectoAuthError.httpStatus(503),
      ClientError.InternalError(msg: "bridge busy"),
      ClientError.ServerError(msg: "temporary server error"),
      WrappedClerkError(underlyingError: URLError(.notConnectedToInternet)),
      NSError(domain: "HTTP", code: 503, userInfo: ["HTTPStatusCode": 503]),
      NSError(domain: "HTTP", code: 500, userInfo: ["statusCode": 500]),
      NSError(domain: "HTTP", code: 429, userInfo: ["statusCode": 429]),
      try clerkError("internal_clerk_error", message: "Internal error"),
      try clerkError("service_unavailable", message: "Unavailable"),
      try clerkError("too_many_requests", message: "Rate limited"),
    ]
    for error in transientErrors {
      #expect(ConvexTemplateAuthProvider.classifyLoginFailure(error) == .transientFailure)
    }

    let hardAuthErrors: [any Error] = [
      RectoAuthError.noActiveSession,
      RectoAuthError.noToken,
      RectoAuthError.wrongAudience("other"),
      RectoAuthError.httpStatus(401),
      RectoAuthError.httpStatus(403),
      URLError(.unknown),
      URLError(.userAuthenticationRequired),
      URLError(.clientCertificateRejected),
      URLError(.badURL),
      URLError(.appTransportSecurityRequiresSecureConnection),
      URLError(.noPermissionsToReadFile),
      WrappedClerkError(underlyingError: RectoAuthError.noActiveSession),
      NSError(domain: "HTTP", code: 401, userInfo: ["HTTPStatusCode": 401]),
      NSError(domain: "HTTP", code: 403, userInfo: ["statusCode": 403]),
      try clerkError("authentication_invalid", message: "Invalid auth"),
      try clerkError("authorization_invalid", message: "Forbidden"),
      try clerkError("session_revoked", message: "Session revoked"),
      try clerkError("session_expired", message: "Session expired"),
      try clerkError("resource_not_found", message: "Not found"),
      try clerkError("signed_out", message: "Signed out"),
    ]
    for error in hardAuthErrors {
      #expect(ConvexTemplateAuthProvider.classifyLoginFailure(error) == .hardAuthFailure)
    }
  }

  @Test("non-JSON HTTP response middleware preserves status codes without intercepting Clerk API JSON errors")
  func nonJSONHTTPErrorMiddlewarePreservesStatusCode() async throws {
    let middleware = NonJSONHTTPErrorMiddleware()
    let url = try #require(URL(string: "https://clerk.example.test/v1/client/sessions/s1/tokens/convex"))
    let request = URLRequest(url: url)

    func response(_ statusCode: Int) throws -> HTTPURLResponse {
      try #require(HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: nil, headerFields: nil))
    }

    await #expect(throws: RectoAuthError.httpStatus(401)) {
      try await middleware.validate(try response(401), data: Data("<html>Unauthorized</html>".utf8), for: request)
    }
    await #expect(throws: RectoAuthError.httpStatus(403)) {
      try await middleware.validate(try response(403), data: Data("Forbidden".utf8), for: request)
    }
    await #expect(throws: RectoAuthError.httpStatus(503)) {
      try await middleware.validate(try response(503), data: Data("<html>503</html>".utf8), for: request)
    }
    await #expect(throws: RectoAuthError.httpStatus(429)) {
      try await middleware.validate(try response(429), data: Data("Too Many Requests".utf8), for: request)
    }

    let validClerkJSON = Data(#"{"errors":[{"code":"authentication_invalid","message":"Invalid"}]}"#.utf8)
    try await middleware.validate(try response(401), data: validClerkJSON, for: request)
    try await middleware.validate(try response(200), data: Data("<html>ok</html>".utf8), for: request)
  }

  @Test("an auth event emitted during session restoration is not lost")
  func eventDuringRestoreIsBuffered() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-restored")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    let gate = RestoreGate()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-restored" }
      auth.convexAuthProvider.cachedLogin = {
        await gate.suspend()
        return true
      }
    }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    let start = Task {
      await auth.startForTesting(
        restoredUserId: "user-restored", restoredSessionID: "session-restored", events: events)
    }
    await gate.waitUntilEntered()
    continuation.yield(.sessionChanged(userId: nil, sessionID: nil))
    continuation.finish()
    await gate.release()
    await start.value
    await auth.waitForEventListenerForTesting()

    #expect(await auth.status == .signedOut)
    #expect(await coordinator.events.contains("sync.stop"))
  }

  @MainActor
  @Test("a restored user snapshot without its session cannot publish")
  func restoredSnapshotMustMatchCurrentSession() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    auth.convexAuthProvider.activeSessionID = { "session-B" }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, _) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    await auth.startForTesting(restoredUserId: "user-A", events: events)

    #expect(auth.status != .signedIn(userId: "user-A"))
    #expect(await coordinator.events.contains("sync.start") == false)
  }

  @MainActor
  @Test("re-authentication during a drain never logs in as the session Clerk moved on to")
  func reauthenticationKeepsItsSession() async throws {
    let provider = ConvexTemplateAuthProvider()
    let session = ActiveSession("session-A")
    provider.activeSessionID = { session.id }
    provider.cachedLogin = { true }
    #expect(await provider.syncActiveSession())
    await #expect(throws: RectoAuthError.clerkNotLoaded, "the same session may log in again") {
      _ = try await provider.loginFromCache { _ in }
    }

    session.id = "session-B"
    await #expect(throws: RectoAuthError.noActiveSession) {
      _ = try await provider.loginFromCache { _ in }
    }
    provider.cachedLogin = {
      do { _ = try await provider.loginFromCache { _ in } } catch {
        return error as? RectoAuthError == .clerkNotLoaded
      }
      return true
    }
    #expect(await provider.syncActiveSession(), "the owner of the switch still logs in")
  }

  @MainActor
  @Test("a session event superseded during login never publishes the stale user")
  func eventSupersededDuringLogin() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let session = ActiveSession("session-A")
    let loginGate = RestoreGate()
    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLogin = {
      if session.id == "session-B" { await loginGate.suspend() }
      return true
    }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()
    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)

    session.id = "session-B"
    continuation.yield(.sessionChanged(userId: "user-B", sessionID: "session-B"))
    await loginGate.waitUntilEntered()
    session.id = "session-C"
    continuation.yield(.sessionChanged(userId: "user-C", sessionID: "session-C"))
    await loginGate.release()
    continuation.finish()
    await auth.waitForEventListenerForTesting()

    #expect(auth.status == .signedIn(userId: "user-C"))
    #expect(await coordinator.events.filter { $0 == "sync.start" }.count == 2)
  }
}

@Suite("auth publication interleaving", .timeLimit(.minutes(1)))
@MainActor
struct AuthPublicationInterleavingTests {
  enum SuspensionPoint: Sendable {
    case resume
    case start
  }

  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private let suspensionPoint: SuspensionPoint
    private let pinsSuccessorFreeze: Bool
    private var freezeCount = 0
    private var activeFreeze = EditSessionFreezeToken()
    private var resumeCount = 0
    private var startCount = 0
    private var gate: CheckedContinuation<Void, Never>?
    private var observers: [CheckedContinuation<Void, Never>] = []
    private var containmentObservers: [CheckedContinuation<Void, Never>] = []
    private var stopCount = 0
    private var successorFreezeGate: CheckedContinuation<Void, Never>?
    private var successorFreezeObservers: [CheckedContinuation<Void, Never>] = []
    private(set) var isEditable = false
    private(set) var isRunning = false
    var isContained: Bool { !isEditable && !isRunning }

    init(suspensionPoint: SuspensionPoint, pinsSuccessorFreeze: Bool = false) {
      self.suspensionPoint = suspensionPoint
      self.pinsSuccessorFreeze = pinsSuccessorFreeze
    }

    func stop() {
      isRunning = false
      stopCount += 1
      if stopCount >= 2 {
        let waiting = containmentObservers
        containmentObservers.removeAll()
        waiting.forEach { $0.resume() }
      }
    }

    func start() async {
      startCount += 1
      if suspensionPoint == .start, startCount == 2 { await suspend() }
      isRunning = true
    }

    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      freezeCount += 1
      activeFreeze = EditSessionFreezeToken()
      // Restore, B, eager containment and inline containment precede C.
      if pinsSuccessorFreeze, freezeCount == 5 {
        let waiting = successorFreezeObservers
        successorFreezeObservers.removeAll()
        waiting.forEach { $0.resume() }
        await withCheckedContinuation { successorFreezeGate = $0 }
      }
      isEditable = false
      return activeFreeze
    }
    func invalidateAll() {}

    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      guard freeze == activeFreeze else { return false }
      resumeCount += 1
      if suspensionPoint == .resume, resumeCount == 2 { await suspend() }
      guard freeze == activeFreeze else { return false }
      isEditable = true
      return true
    }

    private func suspend() async {
      let waiting = observers
      observers.removeAll()
      waiting.forEach { $0.resume() }
      await withCheckedContinuation { gate = $0 }
    }

    func waitUntilSuspended() async {
      let hasReachedPoint = switch suspensionPoint {
      case .resume: resumeCount >= 2
      case .start: startCount >= 2
      }
      guard !hasReachedPoint else { return }
      await withCheckedContinuation { observers.append($0) }
    }

    func release() {
      gate?.resume()
      gate = nil
    }

    func waitUntilFirstContainmentFinishes() async {
      // The B transition already froze once; containment finishes after its
      // second stop, not when that earlier freeze starts.
      guard stopCount < 2 else { return }
      await withCheckedContinuation { containmentObservers.append($0) }
    }

    func waitUntilSuccessorFreeze() async {
      guard freezeCount < 5 else { return }
      await withCheckedContinuation { successorFreezeObservers.append($0) }
    }

    func releaseSuccessorFreeze() {
      successorFreezeGate?.resume()
      successorFreezeGate = nil
    }
  }

  @Test(
    "a superseded identity is hidden and contained across publication awaits",
    arguments: [SuspensionPoint.resume, .start])
  func supersededPublicationIsContained(suspensionPoint: SuspensionPoint) async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator(suspensionPoint: suspensionPoint)
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let activeSession = ActiveSession("session-A")
    auth.convexAuthProvider.activeSessionID = { activeSession.id }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)
    #expect(auth.status == .signedIn(userId: "user-A"))

    activeSession.id = "session-B"
    continuation.yield(.sessionChanged(userId: "user-B", sessionID: "session-B"))
    await coordinator.waitUntilSuspended()

    activeSession.id = "session-C"
    continuation.yield(.sessionChanged(userId: "user-C", sessionID: "session-C"))
    for _ in 0..<100 where auth.status == .signedIn(userId: "user-B") {
      await Task.yield()
    }
    for _ in 0..<100 where await !coordinator.isContained {
      await Task.yield()
    }

    #expect(auth.status != .signedIn(userId: "user-B"))
    #expect(await coordinator.isEditable == false)
    #expect(await coordinator.isRunning == false)

    await coordinator.release()
    continuation.finish()
    await auth.waitForEventListenerForTesting()

    #expect(auth.status == .signedIn(userId: "user-C"))
    #expect(await coordinator.isEditable)
    #expect(await coordinator.isRunning)
  }

  @Test(
    "an obsolete publisher cannot re-enable capability after eager containment",
    arguments: [SuspensionPoint.resume, .start])
  func obsoletePublisherCannotUndoContainment(suspensionPoint: SuspensionPoint) async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator(suspensionPoint: suspensionPoint, pinsSuccessorFreeze: true)
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let activeSession = ActiveSession("session-A")
    auth.convexAuthProvider.activeSessionID = { activeSession.id }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)

    activeSession.id = "session-B"
    continuation.yield(.sessionChanged(userId: "user-B", sessionID: "session-B"))
    await coordinator.waitUntilSuspended()

    activeSession.id = "session-C"
    continuation.yield(.sessionChanged(userId: "user-C", sessionID: "session-C"))
    await coordinator.waitUntilFirstContainmentFinishes()
    await coordinator.release()
    await coordinator.waitUntilSuccessorFreeze()

    switch suspensionPoint {
    case .resume:
      #expect(await coordinator.isEditable == false)
    case .start:
      #expect(await coordinator.isRunning == false)
    }

    await coordinator.releaseSuccessorFreeze()
    continuation.finish()
    await auth.waitForEventListenerForTesting()
  }
}

@Suite("account-deletion ordering", .timeLimit(.minutes(1)))
@MainActor
struct AccountDeletionOrderingTests {
  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    func stop() {}
    func start() {}
    func freezeAndFlushAll() -> EditSessionFreezeToken { EditSessionFreezeToken() }
    func resumeAll(after freeze: EditSessionFreezeToken) -> Bool { true }
    func invalidateAll() {}
  }

  @Test("deletion purges its account before a buffered successor claims the mirror")
  func deletionBeforeSuccessorStillPurgesDeletedAccount() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    try await store.save(DocumentRecord(
      localId: "doc-A", title: "A only", markdown: "private", wordCount: 1,
      localHeadNodeId: "root-A", syncState: .pending, updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(OutboxJob(
      documentLocalId: "doc-A", kind: .commitEdit, clientMutationId: "mutation-A",
      payload: "{}", createdAt: 0))
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let activeSession = ActiveSession("session-A")
    auth.convexAuthProvider.activeSessionID = { activeSession.id }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()

    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)

    activeSession.id = "session-C"
    continuation.yield(.accountDeleted)
    continuation.yield(.sessionChanged(userId: "user-C", sessionID: "session-C"))
    continuation.finish()
    await auth.waitForEventListenerForTesting()

    #expect(auth.status == .signedIn(userId: "user-C"))
    #expect(try await store.mirrorOwner() == "user-C")
    #expect(try await store.pendingJobCount() == 0)
  }
}

@Suite("sign-out safety", .timeLimit(.minutes(1)))
struct SignOutTests {
  /// Records the stop/start calls an identity change makes.
  private actor RecordingSync: SyncControlling {
    private(set) var events: [String] = []
    func stop() async { events.append("stop") }
    func start() async { events.append("start") }
  }

  @Test("sign-out refuses while unsent work exists, and says how much")
  func refusesToDiscardSilently() async throws {
    let store = try RectoStore.inMemory()
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "native-spike", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    #expect(try await auth.unsyncedWork().count == 1)

    // Offline commits are the user's only copy; deleting them on a train is not
    // a security win, it is data loss.
    await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) {
      try await auth.signOut()
    }
    #expect(try await store.pendingJobCount() == 1)
    #expect(try await store.documents().count == 1)
  }

  @Test("a draft row counts as unsent work")
  func draftCountsAsUnsent() async throws {
    let store = try RectoStore.inMemory()
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "native-spike", markdown: "committed",
        draftMarkdown: "typed but not committed", wordCount: 1, localHeadNodeId: "root",
        updatedAt: 0, createdAt: 0))
    let auth = await RectoAuth(store: store)
    #expect(try await auth.unsyncedWork().count == 1)
    await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) { try await auth.signOut() }
  }

  @Test("an explicit discard purges everything, after sync has stopped")
  func explicitDiscardPurges() async throws {
    let store = try RectoStore.inMemory()
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "native-spike", markdown: "x", wordCount: 1,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    let sync = RecordingSync()
    await auth.attach(sync: sync)
    try await auth.signOut(discardingUnsynced: true)

    #expect(try await store.documents().isEmpty)
    #expect(try await store.pendingJobCount() == 0)
    #expect(await auth.status == .signedOut)
    // Stopped BEFORE the purge, or a subscription tick re-inserts rows behind
    // the delete.
    #expect(await sync.events == ["stop"])
  }

  @Test(
    "every end of an account's session is announced, and keeping it is not",
    arguments: ["sign-out", "revoked", "deleted", "other account", "signed-out start", "same account"])
  @MainActor
  func accountEndIsAnnounced(change: String) async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    let auth = RectoAuth(store: store)
    var announced = 0
    auth.onAccountEnd = { announced += 1 }
    switch change {
    case "sign-out": try await auth.signOut()
    case "revoked": await auth.handleSessionRevokedForTesting(previousUserId: "user_A")
    case "deleted": await auth.handleAccountDeletedForTesting()
    case "other account": #expect(try await auth.claimMirrorForTesting(userId: "user_B"))
    case "signed-out start":
      await auth.restoreSessionForTesting(userId: nil)
      #expect(auth.status == .signedOut)
    default: #expect(try await auth.claimMirrorForTesting(userId: "user_A"))
    }
    #expect(announced == (change == "same account" ? 0 : 1))
  }

  @Test(
    "an account that ends with unsynced work is announced and keeps the work; a refused sign-out is not",
    arguments: ["revoked", "blocked switch", "cancelled switch", "unowned mirror", "refused sign-out"])
  @MainActor
  func accountEndKeepsUnsyncedWork(change: String) async throws {
    let store = try RectoStore.inMemory()
    if change != "unowned mirror" { try await store.setMirrorOwner("user_A") }
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "t", markdown: "committed", draftMarkdown: "typed", wordCount: 1,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    let auth = RectoAuth(store: store)
    var announced = 0
    auth.onAccountEnd = { announced += 1 }
    switch change {
    case "revoked": await auth.handleSessionRevokedForTesting(previousUserId: "user_A")
    case "refused sign-out":
      await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) { try await auth.signOut() }
    default:
      #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)
      if change == "cancelled switch" {
        announced = 0
        try await auth.cancelBlockedSignIn()
      }
    }
    #expect(announced == (change == "refused sign-out" ? 0 : 1))
    #expect(try await store.unsyncedWorkCount() == 1)
    #expect(try await store.document(localId: "doc-1")?.draftMarkdown == "typed")
  }

  @Test("an account is announced as ended when its unsynced work cannot be counted", arguments: [true, false])
  @MainActor
  func accountEndSurvivesAFailedCount(revoked: Bool) async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    let auth = RectoAuth(store: store)
    var announced = 0
    auth.onAccountEnd = { announced += 1 }
    try await store.closeForTesting()
    if revoked {
      await auth.handleSessionRevokedForTesting(previousUserId: "user_A")
    } else {
      #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)
    }
    #expect(announced == 1)
    #expect(auth.status == .signedOut)
  }

  @Test("a clean store signs out without ceremony")
  func cleanSignOut() async throws {
    let store = try RectoStore.inMemory()
    let auth = await RectoAuth(store: store)
    try await auth.signOut()
    #expect(await auth.status == .signedOut)
  }
}

@Suite("refused sign-out lifecycle", .timeLimit(.minutes(1)))
@MainActor
struct RefusedSignOutLifecycleTests {
  enum SuspensionPoint: Sendable {
    case freeze
    case resume
    case start
  }

  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private let suspensionPoint: SuspensionPoint?
    private var freezeCount = 0
    private var activeFreeze = EditSessionFreezeToken()
    private var resumeCount = 0
    private var startCount = 0
    private var isSuspended = false
    private var releaseGate: CheckedContinuation<Void, Never>?
    private var startObservers: [UUID: AsyncStream<Int>.Continuation] = [:]
    var startObserverCount: Int { startObservers.count }
    private(set) var isEditable = false
    private(set) var isRunning = false

    init(suspensionPoint: SuspensionPoint? = nil) {
      self.suspensionPoint = suspensionPoint
    }

    func stop() { isRunning = false }

    func start() async {
      startCount += 1
      startObservers.values.forEach { $0.yield(startCount) }
      if suspensionPoint == .start, startCount == 2 { await suspend() }
      isRunning = true
    }

    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      freezeCount += 1
      activeFreeze = EditSessionFreezeToken()
      if suspensionPoint == .freeze, freezeCount == 2 { await suspend() }
      isEditable = false
      return activeFreeze
    }

    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      guard freeze == activeFreeze else { return false }
      resumeCount += 1
      if suspensionPoint == .resume, resumeCount == 2 { await suspend() }
      guard freeze == activeFreeze else { return false }
      isEditable = true
      return true
    }

    func invalidateAll() { isEditable = false }

    private var suspensionObservers: [CheckedContinuation<Void, Never>] = []

    private func suspend() async {
      isSuspended = true
      suspensionObservers.forEach { $0.resume() }
      suspensionObservers.removeAll()
      await withCheckedContinuation { releaseGate = $0 }
    }

    // Waits for the signal rather than a number of yields: under parallel load
    // a yield budget ran out first, the test released a gate nobody held yet,
    // and the coordinator then suspended forever. The suite's time limit
    // catches a suspension point that is never reached.
    func waitUntilSuspended() async {
      if isSuspended { return }
      await withCheckedContinuation { suspensionObservers.append($0) }
    }

    enum StartWaitError: Error, Equatable {
      case timedOut(expected: Int)
    }

    func waitUntilStartCount(_ expected: Int, timeout: Duration = .seconds(5)) async throws {
      try Task.checkCancellation()
      guard startCount < expected else { return }
      let id = UUID()
      let (events, continuation) = AsyncStream<Int>.makeStream()
      startObservers[id] = continuation
      defer {
        startObservers.removeValue(forKey: id)
        continuation.finish()
      }
      try await withThrowingTaskGroup(of: Void.self) { group in
        defer { group.cancelAll() }
        group.addTask {
          for await count in events {
            if count >= expected { return }
          }
          try Task.checkCancellation()
        }
        group.addTask {
          try await Task.sleep(for: timeout)
          throw StartWaitError.timedOut(expected: expected)
        }
        try await group.next()
      }
      try Task.checkCancellation()
    }

    func release() {
      releaseGate?.resume()
      releaseGate = nil
    }
  }

  @Test("a missing sync start times out and removes its observer")
  func missingStartTimesOut() async {
    let coordinator = Coordinator()
    await #expect(throws: Coordinator.StartWaitError.timedOut(expected: 1)) {
      try await coordinator.waitUntilStartCount(1, timeout: .milliseconds(10))
    }
    #expect(await coordinator.startObserverCount == 0)
  }

  @Test("a cancelled sync-start wait removes its observer")
  func cancelledStartWait() async throws {
    let coordinator = Coordinator()
    let wait = Task { try await coordinator.waitUntilStartCount(1) }
    defer { wait.cancel() }
    let deadline = ContinuousClock.now.advanced(by: .seconds(1))
    while await coordinator.startObserverCount == 0, ContinuousClock.now < deadline {
      await Task.yield()
    }
    try #require(await coordinator.startObserverCount == 1)
    wait.cancel()
    await #expect(throws: CancellationError.self) { try await wait.value }
    #expect(await coordinator.startObserverCount == 0)
  }

  private func makeDirtySignedInAuth(
    suspensionPoint: SuspensionPoint? = nil
  ) async throws -> (
    auth: RectoAuth,
    store: RectoStore,
    coordinator: Coordinator,
    session: ActiveSession,
    continuation: AsyncStream<RectoAuth.LifecycleEvent>.Continuation
  ) {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    try await store.save(DocumentRecord(
      localId: "doc-A", title: "A", markdown: "unsent", wordCount: 1,
      localHeadNodeId: "root-A", syncState: .pending, updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(OutboxJob(
      documentLocalId: "doc-A", kind: .commitEdit, clientMutationId: "mutation-A",
      payload: "{}", createdAt: 0))

    let auth = RectoAuth(store: store)
    let coordinator = Coordinator(suspensionPoint: suspensionPoint)
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let session = ActiveSession("session-A")
    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()
    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)
    #expect(auth.status == .signedIn(userId: "user-A"))
    return (auth, store, coordinator, session, continuation)
  }

  private func expectRefusal(_ task: Task<Void, any Error>) async {
    do {
      try await task.value
      Issue.record("sign-out unexpectedly discarded unsynced work")
    } catch {
      #expect(error as? RectoAuthError == .unsyncedWork(count: 1))
    }
  }

  @Test("a real revocation after a refused sign-out is still observed")
  func revocationAfterRefusal() async throws {
    let context = try await makeDirtySignedInAuth()

    await expectRefusal(Task { try await context.auth.signOut() })
    context.session.id = nil
    context.continuation.yield(.sessionChanged(userId: nil, sessionID: nil))
    context.continuation.finish()
    await context.auth.waitForEventListenerForTesting()

    #expect(context.auth.status == .signedOut)
    #expect(try await context.store.mirrorOwner() == "user-A")
    #expect(try await context.store.pendingJobCount() == 1)
    #expect(await context.coordinator.isEditable == false)
    #expect(await context.coordinator.isRunning == false)
  }

  @Test(
    "revocation during a refused sign-out cannot be overwritten by its recovery",
    arguments: [SuspensionPoint.freeze, .resume])
  func revocationDuringRefusal(_ suspensionPoint: SuspensionPoint) async throws {
    let context = try await makeDirtySignedInAuth(suspensionPoint: suspensionPoint)
    let signOut = Task { try await context.auth.signOut() }
    await context.coordinator.waitUntilSuspended()

    context.session.id = nil
    context.continuation.yield(.sessionChanged(userId: nil, sessionID: nil))
    for _ in 0..<10_000 where context.auth.status != .loading { await Task.yield() }
    await context.coordinator.release()
    await expectRefusal(signOut)
    context.continuation.finish()
    await context.auth.waitForEventListenerForTesting()

    #expect(context.auth.status == .signedOut)
    #expect(await context.coordinator.isEditable == false)
    #expect(await context.coordinator.isRunning == false)
  }

  @Test(
    "account switch during a refused sign-out cannot be overwritten by its recovery",
    arguments: [SuspensionPoint.freeze, .resume])
  func switchDuringRefusal(_ suspensionPoint: SuspensionPoint) async throws {
    let context = try await makeDirtySignedInAuth(suspensionPoint: suspensionPoint)
    let signOut = Task { try await context.auth.signOut() }
    await context.coordinator.waitUntilSuspended()

    context.session.id = "session-B"
    context.continuation.yield(
      .sessionChanged(userId: "user-B", sessionID: "session-B"))
    for _ in 0..<10_000 where context.auth.status != .loading { await Task.yield() }
    await context.coordinator.release()
    await expectRefusal(signOut)
    context.continuation.finish()
    await context.auth.waitForEventListenerForTesting()

    #expect(context.auth.status == .blockedByRetainedWork(owner: "user-A", count: 1))
    #expect(try await context.store.mirrorOwner() == "user-A")
    #expect(await context.coordinator.isEditable == false)
    #expect(await context.coordinator.isRunning == false)
  }

  @Test(
    "a same-user session replacement survives stale refused-sign-out recovery",
    arguments: [SuspensionPoint.resume, .start])
  func sameUserSessionReplacementDuringRefusal(_ suspensionPoint: SuspensionPoint) async throws {
    let context = try await makeDirtySignedInAuth(suspensionPoint: suspensionPoint)
    context.auth.convexAuthProvider.cachedLogin = {
      // A valid async login can outlast any fixed number of scheduler yields.
      try? await Task.sleep(for: .milliseconds(400))
      return true
    }
    let signOut = Task { try await context.auth.signOut() }
    await context.coordinator.waitUntilSuspended()

    context.session.id = "session-B"
    context.continuation.yield(
      .sessionChanged(userId: "user-A", sessionID: "session-B"))
    do {
      try await context.coordinator.waitUntilStartCount(suspensionPoint == .resume ? 2 : 3)
    } catch {
      await context.coordinator.release()
      context.continuation.finish()
      signOut.cancel()
      throw error
    }

    await context.coordinator.release()
    await expectRefusal(signOut)
    context.continuation.finish()
    await context.auth.waitForEventListenerForTesting()

    #expect(context.auth.status == .signedIn(userId: "user-A"))
    #expect(try await context.store.mirrorOwner() == "user-A")
    #expect(try await context.store.pendingJobCount() == 1)
    #expect(await context.coordinator.isEditable)
    #expect(await context.coordinator.isRunning)
  }
}

@Suite("refused sign-out publication containment", .timeLimit(.minutes(1)))
@MainActor
struct RefusedSignOutPublicationContainmentTests {
  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private var freezeCount = 0
    private var activeFreeze = EditSessionFreezeToken()
    private var resumeCount = 0
    private var staleResumeGate: CheckedContinuation<Void, Never>?
    private var staleResumeObservers: [CheckedContinuation<Void, Never>] = []
    private var successorResumeGate: CheckedContinuation<Void, Never>?
    private var successorResumeObservers: [CheckedContinuation<Void, Never>] = []
    private(set) var isEditable = false
    private(set) var isRunning = false

    func stop() { isRunning = false }

    func start() { isRunning = true }

    func freezeAndFlushAll() -> EditSessionFreezeToken {
      freezeCount += 1
      activeFreeze = EditSessionFreezeToken()
      isEditable = false
      return activeFreeze
    }

    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      guard freeze == activeFreeze else { return false }
      resumeCount += 1
      if resumeCount == 2 {
        let observers = staleResumeObservers
        staleResumeObservers.removeAll()
        for observer in observers { observer.resume() }
        await withCheckedContinuation { staleResumeGate = $0 }
        guard freeze == activeFreeze else { return false }
        isEditable = true
        return true
      }
      if resumeCount == 3 {
        isEditable = true
        let observers = successorResumeObservers
        successorResumeObservers.removeAll()
        for observer in observers { observer.resume() }
        await withCheckedContinuation { successorResumeGate = $0 }
        guard freeze == activeFreeze else { return false }
        return true
      }
      isEditable = true
      return true
    }

    func invalidateAll() { isEditable = false }

    func waitForStaleResume() async {
      if resumeCount >= 2 { return }
      await withCheckedContinuation { staleResumeObservers.append($0) }
    }

    func waitForSuccessorResumeSideEffect() async {
      if resumeCount >= 3 { return }
      await withCheckedContinuation { successorResumeObservers.append($0) }
    }

    func releaseStaleResume() {
      staleResumeGate?.resume()
      staleResumeGate = nil
    }

    func releaseSuccessorResume() {
      successorResumeGate?.resume()
      successorResumeGate = nil
    }
  }

  @Test("a loading same-user successor resumes after stale containment")
  func loadingSameUserSuccessor() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user-A")
    try await store.save(DocumentRecord(
      localId: "doc-A", title: "A", markdown: "unsent", wordCount: 1,
      localHeadNodeId: "root-A", syncState: .pending, updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(OutboxJob(
      documentLocalId: "doc-A", kind: .commitEdit, clientMutationId: "mutation-A",
      payload: "{}", createdAt: 0))

    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let activeSession = ActiveSession("session-A")
    auth.convexAuthProvider.activeSessionID = { activeSession.id }
    auth.convexAuthProvider.cachedLogin = { true }
    let (events, continuation) = AsyncStream<RectoAuth.LifecycleEvent>.makeStream()
    await auth.startForTesting(
      restoredUserId: "user-A", restoredSessionID: "session-A", events: events)

    let signOut = Task { try await auth.signOut() }
    await coordinator.waitForStaleResume()

    activeSession.id = "session-B"
    continuation.yield(.sessionChanged(userId: "user-A", sessionID: "session-B"))
    await coordinator.waitForSuccessorResumeSideEffect()
    #expect(auth.status == .loading)
    #expect(await coordinator.isEditable)

    await coordinator.releaseStaleResume()
    await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) {
      try await signOut.value
    }
    #expect(await coordinator.isEditable == false)

    await coordinator.releaseSuccessorResume()
    continuation.finish()
    await auth.waitForEventListenerForTesting()

    #expect(auth.status == .signedIn(userId: "user-A"))
    #expect(await coordinator.isEditable)
    #expect(await coordinator.isRunning)
  }
}

@Suite("round-3 auth", .timeLimit(.minutes(1)))
struct Round3AuthTests {
  /// Records the ordering of everything auth drives, and can write into the
  /// store from inside `freezeAndFlushAll` to reproduce the check-to-purge race.
  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private(set) var events: [String] = []
    private var onFreeze: (@Sendable () async -> Void)?

    init(onFreeze: (@Sendable () async -> Void)? = nil) { self.onFreeze = onFreeze }

    func stop() async { events.append("sync.stop") }
    func start() async { events.append("sync.start") }
    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      events.append("sessions.freeze")
      await onFreeze?()
      return EditSessionFreezeToken()
    }
    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      events.append("sessions.resume")
      return true
    }
    func invalidateAll() async { events.append("sessions.invalidate") }
  }

  private func store(withDocument markdown: String = "") throws -> RectoStore {
    let store = try RectoStore.inMemory()
    return store
  }

  @Test("editing is frozen and flushed before the unsynced count is taken")
  func freezesBeforeCounting() async throws {
    let store = try RectoStore.inMemory()
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "native-spike", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))

    // A draft persisted DURING the freeze — the race the old order allowed:
    // count, then two awaits, then purge.
    let coordinator = Coordinator {
      _ = try? await store.saveDraft(
        documentLocalId: "doc-1", markdown: "typed while signing out", selection: nil,
        wordCount: 4, job: nil)
    }
    let auth = await RectoAuth(store: store)
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)

    await #expect(throws: RectoAuthError.unsyncedWork(count: 1)) { try await auth.signOut() }
    #expect(try await store.document(localId: "doc-1")?.draftMarkdown == "typed while signing out")
    // Refused, so the app is put back the way it was.
    #expect(await coordinator.events == [
      "sessions.freeze", "sync.stop", "sessions.resume", "sync.start",
    ])
  }

  @Test("a cold start refuses to open a mirror that belongs to someone else")
  func coldStartOwnership() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's document", markdown: "A's private text", wordCount: 3,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))

    // `claimMirror` is what `start()` calls before publishing a restored session.
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    #expect(try await auth.claimMirrorForTesting(userId: "user_B"))

    #expect(try await store.documents().isEmpty, "B never sees A's rows")
    #expect(try await store.mirrorOwner() == "user_B")
  }

  @Test("the same user coming back keeps their data")
  func coldStartSameOwner() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's document", markdown: "still here", wordCount: 2,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))

    let auth = await RectoAuth(store: store)
    #expect(try await auth.claimMirrorForTesting(userId: "user_A"))
    #expect(try await store.documents().count == 1)
  }

  @Test("an ownership marker survives a purge so the next launch still knows")
  func ownerSurvivesPurge() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.saveSetting(key: "theme", json: "paper")
    try await store.purgeEverything()
    #expect(try await store.mirrorOwner() == "user_A")
    #expect(try await store.setting("theme") == nil)
  }

  @Test("a revoked session with unsent work retains it instead of deleting it")
  func revokedSessionRetainsWork() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "native-spike", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)

    // Clerk ended the session elsewhere: no chance to ask for consent.
    await auth.handleSessionRevokedForTesting(previousUserId: "user_A")

    #expect(await auth.status == .signedOut)
    #expect(try await store.pendingJobCount() == 1, "the work is retained, not deleted")
    #expect(await auth.retainedUnsyncedWork == 1)
    // Still owned by A, so `claimMirror` keeps anyone else out of it.
    #expect(try await store.mirrorOwner() == "user_A")
  }
}

@Suite("round-4 auth", .timeLimit(.minutes(1)))
struct Round4AuthTests {
  @Test("signing in as another owner is blocked while retained work exists")
  func ownerMismatchWithRetainedWorkIsBlocked() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's work", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    // A's session was revoked and their work retained; B must not be able to
    // take the mirror over by simply signing in.
    #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)
    #expect(try await store.pendingJobCount() == 1, "A's only copy is still here")
    #expect(try await store.mirrorOwner() == "user_A")
    #expect(await auth.status == .blockedByRetainedWork(owner: "user_A", count: 1))
    #expect(await auth.retainedUnsyncedWork == 1)
  }

  @Test("an explicit discard lets the new owner take the mirror")
  func ownerMismatchWithExplicitDiscard() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's work", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-B" }
      auth.convexAuthProvider.cachedLogin = { true }
    }
    #expect(await auth.discardRetainedWorkAndClaimForTesting(userId: "user_B"))
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == "user_B")
  }

  @Test("a clean mirror still transfers without ceremony")
  func ownerMismatchOnCleanMirror() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "synced", markdown: "x", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 0, createdAt: 0))

    let auth = await RectoAuth(store: store)
    #expect(try await auth.claimMirrorForTesting(userId: "user_B"))
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == "user_B")
  }
}

@Suite("round-5 auth", .timeLimit(.minutes(1)))
struct Round5AuthTests {
  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private(set) var events: [String] = []
    func stop() async { events.append("sync.stop") }
    func start() async { events.append("sync.start") }
    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      events.append("sessions.freeze")
      return EditSessionFreezeToken()
    }
    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      events.append("sessions.resume")
      return true
    }
    func invalidateAll() async { events.append("sessions.invalidate") }
  }

  private func storeOwnedByA(withWork: Bool) async throws -> RectoStore {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's work", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    if withWork {
      _ = try await store.enqueue(
        OutboxJob(
          documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
          createdAt: 0))
    }
    return store
  }

  @Test("a direct A-to-B switch checks ownership before deleting anything")
  func directSwitchDoesNotPurgeBeforeChecking() async throws {
    let store = try await storeOwnedByA(withWork: true)
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-B" }
    }

    // Clerk hands us an active B while A is the published user. Purging here
    // would give `claimMirror` a clean store and remove its chance to object.
    await auth.handleSessionSwitchForTesting(from: "user_A", toUserId: "user_B")

    #expect(try await store.pendingJobCount() == 1, "A's only copy survives the switch")
    #expect(try await store.documents().count == 1)
    #expect(try await store.mirrorOwner() == "user_A")
    #expect(await auth.status == .blockedByRetainedWork(owner: "user_A", count: 1))
  }

  @Test("an explicit discard leaves the app signed in and running")
  func explicitDiscardCompletesTheTransition() async throws {
    let store = try await storeOwnedByA(withWork: true)
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-B" }
      auth.convexAuthProvider.cachedLogin = { true }
    }
    #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)

    #expect(await auth.discardRetainedWorkAndClaimForTesting(userId: "user_B"))

    // Rows gone, ownership moved — and the app is actually usable again rather
    // than blocked over a store that has already been emptied.
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == "user_B")
    #expect(await auth.status == .signedIn(userId: "user_B"))
    #expect(await coordinator.events.contains("sessions.resume"))
    #expect(await coordinator.events.contains("sync.start"))
  }

  @Test("cancelling a blocked switch signs out without deleting retained work")
  func cancelBlockedSwitchPreservesOwner() async throws {
    let store = try await storeOwnedByA(withWork: true)
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)

    try await auth.cancelBlockedSignIn()

    #expect(await auth.status == .signedOut)
    #expect(try await store.mirrorOwner() == "user_A")
    #expect(try await store.documents().count == 1)
    #expect(try await store.pendingJobCount() == 1)
    #expect(await coordinator.events.contains("sync.stop"))
  }

  @Test("a store that cannot be counted blocks rather than authorises a purge")
  func countFailureFailsClosed() async throws {
    let store = try await storeOwnedByA(withWork: true)
    // Closing the database makes every read throw.
    try await store.closeForTesting()

    let auth = await RectoAuth(store: store)
    #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)
    #expect(await auth.status == .signedOut)
  }
}

@Suite("round-6 auth", .timeLimit(.minutes(1)))
struct Round6AuthTests {
  @MainActor
  private final class ActiveSession {
    var id: String?

    init(_ id: String?) { self.id = id }
  }

  private actor OvertakingCoordinator: SyncControlling, EditSessionCoordinating {
    private var firstStopGate: CheckedContinuation<Void, Never>?
    private var firstStopObservers: [CheckedContinuation<Void, Never>] = []
    private(set) var stopCount = 0
    private(set) var startCount = 0

    func stop() async {
      stopCount += 1
      guard stopCount == 1 else { return }
      let observers = firstStopObservers
      firstStopObservers.removeAll()
      observers.forEach { $0.resume() }
      await withCheckedContinuation { firstStopGate = $0 }
    }

    func start() { startCount += 1 }
    func freezeAndFlushAll() async -> EditSessionFreezeToken { EditSessionFreezeToken() }
    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool { true }
    func invalidateAll() async {}

    func waitUntilFirstStop() async {
      guard stopCount == 0 else { return }
      await withCheckedContinuation { firstStopObservers.append($0) }
    }

    func releaseFirstStop() {
      firstStopGate?.resume()
      firstStopGate = nil
    }
  }

  /// Records the order of everything an identity change drives, and holds
  /// `stop()` open the way a subscription that has not torn down yet would.
  private actor Coordinator: SyncControlling, EditSessionCoordinating {
    private(set) var events: [String] = []
    private let suspendStop: Bool
    /// `stop()` parked here until the test lets it finish. A real `stop()`
    /// awaits subscriptions that are still delivering; anything that reaches
    /// the auth bridge in this window is talking to a client whose sockets the
    /// previous account is still using.
    private var stopGate: CheckedContinuation<Void, Never>?

    init(suspendStop: Bool = false) { self.suspendStop = suspendStop }

    func record(_ event: String) { events.append(event) }

    private var stopObservers: [CheckedContinuation<Void, Never>] = []

    func stop() async {
      events.append("sync.stop.begin")
      stopObservers.forEach { $0.resume() }
      stopObservers.removeAll()
      if suspendStop {
        await withCheckedContinuation { self.stopGate = $0 }
      }
      events.append("sync.stop.end")
    }
    func releaseStop() {
      stopGate?.resume()
      stopGate = nil
    }
    /// Suspend until `stop()` is parked, so the test knows the window is open.
    func awaitStopBegan() async {
      // On the signal, not a yield budget: when the budget ran out first, the
      // test released a gate nobody held and `stop()` then parked forever. A
      // regression that never stops the sockets fails on the suite's time
      // limit instead.
      if events.contains("sync.stop.begin") { return }
      await withCheckedContinuation { stopObservers.append($0) }
    }
    func start() async { events.append("sync.start") }
    func clear() { events.removeAll() }
    func freezeAndFlushAll() async -> EditSessionFreezeToken {
      events.append("sessions.freeze")
      return EditSessionFreezeToken()
    }
    func resumeAll(after freeze: EditSessionFreezeToken) async -> Bool {
      events.append("sessions.resume")
      return true
    }
    func invalidateAll() async { events.append("sessions.invalidate") }
  }

  private func storeOwnedByA() async throws -> RectoStore {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "A's work", markdown: "synced", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 0, createdAt: 0))
    return store
  }

  @MainActor
  private func makeBlockedRecovery() async throws -> (
    auth: RectoAuth,
    coordinator: OvertakingCoordinator,
    session: ActiveSession
  ) {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_A")
    let auth = RectoAuth(store: store)
    let coordinator = OvertakingCoordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    let session = ActiveSession("sess_A")
    auth.convexAuthProvider.activeSessionID = { session.id }
    auth.convexAuthProvider.cachedLogin = { false }
    await auth.restoreSessionForTesting(userId: "user_A")
    #expect(auth.status == .offlineCached(userId: "user_A"))
    auth.convexAuthProvider.cachedLogin = { true }
    return (auth, coordinator, session)
  }

  // MARK: - 1. Only RectoAuth may change the Convex identity, and only quiesced

  @Test("the Convex identity changes after the old account's sockets have stopped")
  func convexLoginWaitsForSocketTeardown() async throws {
    let store = try await storeOwnedByA()
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator(suspendStop: true)
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "sess_B" }
      auth.convexAuthProvider.cachedLogin = {
        await coordinator.record("convex.login")
        return true
      }
    }

    let transition = Task { @MainActor in
      await auth.handleSessionSwitchForTesting(from: "user_A", toUserId: "user_B")
    }
    await coordinator.awaitStopBegan()
    // Wide open: nothing is holding the main actor, so a second listener would
    // have had every chance to reach `loginFromCache()` by now.
    for _ in 0..<50 { await Task.yield() }

    // The provider used to run its own `Clerk.shared.auth.events` listener, and
    // Clerk broadcasts to both streams with no ordering between them.
    #expect(
      await coordinator.events.contains("convex.login") == false,
      "the Convex identity changed while the previous account's sockets were up")

    await coordinator.releaseStop()
    await transition.value

    #expect(await coordinator.events == [
      "sessions.freeze", "sync.stop.begin", "sync.stop.end", "sessions.invalidate",
      "convex.login", "sessions.resume", "sync.start",
    ])
    #expect(await auth.status == .signedIn(userId: "user_B"))
  }

  @Test("a revoked session logs the Convex client out")
  func revocationLogsConvexOut() async throws {
    let store = try await storeOwnedByA()
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { nil }
      auth.convexAuthProvider.convexLogout = { await coordinator.record("convex.logout") }
    }

    await auth.handleSessionRevokedForTesting(previousUserId: "user_A")

    #expect(await auth.status == .signedOut)
    #expect(await coordinator.events.contains("convex.logout"))
    // Clerk is already gone; the client would otherwise hold a dead FFI bridge.
    let events = await coordinator.events
    let stopIndex = try #require(events.firstIndex(of: "sync.stop.end"))
    let logoutIndex = try #require(events.firstIndex(of: "convex.logout"))
    #expect(stopIndex < logoutIndex)
  }

  // MARK: - 2. An unowned mirror is purged before the new owner can read it

  @Test("a clean unowned mirror is emptied, not relabelled")
  func cleanUnownedMirrorIsPurged() async throws {
    let store = try RectoStore.inMemory()
    // No ownership marker: a mirror migrated from a build that predates them.
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "an earlier session's work", markdown: "private text",
        wordCount: 2, localHeadNodeId: "root", syncState: .synced, updatedAt: 0, createdAt: 0))

    let auth = await RectoAuth(store: store)
    #expect(try await auth.claimMirrorForTesting(userId: "user_B"))

    // `stray == 0` used to be read as "this is safe to hand over", and B could
    // read the previous session's documents until sync eventually removed them.
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == "user_B")
    #expect(await auth.status != .blockedByRetainedWork(owner: "an earlier session", count: 0))
  }

  @Test("a dirty unowned mirror blocks, and an explicit discard really discards")
  func dirtyUnownedMirrorRequiresConsent() async throws {
    let store = try RectoStore.inMemory()
    try await store.save(
      DocumentRecord(
        localId: "doc-1", title: "an earlier session's work", markdown: "", wordCount: 0,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    _ = try await store.enqueue(
      OutboxJob(
        documentLocalId: "doc-1", kind: .commitEdit, clientMutationId: "m1", payload: "{}",
        createdAt: 0))

    let auth = await RectoAuth(store: store)
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "session-B" }
      auth.convexAuthProvider.cachedLogin = { true }
    }
    #expect(try await auth.claimMirrorForTesting(userId: "user_B") == false)
    #expect(try await store.pendingJobCount() == 1)
    #expect(await auth.status == .blockedByRetainedWork(owner: "an earlier session", count: 1))

    // The discard path only moved the marker, so the work the user had just
    // agreed to destroy was handed to B instead.
    #expect(await auth.discardRetainedWorkAndClaimForTesting(userId: "user_B"))
    #expect(try await store.documents().isEmpty)
    #expect(try await store.pendingJobCount() == 0)
    #expect(try await store.mirrorOwner() == "user_B")
  }

  // MARK: - 7. One failed login must not suppress every retry

  @Test("a failed cached login is retried for the same Clerk session")
  func failedLoginIsRetried() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_B")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)

    let attempts = Counter()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "sess_B" }
      auth.convexAuthProvider.cachedLogin = { await attempts.bump() > 1 }
      auth.convexAuthProvider.convexLogout = { await coordinator.record("convex.logout") }
    }

    // First transition: the token fetch fails. Recording the session id before
    // looking at the result made every later attempt return early, and a user
    // with an empty outbox never reaches the drain's auth-error recovery.
    await auth.handleSessionSwitchForTesting(from: "user_A", toUserId: "user_B")
    #expect(await attempts.value == 1)
    #expect(await auth.convexAuthProvider.needsCachedLogin, "the session is still unauthenticated")
    // NOT `.signedIn`. convex-swift keeps A's bridge when B's login fails, so a
    // socket started now can authenticate as A into a mirror that is already
    // B's. The transition is incomplete and the app has to say so.
    #expect(await auth.status == .convexLoginRequired(userId: "user_B"))
    #expect(await coordinator.events.contains("sync.start") == false, "sync stayed stopped")
    #expect(await coordinator.events.contains("sessions.resume") == false)
    #expect(
      await coordinator.events.contains("convex.logout"),
      "the previous account's auth bridge was removed")

    // Reconnect or foreground, with the sockets stopped for the bridge swap.
    #expect(await auth.recoverConvexLoginIfNeeded())
    #expect(await attempts.value == 2)
    #expect(await auth.convexAuthProvider.needsCachedLogin == false)
    #expect(await auth.status == .signedIn(userId: "user_B"))
    #expect(await coordinator.events.contains("sync.start"))

    // And it is a no-op once the session is synced — a login per foreground
    // would replace the auth bridge for no reason.
    #expect(await auth.recoverConvexLoginIfNeeded())
    #expect(await attempts.value == 2)
  }

  @Test("the retry stops the sockets before it replaces the bridge")
  func retryIsQuiesced() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_B")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator(suspendStop: true)
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)

    let attempts = Counter()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "sess_B" }
      auth.convexAuthProvider.cachedLogin = {
        await coordinator.record("convex.login")
        return await attempts.bump() > 1
      }
    }
    let first = Task { @MainActor in
      await auth.handleSessionSwitchForTesting(from: "user_A", toUserId: "user_B")
    }
    await coordinator.awaitStopBegan()
    await coordinator.releaseStop()
    await first.value
    await coordinator.clear()

    let retry = Task { @MainActor in await auth.recoverConvexLoginIfNeeded() }
    await coordinator.awaitStopBegan()
    for _ in 0..<50 { await Task.yield() }
    #expect(
      await coordinator.events.contains("convex.login") == false,
      "the retry replaced the auth bridge before the sockets were down")
    await coordinator.releaseStop()
    #expect(await retry.value)

    #expect(
      await coordinator.events == [
        "sync.stop.begin", "sync.stop.end", "convex.login", "sessions.freeze", "sessions.resume",
        "sync.start",
      ])
  }

  @Test("a read-only session still hydrates once the login lands")
  func readOnlyLibraryHydratesAfterRecovery() async throws {
    let store = try RectoStore.inMemory()
    try await store.setMirrorOwner("user_B")
    let auth = await RectoAuth(store: store)
    let coordinator = Coordinator()
    await auth.attach(sync: coordinator)
    await auth.attach(sessions: coordinator)

    let attempts = Counter()
    await MainActor.run {
      auth.convexAuthProvider.activeSessionID = { "sess_B" }
      auth.convexAuthProvider.cachedLogin = { await attempts.bump() > 1 }
    }
    await auth.handleSessionSwitchForTesting(from: "user_A", toUserId: "user_B")

    // Nothing is queued, so no drain will ever fail and re-authenticate. The
    // recovery path is the only thing that can bring the library back.
    #expect(try await store.pendingJobCount() == 0)
    #expect(await auth.convexAuthProvider.needsCachedLogin)

    // The failed transition started nothing, so there is no socket to carry the
    // library — and nothing else will ever retry.
    #expect(await coordinator.events.contains("sync.start") == false)

    #expect(await auth.recoverConvexLoginIfNeeded())
    #expect(await auth.convexAuthProvider.needsCachedLogin == false)
    // Started exactly once, by the recovery that succeeded.
    #expect(await coordinator.events.filter { $0 == "sync.start" }.count == 1)
  }

  @MainActor
  @Test("a revoked session leaves a failed-login user signed out")
  func revokedSessionCannotRetryFailedIdentity() async throws {
    let (auth, coordinator, session) = try await makeBlockedRecovery()

    session.id = nil
    let revocation = Task { await auth.handleSessionChangeForTesting(to: nil) }
    await coordinator.waitUntilFirstStop()
    await coordinator.releaseFirstStop()
    await revocation.value

    #expect(auth.status == .signedOut)
    #expect(await auth.recoverConvexLoginIfNeeded() == false)
    #expect(await coordinator.startCount == 0)
  }

  @MainActor
  @Test("an account switch invalidates a suspended cached-login recovery")
  func accountSwitchOvertakesRecovery() async throws {
    let (auth, coordinator, session) = try await makeBlockedRecovery()

    let recovery = Task { await auth.recoverConvexLoginIfNeeded() }
    await coordinator.waitUntilFirstStop()
    session.id = "sess_B"
    await auth.handleSessionChangeForTesting(to: "user_B")
    #expect(auth.status == .signedIn(userId: "user_B"))
    #expect(await coordinator.startCount == 1)

    await coordinator.releaseFirstStop()
    #expect(await recovery.value == false)
    #expect(auth.status == .signedIn(userId: "user_B"))
    #expect(await coordinator.startCount == 1)
  }

  @MainActor
  @Test("sign-out invalidates a suspended cached-login recovery")
  func signOutOvertakesRecovery() async throws {
    let (auth, coordinator, session) = try await makeBlockedRecovery()

    let recovery = Task { await auth.recoverConvexLoginIfNeeded() }
    await coordinator.waitUntilFirstStop()
    session.id = nil
    try await auth.signOut(discardingUnsynced: true)
    #expect(auth.status == .signedOut)

    await coordinator.releaseFirstStop()
    #expect(await recovery.value == false)
    #expect(auth.status == .signedOut)
    #expect(await coordinator.startCount == 0)
  }

  @MainActor
  @Test("account deletion invalidates a suspended cached-login recovery")
  func accountDeletionOvertakesRecovery() async throws {
    let (auth, coordinator, session) = try await makeBlockedRecovery()

    let recovery = Task { await auth.recoverConvexLoginIfNeeded() }
    await coordinator.waitUntilFirstStop()
    session.id = nil
    await auth.handleAccountDeletedForTesting()
    #expect(auth.status == .signedOut)

    await coordinator.releaseFirstStop()
    #expect(await recovery.value == false)
    #expect(auth.status == .signedOut)
    #expect(await coordinator.startCount == 0)
  }
}

private actor OrderRecorder {
  private(set) var events: [String] = []
  func append(_ event: String) { events.append(event) }
}

private actor Counter {
  private(set) var value = 0

  @discardableResult
  func bump() -> Int {
    value += 1
    return value
  }
}

@Suite("Library deletion", .timeLimit(.minutes(1)))
@MainActor
struct LibraryDeletionTests {
  private actor Coordinator: SyncControlling, DocumentDeletionCoordinating {
    private(set) var running = false
    private(set) var frozen = false
    private(set) var removed: [String] = []
    func start() { running = true }
    func stop() { running = false }
    func freezeAndFlushAll() -> EditSessionFreezeToken {
      frozen = true
      return EditSessionFreezeToken()
    }
    func resumeAll(after freeze: EditSessionFreezeToken) -> Bool {
      frozen = false
      return true
    }
    func invalidateAll() { frozen = true }
    func invalidateDocument(_ localId: String, after freeze: EditSessionFreezeToken) {
      removed.append(localId)
    }
  }

  private let document = RectoAuth.Deletion.document(localId: "a", convexId: "cloud-a")
  private let account = RectoAuth.Deletion.account(confirmation: "  DELETE MY ACCOUNT\n")

  private func fixture() async throws -> (RectoAuth, RectoStore, Coordinator) {
    let store = try RectoStore.inMemory()
    let auth = RectoAuth(store: store)
    let coordinator = Coordinator()
    auth.attach(sync: coordinator)
    auth.attach(sessions: coordinator)
    auth.convexAuthProvider.activeSessionID = { "session" }
    auth.convexAuthProvider.cachedLogin = { true }
    await auth.restoreSessionForTesting(userId: "owner")
    for id in ["a", "b"] {
      try await store.save(DocumentRecord(
        localId: id, convexId: "cloud-\(id)", title: id, markdown: "text", wordCount: 1,
        localHeadNodeId: "root", syncState: .synced, updatedAt: 0, createdAt: 0))
    }
    return (auth, store, coordinator)
  }

  @Test func documentDeletionKeepsOtherDocuments() async throws {
    let (auth, store, coordinator) = try await fixture()
    try await auth.delete(document, owner: "owner") { () async throws in
      #expect(await coordinator.frozen)
      #expect(await !coordinator.running)
      #expect(try await store.documents().count == 2)
    }
    #expect(try await store.documents().map(\.localId) == ["b"])
    #expect(await coordinator.removed == ["a"])
    #expect(await coordinator.running)
    #expect(await !coordinator.frozen)
  }

  @Test func refusesWrongAccountStaleDocumentAndWrongPhrase() async throws {
    let (auth, store, _) = try await fixture()
    for (target, owner) in [(account, "other"), (.account(confirmation: "delete"), "owner"),
      (.document(localId: "a", convexId: "cloud-b"), "owner")] {
      await #expect(throws: RectoAuth.DeletionError.self) {
        try await auth.delete(target, owner: owner) { Issue.record("Sent an invalid deletion") }
      }
    }
    #expect(try await store.documents().count == 2)
  }

  @Test func unsyncedTextBlocksBothDeletions() async throws {
    let (auth, store, coordinator) = try await fixture()
    var edited = try #require(try await store.document(localId: "a"))
    edited.draftMarkdown = "unsent"
    try await store.save(edited)
    for target in [account, document] {
      await #expect(throws: RectoAuth.DeletionError.pendingChanges) {
        try await auth.delete(target, owner: "owner") { Issue.record("Sent with unsynced work") }
      }
      #expect(await coordinator.running)
      #expect(await !coordinator.frozen)
    }
    #expect(try await store.document(localId: "a")?.draftMarkdown == "unsent")
  }

  @Test func lateDeletionCannotPurgeTheNextAccount() async throws {
    let (auth, store, _) = try await fixture()
    try await auth.delete(account, owner: "owner") { () async throws in
      auth.convexAuthProvider.activeSessionID = { "next-session" }
      await auth.handleSessionChangeForTesting(to: "next")
      try await store.save(DocumentRecord(
        localId: "next", title: "Keep", markdown: "new", wordCount: 1,
        localHeadNodeId: "root", updatedAt: 0, createdAt: 0))
    }
    #expect(auth.status == .signedIn(userId: "next"))
    #expect(try await store.documents().map(\.localId) == ["next"])
  }

  @Test func failureRetainsMirrorAndAllowsRetry() async throws {
    let (auth, store, coordinator) = try await fixture()
    await #expect(throws: URLError.self) {
      try await auth.delete(account, owner: "owner") { throw URLError(.notConnectedToInternet) }
    }
    #expect(await coordinator.running)
    #expect(await !coordinator.frozen)
    #expect(try await store.documents().count == 2)
    try await auth.delete(account, owner: "owner") {}
    #expect(auth.status == .signedOut)
    #expect(try await store.documents().isEmpty)
    #expect(try await store.mirrorOwner() == nil)
    #expect(await !coordinator.running)
  }
}
