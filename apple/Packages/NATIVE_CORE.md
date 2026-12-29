# Recto Swift packages

Local SwiftPM packages for the native macOS and iOS apps (plan 023). Each is a
root package with its own `Package.swift`, so `swift test --package-path
apple/Packages/<name>` works on any of them. Floors are macOS 26 / iOS 26,
arm64, Swift 6 language mode (D-N9).

| Package | Depends on | What it is |
|---|---|---|
| `RectoHistory` | — | Swift ports of `lib/history/{patch,materialize,ulid,grouping,diff}.ts`, `previewRuns` in `lib/review/merge.ts` and `lib/stats/streak.ts`, with parity fixtures generated from the web code |
| `RectoStore` | GRDB, `RectoHistory` | The SQLite mirror and the outbox |
| `RectoAuth` | clerk-ios, convex-swift, `RectoStore` | Clerk session lifecycle and the `convex`-template `AuthProvider` |
| `RectoSync` | convex-swift, `RectoStore`, `RectoAuth`, `RectoHistory` | The Convex transport, the conflict rules, and the outbox drain |
| `RectoCore` | all of the above | `DocumentSession` — what the app talks to |
| `RectoEditor` | (W9) | TextKit 2 editor engine |

`RectoSync` also vends `RectoSyncTesting`, an in-memory reimplementation of the
Convex functions with fault injection. Depend on it from test targets only.

---

## `DocumentSession` — the API for the Mac app (W12)

One actor per open document. Get it from `DocumentSessionRegistry`, never by
constructing it: two sessions on one document would each hold a grouping
controller seeded at the same head and fork the tree on every keystroke. The
registry is what makes "the same document in two windows" (orchestration §0)
safe.

```swift
let store = try RectoStore(url: RectoStore.defaultURL())
let origin = try await SyncEngine.resolveOrigin(store: store)     // per-device id
let auth = RectoAuth(store: store)                                 // @MainActor
RectoAuth.configureClerk(publishableKey: key)                      // once, in App.init

let transport = await ConvexTransport(
  deploymentURL: convexURL, authProvider: auth.convexAuthProvider)
let sync = SyncEngine(store: store, transport: transport, origin: origin)
let registry = DocumentSessionRegistry(
  store: store, sync: sync, origin: origin, countWords: RectoCoreJS.countWords)

await auth.attach(sync: sync)
await auth.attach(sessions: registry)
await auth.start()
await sync.start()
```

### Per window

```swift
let session = try await registry.session(for: documentLocalId)   // opens it
for await state in await session.states { render(state) }        // markdown, head, syncState, divergence
…
await registry.release(documentLocalId)                          // flushes when the last window goes
```

### Editing

| Call | What it does |
|---|---|
| `applyLocalChange(markdown:selection:structural:)` | Feed canonical Markdown after every change. Grouping decides whether a node closes. Pass `structural: true` for a paste, a block change or a mode switch. |
| `tickIdle()` | The 500 ms idle boundary. Called for you unless `schedulesTimers: false`. |
| `undo()` / `redo()` | Pointer moves. `undo` takes the nearest ancestor that is not a suggestion. `redo` takes the most recently created child (vim's rule, and the web's) that is not a suggestion or a draft that the server kept (`isKeptDraft`), and does not move from a suggestion or below one. It goes past a kept draft to the steps written on it. Return `false` at the ends, and when text was typed while the move was prepared: the text stays. |
| `navigate(to:)` | Jump anywhere in the DAG. Flushes the pending draft first so you branch from a real node. Returns `false` when text was typed while the jump was prepared: the text stays. A node the server refused is committed again as a copy, because the server cannot point at it. |
| `selection(at:)` | The caret stored on a node, to restore after a navigation. |
| `flush()` | Commit the pending draft and push the queue. Call on background, window close, scene disconnect and mode switch. |
| `resolveDivergenceKeepingLocal()` / `…KeepingRemote()` | The two non-manual outcomes of the compare sheet. Neither deletes anything: a pending draft becomes a node first. Both throw `StoreError.resolutionRaced` when the text or the divergence moved during the choice. Then the draft, the queue and the divergence are as they were. Show its `localizedDescription` and keep the choice on screen. |

Every one of these is **serialized**: actor isolation does not prevent
reentrancy, so a navigation that suspends while materializing would otherwise be
overtaken by the other window's keystroke and strand its commit. The edit path is
also **write-ahead** — the incoming text is persisted as a draft *before* any
in-memory state moves, grouping is staged in a copy, and the staged controller is
installed only once every store write for it has succeeded. A failed write
rebuilds from the persisted head plus draft rather than leaving a controller
pointing at a node SQLite rejected.

A draft that was persisted but never reached a node boundary is restored by
`open()` (`GroupingController.restorePendingDraft`), so the text the user last
typed is what a relaunched window shows — not the head it was typed on top of.

**Every entry point is serialized**, including the timers: `applyLocalChange`,
`tickIdle`, `writeDraft`, `flush`, `undo`, `redo`, both resolvers, close-flush
and sync-event repositioning all queue behind each other. Scheduled work also
carries a `draftRevision` token that the store refuses if the document has moved
on, so a 250 ms debounce cannot write its old text back over a newer change.

**A frozen session refuses every one of them.** `applyLocalChange`, `tickIdle`,
`undo`, `redo`, `navigate`, the debounced draft write and both resolvers all
throw `SessionError.frozen` after `freeze()`; `flush()` deliberately does not,
because the freeze path itself flushes and that flush is how the pending draft
reaches sign-out's final unsynced count. Anything accepted between that count
and the purge would be deleted without anyone consenting.

`DocumentState` carries `markdown`, `head`, `wordCount`, `syncState`,
`divergence`, `canUndo`, `canRedo`. Render from it; do not read the store
directly. A view that also reads `currentState` directly must ignore a state
whose `order` is lower than the one it shows: `states` can still be delivering
older ones.

**Word counting is injected.** `RectoWordCount.plainText` is a stand-in that
over-counts Markdown syntax. Pass W8's `countWords` (the Swift port of
`lib/markdown`) when it lands — the number is persisted and sent to the server.

---

## The outbox contract

Every mutation goes through `outbox`, ordered by `id` **per document**, and the
drain sends **one job at a time and retries the head of the queue until the
server answers**.

That is not caution, it is required by the server. `documents.commitEdit`
remembers exactly one `clientMutationId` per document (`documents.lastCommit`),
so only the most recent commit is replay-safe. A queue that pipelined commits
and later replayed an older one — whose node landed but whose head has since
advanced — would be told `diverged` instead of getting its original answer.

- **Idempotency key**: a ULID, minted once when the job is enqueued and reused
  on every retry. Never regenerate it.
- **Failure**: `attempts` increments, `lastError` is recorded, `nextAttemptAt`
  is `now + 2^(attempts-1)` seconds (capped at 5 minutes, ±20% jitter). Jobs
  behind a failing one do not overtake it.
- **Words for the writer**: `lastError`, `String(describing:)` and a server's
  own message are for the log. Show an error with `writerMessage(_:otherwise:)`
  (`RectoSync/WriterMessage.swift`). It returns the words an error has for the
  writer, or your fallback when the error only has technical text.
- **Auth**: an error mentioning authentication triggers `loginFromCache()`
  before the backoff. Clerk's `convex` token lives 60 seconds, so a long drain
  outliving one is normal.
- **A commit's node is never lost.** `commitEdit` inserts the node row whatever
  the head check says, so a divergence costs you the pointer, never the text.
- **One drain, one in-flight job.** Every request joins the single owned drain
  task; `drainNow()` waits for it rather than starting a second. Two loops would
  each read the same head job, and the server remembers a single
  `clientMutationId`, so the slower duplicate comes back as a false divergence.
- **Round-robin across documents.** At most one head job per document per pass,
  repeated while any document makes progress; FIFO within a document. A document
  under continuous editing cannot starve the others.
- **The backoff survives a relaunch.** `start()`, `resume()` and every completed
  drain schedule one wake for the persisted `earliestNextAttempt()`.
- **Every `completedAndBlock` writes its barrier in the same transaction as the
  job's deletion**, and reconciles *afterwards* — with the job still queued it
  counts as pending work, and the adoption would defer forever behind its own
  barrier.
- **The barrier is persisted.** `documents.queueBlockedReason` is written in the
  same transaction as the divergence and enforced in the SQL that selects
  drainable documents, so backgrounding the app cannot drop it and let the
  pointer move queued behind a conflict drain on the next launch.
- **A barrier is either durable or provisional** (`QueueBlockReason`). `diverged`
  waits for a person. `resolving` lasts as long as one conflict
  choice; one that no choice in this process owns becomes `diverged` again, or
  provisional when the conflict is already gone. `commit-rejected`, `pointer-move-rejected`
  and `draft-head-moved` are **provisional**: they exist only so the tail cannot
  drain while the reconciliation that follows classifies the situation, and that
  reconciliation must promote them to a divergence or release them. A
  provisional barrier left behind is a deadlock with no exit — the tail cannot
  drain, so the document can never become idle, so the adoption that was
  deferred *because* work was pending never happens, and every later pass reads
  the remote ancestor as server lag. `SyncEngine.start()` sweeps any a crash
  abandoned (`reconcileAbandonedBarriers()`), and a reconciliation that fails
  schedules the same sweep with a backoff.
- **An empty queue settles its document.** When the last job of a document goes,
  the engine reconciles and then calls `RectoStore.markSyncedIfSettled`, also for
  a document that an earlier attempt marked `failed`. The store refuses while a
  job is queued or parked, a barrier holds the queue, the heads differ, or
  `DocumentRecord.holdsUnsentText` is true. That last one means a local draft
  that differs from the head and that the server did not acknowledge as a draft.
  `start()` also settles a document that an earlier build left `failed`.
  A conflict choice can leave the queue empty without a last job, so
  `endExclusiveQueue` asks the next drain to settle the document. A settle that
  cannot read the server keeps its request. The choice itself does not write
  `synced`, because the other branch can hold a server draft not taken in yet.
- **A removal takes the whole queue with it.** After `documents.remove`,
  `RectoStore.deleteDocumentRow` deletes the row and all its jobs, parked ones
  included, in one transaction. A queue whose document row is already gone is
  deleted on the next drain. A row goes only when the server has no such document.
- **A deferred adoption does not spend the ordering signal.** `pointerRevision`
  is recorded only by the adoption that actually happens; recording it while
  deferring turns "newer" into "equal" and the remote undo reads as lag.
- **The wake schedule only counts jobs that can be sent.**
  `earliestNextAttempt()` is the minimum over each UNBLOCKED document's
  queue-head row, excluding parked rows. `MIN` over every row answers with a
  later job's default zero timestamp, and the woken drain then arms another
  zero-delay wake — a spin that consumes a core until the head becomes eligible,
  or forever behind a barrier.
- **A divergence holds the document's queue.** A diverged commit returns
  `completedAndBlock`; nothing else for that document is sent until a resolution
  or a fresh reconciliation releases it. Otherwise the pointer move queued behind
  it pushes the server back to the branch the user is still deciding about.
- **Malformed work is parked, never guessed at.** Payload decoding throws and
  each kind's required fields are checked before anything is sent — an empty
  `nodeId`/`patch` passes the server's `v.string()` validators and can move
  `currentNodeId` to `""`. A row that cannot be sent goes to a terminal state
  (`RectoStore.parkedJobs()`) with its reason. It is never deleted.
  `DocumentState.syncBlock` tells an open document why (`tooLarge`,
  `documentDeleted` or `unsendable`), and the Mac shows that with "Export a
  copy…" for as long as a job is parked.
- **A `too_large` refusal does not hold later text.** While the refused node is
  what the document shows, its job stays parked. When the head moves on, each
  queued reference to the node becomes its parent, and the queue drains in the
  same order (`RectoStore.rewriteRefusedQueue`). The node stays in local history.
  A refused draft goes when newer text is queued. After a refused pointer move
  the next commit becomes `appendNode` plus a new `pointerMove`. A rename or a
  delete goes past any refused job. A node over 950,000 bytes is refused here,
  before `docNodes.append`, which has no size check of its own.
- **A `diverged` answer without a head is a failed call.** The commit stays
  queued and is retried.
- **A `diverged` answer can be a success.** When the server's head descends from
  the node we sent, an earlier attempt landed and its reply was lost. The job
  completes and the document reconciles. The pointer revision is not recorded,
  so a queued undo cannot overwrite the edit we have not seen.
- **A repeated pointer move gets its first answer.** The move carries the job's
  `clientMutationId`, and the server keeps the last one it applied
  (`documents.lastPointerMove`). The position alone proves nothing: another
  device can make the same undo.
- **A queued move keeps the revision it was made on.** If the heads match but the
  outbox still has jobs, the store does not record the server's newer revision or
  time (`recordServerCopy`, `recordReconciledHead`). Otherwise a queued move passes
  the server's check and overwrites a draft that the Mac has not taken in.
- **A queued draft goes with its text.** A `draftSave` is a snapshot of text that
  has no node. `saveDraft` and `moveHead` delete it when that text is replaced or
  gone, or the retry writes deleted text over the server's.
- **Job kinds.** `commitEdit` sends node + head together; `appendNode` sends the
  node ALONE through `docNodes.append` — what a commit becomes when its branch
  loses a divergence, so the text is preserved without contesting the pointer.
  `pointerMove` sends its **event** timestamp, not the retry time, and reconciles
  when the server answers `applied: false`. `draftSave` sends
  `expectedHeadNodeId`; a `headMoved` answer is reconciled, never retried, and a
  `stale: true, headMoved: false` answer means the server **wrote nothing** — the
  refreshed `updatedAt` is the next CAS's baseline and the same job is
  retried with a capped backoff (`RectoStore.deferJob`, which records no
  `lastError`, because a lost CAS is not a stuck queue). Completing it there
  treated a rejection as an acknowledgement and deleted the only retry, so the
  queue could settle to `synced` with the final draft in SQLite alone.
- **The server keeps text that our write replaces.** `commitEdit`, `pointerMove` and
  `draftSave` send `textSeenAt`, which is `serverBodySeenAt`. If the server's text is
  newer than that, belongs to its head, and differs from the head and from the new
  text, the server puts it in the history as a `server` node in the same mutation.
  The Mac reads nothing before a write, and the node arrives like every other node. A
  server without this argument refuses the call, so the functions go live first.
- **A `draftSave` that only repeats the head's text must not replace newer text.** It
  has nothing new to say, so it sends `serverBodySeenAt` as the expected time and the
  server refuses it when anything newer is there. After a refusal the engine reads the
  document. Text of another device is taken in, and the save is dropped. A rename, or
  text that does not belong to the head, is marked as seen, and the save is sent again
  with its title. There is one exception. A draft that the Mac sent, and whose reply
  was lost, can be on the server when the writer takes it back with Backspace.
  `unconfirmedDraftHeadNodeId` names the head on which such a draft was sent, and is
  cleared when the Mac next sees the server's text. While it names the current head,
  the save replaces what is there. The server cannot tell that draft from web text, so
  it can stay in the history as one more `server` node.
- **A commit that had already landed says nothing about the text.** The web can
  have typed on it since. The server answers such a commit with `isReplay`, and
  `serverBodySeenAt` stays where it was.

Nothing reaches the network until `SyncEngine.start()`. `requestDrain()` and
`openDocument(_:)` on a stopped engine record the intent and return — `start()`
then opens the library subscription, the node subscription for every open
document, and the drain loop. `drainNow()` returns when the queue is empty or
stuck; the tests use it. `stop()` drops every socket but keeps the open-document
set and the outbox, so `resume()` (foreground, network change, reconnect) brings
the same documents back up. A second `start()` only asks for a drain.

**A stop and a login leave nothing running beside them.** While a `stop()` or a
login runs, no socket opens and no drain, sweep or direct call starts. Work that
is asked for in that time runs when the last of them ends, if the engine is
started. A login waits for the subscriptions and for direct calls such as
`reconcileHead(localId:)`. A `stop()` waits for these, for the drain, for a login
the drain started, and for any other `stop()`. A direct call that waited through
a `stop()`, and any direct call or `drainNow()` on a stopped engine, does nothing. Only the drain starts a
login, so there is never more than one. The engine's own tasks call the private
variants that take a `generation`: a public direct call from one of them would
wait for a login that waits for that task.

A failed send checks the lifecycle after the login and before each write. A
stopped engine marks no job, reports no state and schedules no retry.

A subscription that ends reopens after a backoff while the engine runs, and
never after `stop()`. A read that fails is retried alone: the other documents in
the same library list still update. A document that a list lacks is deleted only
when `documents.get` also returns `null`, because a list can be older than the
document. A read that ends without a value throws: it is not a `null`.

**A decision is checked again where it is written.** `reconcileHead` reads the
row, waits for the server, and decides. `RectoStore.recordReconciledHead` writes
the result only when the local head, the pointer revision, the divergence and the
barrier are still the ones it read; otherwise the engine reads and decides again.
`setSyncState` keeps a divergence and ignores a server position older than the
row's.

---

## Server draft provenance

`documents.markdownHeadNodeId` is the server's statement about which node its
stored `markdown` belongs to. `updateMarkdown` sets it to the caller's
`expectedHeadNodeId`, so a legacy caller that passed none **clears** it.

The client treats it as the only trustworthy signal:

| Server state | What the client does |
|---|---|
| stamp == `currentNodeId`, `updatedAt` newer than `serverBodySeenAt` | adopt the body as a **server draft** — it is another device's unsaved text and must be shown |
| stamp missing | untrusted: keep the DAG materialization, mark the body as seen |
| stamp names another node | the body belongs to a branch that is not the head: same as missing |

Hydration takes the same line: if the head cannot be materialized from the DAG,
the document is **not** written at all. Falling back to `remote.markdown` there
would promote a body of unknown provenance into the head — the one thing the
stamp exists to prevent — so the row is left absent and pulled again next pass.

`documents.list` carries no body, so a newer `updatedAt` on a document we already
have triggers a `get`. A local draft always wins; the server's copy never
replaces one.

**Two times, two jobs.** `remoteUpdatedAt` is only the value that `updateMarkdown`
compares. `serverBodySeenAt` is the time of the newest server text that this Mac
took in, replaced, or found to belong to another node. If a draft or a queued job
is in the way, `serverBodySeenAt` does not move, so the next check looks at the
same text again. The text and its time are recorded in one transaction
(`recordServerCopy`, `recordReconciledHead`). When one value did both jobs, a
check could record the time without the text, and the draft stayed invisible.

**A server draft is not local work** (`DocumentRecord.holdsServerDraft`,
[ADR-45](../../docs/blueprint/14-tech-decisions.md#adr-45--the-mac-tells-its-own-text-from-the-servers)).
A newer body replaces it, close and flush do not commit it, and sign-out does not
count it. The first local edit makes the draft local. Undo, a jump and a conflict
choice commit it first, so its text stays in the history.

**A draft that equals the head is not local work either**
(`DocumentRecord.hasLocalDraft`, compared by UTF-16 unit). The app keeps the
draft row after a commit until the server confirms the text and the title. If the
web moves the head first, the server refuses that save and nothing confirms the
row. It must not stop an adoption, or the Mac no longer follows the document.

**A save names the text it was typed on.** `DocumentState.textRevision` is the
`draftRevision` of the text on screen, or `nil` while the session still shows an
older text than the store. The editor sends it with each save. If the store
adopted a web head after that revision, `saveEditorIngressSynchronously` goes back
to the head it replaced in the same transaction, and `serverBodySeenAt` goes back
with it, so a web draft on the adopted head is read again after the choice. The
commit then lands on the old head, the server answers `diverged`, and the writer
chooses. If it took in a server draft that the writer did not see, or if the editor
does not know its revision, `serverBodySeenAt` goes back to just before that draft,
and the server keeps the draft when the typed text replaces it. If the writer did see
the draft, the same transaction commits it as one step and puts the typed text on top
as the next, so a crash or a move in another window cannot lose it.

The store keeps the replaced heads in memory only, because the text on screen does
not survive a relaunch. An entry holds ids and revisions. The text comes from the
history, and the entry keeps its own copy when the history cannot rebuild it without
the cached texts. A save clears the entries, and so does the removal of the document.
Other head moves leave them in place: an entry counts only while its adopted head is still the local
head and its revision is newer than the text on screen. Clearing them there would
forget the first unseen move when another adoption follows.

## Conflict states (plan 023 §4.4)

`DocumentRecord.syncState` is one of `synced`, `pending`, `syncing`, `diverged`,
`failed`. `ConflictResolver.resolve` is pure and unit-tested; the engine applies
its answer:

| Resolution | Meaning | What the engine does |
|---|---|---|
| `inSync` | heads agree | marks `synced` |
| `uploadAncestors(missing:rebaseOnto:)` | the server is behind us | leaves the outbox to catch it up |
| `adoptRemote(headNodeId:whenIdle:)` (remote head is an ancestor **and** `pointerRevision` advanced) | a remote **undo**: they moved back deliberately, after everything we sent. Ancestry alone cannot tell this from server lag — the revision counter can |
| `adoptRemote(headNodeId:whenIdle:)` | someone built on our work | adopts when idle, keeping the caret; defers while there is pending local work. The adopt itself is a CAS inside one transaction (`RectoStore.adoptRemoteHead`) on the observed head plus "still no local draft and no queued job", because materializing the target suspends and a keystroke can land in that gap |
| `diverged(local:remote:)` | neither head reaches the other | keeps **both** branches, sets `divergedRemoteHeadNodeId`, emits `.diverged` |
| `awaitingNodes(remoteHeadNodeId:)` | their head is not in our DAG yet | reads the history after the saved position with `docNodes.listRange`, or all of it if a parent is still missing (ADR-33), and re-resolves once — it does **not** wait for the subscription to deliver it, because one that hit a server error is closed until its backoff ends |

A user can also end a divergence from History, by going to the other branch.
`navigate(to:)` then makes the same choice as "keep remote", with the same checks.
If an older build left the document on the other branch with the divergence open,
the next check ends it the same way and keeps a draft typed there. "Keep local"
with equal heads and no typed text also keeps the remote branch. A `diverged`
answer that arrives after the choice does not open the divergence again.
"Keep remote" may add moved text back to Overflow, but never removes any: the
remote branch may never have held it.

"Keep remote" also sets `remotePointerRevision` to one below the revision seen.
The remote branch can hold a draft that this device has not shown yet. The server
then refuses an undo sent right after the choice, and the next check shows the
draft. A choice made in History returns `false` when a newer remote head took its
place during the wait.

Both resolvers take a `ResolutionExpectation` — expected local head, expected
draft revision, expected divergent remote head, expected remote pointer revision
— checked inside the transaction, before the pending draft becomes a node there. The user chooses against a snapshot and the sheet then suspends
while materializing; without the CAS a resolution can adopt a stale head *and*
clear a divergence nobody ever saw. `resolveDivergenceKeepingLocal()` also
demotes the old branch's commits to `appendNode` and queues the rebased commit
behind them, so nothing replays against the discarded base.

`resolveDivergenceKeepingRemote()` runs as one store transaction: pointer and
draft jobs for the discarded branch are deleted, its commits are rewritten to
`appendNode` so the text still uploads without moving the pointer, and the
divergence is cleared only once that rewrite has succeeded. Without it the next
drain simply recreates the divergence.

On `diverged`, `DocumentState.divergence` gives you `localHeadNodeId`,
`remoteHeadNodeId` and the nearest common ancestor as `baseNodeId` — the three
inputs a three-way compare needs. **The compare sheet itself is not built here**
(W12/W13). Nothing resolves automatically: picking a winner silently is the
failure this design exists to avoid.

---

## What is still owed by the backend

| Needed | Owner | Until then |
|---|---|---|
| `settings` table + `settings.get/save` | W7 | `RectoStore.settings` is local-only; rows carry `dirty` for the sync that will exist |
| `workspaces` keyed by `(userId, deviceId)` | W7 | `window_state` is local-only |
| `documents.create` accepting a client `documentUuid` | W7 | An offline-created document records the server id first, then finishes the whole root re-key in one transaction (`RectoStore.finishOfflineCreate`), and a retry resumes a partial adoption instead of acknowledging it. Correct, but a real idempotency key would close the remaining window between the server insert and that transaction. |
| `account.deleteEverything` | W7 | Sign-out purges the local mirror only. |
| Swift `countWords` / `parseOutline` | W8 | `RectoWordCount.plainText` (see above). |

---

## Sign-out and account switches

`signOut()` freezes and flushes every open session, stops sync, and only THEN
counts unsynced work — immediately before the purge. Checking first and purging
after two awaits let an open document write into the gap and lose that text.
It **refuses** by default while the outbox or a local draft holds text, throwing
`RectoAuthError.unsyncedWork(count:)`, and puts the app back the way it was. Offline commits are not
re-derivable from Convex — they are the user's only copy — so signing out on a
train would delete them silently. Ask first with `unsyncedWork()`, then either
flush or call `signOut(discardingUnsynced: true)` as an explicit, user-visible
decision. Sync is stopped before the purge either way, or a subscription tick
re-inserts rows behind the delete.

**One method owns every identity transition.** `claimMirror` is the only place
that may delete anything, and it is reached before any purge — a cold start, an
A→B switch, a revocation and an explicit discard all go through it. It fails
**closed**: a store that cannot be read has not been shown to be empty, so the
transition is refused rather than authorised, and the purge plus the ownership
change happen in one transaction so the rows never outlive the marker.

An **unowned** mirror — one migrated from a build that predates ownership
markers — is purged too, not merely relabelled. Its rows are still somebody's
documents, so a clean one used to be handed to the next person to sign in, and
the explicit-discard path kept the very work the user had just agreed to
destroy. Only `mirror-owner` and `device-origin` survive a purge: the first so a
cold start can still tell whose database this is, the second because it
identifies the machine rather than the account.

Text copied out of the drafts does not stay with them. `RectoAuth.onAccountEnd` runs
just before every purge. It also runs when an account's session ends, or is found to
have ended, and its documents stay: a revoked session with unsynced work, a count or
an owner check that fails, a blocked account switch and its cancel, and a signed-out
start over an owned mirror. A sign-out that is refused or cancelled does not run it.
The app uses it to remove Vim's saved registers and marks and to clear the live ones,
along with search history, macros, open prompts and the insert or visual mode.

The purge transaction only deletes, with `secure_delete` on. When the disk is too full
for that, it deletes with `secure_delete = FAST`, which writes less. The clean-up that
follows is **best-effort maintenance** in three phases, and no phase needs a `VACUUM`:

1. A table of zeros takes every free page, at most 256 pages in each transaction.
2. Its rows are deleted one at a time with `secure_delete` on, which clears each page
   to its last byte. The table is then dropped.
3. A truncating checkpoint replaces the old pages in the main file, because until then
   the clean ones are only in the `-wal` file.

A save waits for one turn at most: about 500 pages, and in the last turn also the
checkpoint. The file keeps its size, and later text uses the free pages. The clean-up
runs after the transaction has committed, so
reporting its failure as the failure of the identity transition told the caller to
retry a decision whose destructive half had already happened. The purge records the
phase as a setting (`purge-residue`). If a phase cannot finish, for example because
another connection still reads the old pages or the disk is full, the store tries that
phase again with a growing delay of at most five minutes and at the next launch. The
retry stops when the store goes away.

An owner mismatch on a mirror that still holds unsynced work does **not** purge:
`status` becomes `.blockedByRetainedWork(owner:count:)` and the UI must offer
either recovery as that owner or an explicit
`discardRetainedWorkAndClaim()`. A revoked session's retained work would
otherwise be deleted by the next person who signed in.

### The W12 caller contract for `.blockedByRetainedWork(owner:count:)`

The app is signed out, sync is stopped and editing is frozen. Offer exactly two
ways out — there is no third, because anything else destroys the only copy of
someone's work:

1. **Recover it.** Sign in as `owner`. The normal sign-in path sees the mirror
   already belongs to them, `claimMirror` returns immediately, and the retained
   outbox drains as usual.
2. **Discard it.** Get explicit confirmation naming `count`, then call
   `discardRetainedWorkAndClaim()`. It takes no user id — the identity comes from
   the active Clerk session, so a caller cannot claim the mirror for somebody who
   is not signed in — and it completes the whole transition: purge, ownership,
   `.signedIn`, sessions resumed, sync started. The UI does not have to do
   anything else afterwards.

Editing is frozen registry-wide, not per session: a window opened *during* a
sign-out is born frozen, so it cannot write between the final unsynced count and
the purge.

An account switch stops sync, purges, and only **then** publishes the new
`signedIn` status — a consumer reading the store in between would show the
previous user's documents under the new session. A purge failure blocks the
transition rather than leaking the rows.

A session Clerk revoked externally (another device, an admin, a refused token)
cannot ask for consent. If unsynced work exists it is **retained**, not deleted:
the mirror stays owned by the previous account, so nobody else can open it and a
later sign-in by the same user recovers it (`RectoAuth.retainedUnsyncedWork`).

**Cold start checks ownership.** The mirror records its owner in a settings row
that survives a purge, because `status` begins as `.loading` and there is
otherwise no "previous user" to compare against — user B opening an app whose
database belongs to A would simply read A's documents. The check runs before any
session is published or sync is started, and a failure blocks the transition.

Wire it all together with `RectoAuth.attach(sync:)` and
`RectoAuth.attach(sessions:)`; `SyncEngine` conforms to `SyncControlling` and
`DocumentSessionRegistry` to `EditSessionCoordinating`.

**The auth bridge is replaced only when nothing can be calling it.** A
foreground resume rebuilds sockets and does **not** log in again: `loginFromCache`
swaps the FFI callback while the Rust worker may still be executing the previous
one (convex-swift #26), and the existing bridge refreshes an expired token by
itself. The one path that must replace it — auth-error recovery — stops every
subscription first and awaits them, and nothing new starts until it ends.

**`RectoAuth` is the only thing that changes the Convex identity**, and it does
so in exactly one order: freeze editing → stop and **await** every socket →
`claimMirror` → Convex login/logout → publish the status → restart the sockets.
`ConvexTemplateAuthProvider` no longer follows `Clerk.shared.auth.events`; Clerk
broadcasts to every listener with no ordering between them, so a second listener
could log Convex in as B while A's subscriptions were still delivering into A's
mirror. `bind(client:)` stores the client reference during transport construction, and
`RectoAuth.start()` owns the initial cached login.

**A failed cached login is classified before locking out.** Transient network
or 5xx failures during cold launch for the mirror's existing owner publish
`.offlineCached(userId:)` with sync stopped so the writer can keep reading and
editing locally while `RectoAuth.recoverConvexLoginIfNeeded()` retries on
reconnect and foreground. Hard auth rejections (HTTP 401/403, revoked or
expired sessions, missing credentials) sign out immediately, clear `UnsentReviews`,
invalidate open sessions, and purge the mirror when clean; if unsynced offline
work exists, it is retained under the previous owner just like an observed
revocation. The session id is written only after `loginFromCache()` succeeds
and cleared when it does not, so one transient failure never suppresses later
retries.

**One coordinator owns every Convex auth call.** `ConvexAuthCoordinator` is the
single path for `login`/`logout` on the client — foreground resume, auth-error
recovery, bind-time session login and explicit sign-out all queue behind it —
because convex-swift replaces its `authBridge` and FFI callback on each login and
neither replacement is synchronized (#21/#26). The **push** token path is
deliberately not wired: `onIdToken` is invoked from a task the SDK owns, so
nothing we write can serialize it. The pull path alone keeps a session
authenticated (N0a measured 14 minutes across ~20 rotations). Sign-out goes
through the SDK's own `logout()`, the only path that drops the FFI callback.

`SyncEngine.stop()` is `async` and **awaits** every task it cancels. Cancellation
does not abort an in-flight network call, and returning early let a stale task
resume after an account switch and write the previous account's data. Each task
also carries a lifecycle generation it re-checks after every external await.

---

## Tests

```
swift test --package-path apple/Packages/RectoHistory   # 52 — web parity
swift test --package-path apple/Packages/RectoStore     # 58 — incl. an upgrade from every schema since v1
swift test --package-path apple/Packages/RectoAuth      # 51
swift test --package-path apple/Packages/RectoSync      # 90 — server contract + live flows
swift test --package-path apple/Packages/RectoCore      # 115 — acceptance, provenance, repros
```

SwiftPM has served a **stale cross-package module** here more than once: editing
`RectoSync` and then running `swift test --package-path apple/Packages/RectoCore`
can execute the previous build of the dependency and produce failures that
contradict the source. If a result makes no sense, `rm -rf
apple/Packages/<name>/.build` before believing it.

The `RectoHistory` expectations are generated by running the actual web code:

```
bun run apple/tools/generate-history-fixtures.ts
```

CI reruns it and fails on a diff, so a change to `lib/` that nobody propagated
breaks the build instead of leaving the Swift suite passing against stale
answers. The generator is deterministic (node ids are rewritten to a stable
sequence).

Live tests against a real Convex deployment are gated by a `.enabled(if:)`
trait, so a plain `swift test` reports them as *skipped* (with the reason) and
stays green:

```
RECTO_CONVEX_URL=https://<deployment>.convex.cloud \
RECTO_CLERK_PUBLISHABLE_KEY=pk_test_… \
swift test --package-path apple/Packages/RectoCore --filter LiveConvex
```

They sign in with Clerk's `+clerk_test` address and the fixed `424242` code, so
no `CLERK_SECRET_KEY` and no mailbox are needed. Documents they create are
titled `native-spike-…` and deleted by the test.
