# العابنا · Verified games pilot

Review package against GitHub main `54558a06ceae168b31f62ecdef581832bd13ed63`. No live changes. Gold first because its small deterministic rules engine provides an independent reference for a full SQL port. The previously inspected Code names project has four RLS-enabled public tables, a guide-only secrets policy and about 12 MB used. The pilot does not alter its tables, functions, policies or browser session.

## Trust boundaries

| Location | Data and authority |
| --- | --- |
| Firebase Auth | Google or persistent guest identity. The hidden device UUID stays informational. Clearing data or switching origins can lose guest identity. |
| Firebase RTDB | Existing room metadata, invitation, lobby seats, owner, mode, bot settings and presence. Heartbeat remains 1000 ms. The host snapshot contains only the lobby. Existing stats, overall, profiles, admin and God Mode access stay separate. |
| Edge | Validate both sessions, check room enrollment, authorize host lifecycle requests and copy committed counters to Firebase. Never run card logic here. |
| PostgreSQL | Locked match row, fresh game UUID per deal, secure shuffle, hand, stock, table, legal moves, timers, bots, settlement, receipt and pending counters. |
| Browser | Private projection in memory, animation, server-offset display and expiry requests. No online hand or deck persistence. Existing practice storage is local. |

### Identity and contract

A device UUID can be edited. An anonymous Supabase session alone proves no Firebase identity. Custom JWT minting adds signing authority. Native Firebase integration requires an authenticated role claim and provisioned claims management. The pilot instead binds two validated sessions for up to one hour. The dedicated Supabase anonymous session uses a separate storage key, never the Marsad session. The verifier checks Firebase signature, algorithm, issuer, project, expiry, provider and subject, then validates the Supabase bearer through Auth. The link binds both the Supabase account and signed session ID to the Firebase UID and room instance. Refresh revalidates Firebase every 40 minutes. One active pilot room per browser session. End the previous session before switching accounts. Anonymous signups can be IP throttled, especially on shared Wi-Fi.

| Operation | Call |
| --- | --- |
| create / join | Bridge creates or joins Firebase. Edge join enrolls a verified seat. Code plus Firebase creation timestamp selects a PostgreSQL room UUID. |
| ready | Every guest explicitly confirms the exact seats, mode, lobby revision and SQL revision. Consent expires after three minutes and is consumed at start. The host confirms by starting. |
| close | Edge confirms a missing or replaced creation timestamp twice. SQL cancels an unfinished instance under the same row lock as settlement. |
| start | Edge checks Firebase host, requires connected humans and reads the lobby twice. PostgreSQL locks it, requires distinct enrolled humans, generates a new match ID and shuffles. |
| move / expire | Direct authenticated RPC gamiez_move(r,expected,cmd). Client provides only the expected revision and canonical option, or an expiry request. |
| state-for-player | gamiez_state(r) derives identity from the signed session. No target UID parameter. |
| leave | Drop the session link and disconnect from Firebase. Only lobby seats may be removed. |
| rematch | Edge again checks the current Firebase host and revision. SQL accepts only a finished game and resets to lobby. Next start creates a fresh ID. |

The Firebase check marks are hints only. SQL validates the exact approvals for the roster from Edge, never the browser-supplied list. Firebase controls the lobby until the last preflight read. PostgreSQL controls the immutable seats once start commits. The providers cannot share an atomic transaction. A concurrent later Firebase edit cannot change a committed hand or substitute a seat. A stale app could show a different lobby until it refreshes. Room UUID plus expected revision is the natural idempotency key for each accepted game decision.

For a tap, SQL locks the row, checks membership, revision, database time, active seat and exact membership in the legal option list. A successful command advances the revision once. An identical retry receives stale and fetches state. PostgreSQL commits state and an RLS-protected revision signal together. Each subscribed browser requests only its projection. No secret tables appear in the publication. Realtime is invalidation, never authority. The online projection is checked against the practice engine in tests.

Only the Firebase host manages the lobby. It cannot choose a deck, read another seat's hand or award points through these interfaces. A malicious host can still disrupt the Firebase lobby, change lobby choices or exclude players. A stolen valid bearer can authorize its owner until expiry. Operators with service credentials are trusted. Collusion, multiple guest devices, scripted play and screensharing remain possible. A ranked game uses distinct enrolled human accounts and no engine bots. It cannot prove unique real-world people.

### Continuity and scoring

Any seated browser can request expiry after a deadline. Calls are staggered and revalidated under lock. The database chooses the action. If everyone is offline, the next connected seat requests overdue processing. A Firebase election does not copy the SQL match. The existing 9-second grace follows disconnect detection. Silent loss may first require the 15-second stale interval. A new host inherits lobby controls only.

The play-to-over transaction records a unique receipt and increments each player's counters once. Tied leaders all win. Bot games skip settlement. Firebase contains a separate top ten at verifiedLeaderboard/gold. This is the entire verified cohort for the pilot. No verified result is added to legacy overall. A future second game requires a separate aggregate projection. Only the mandatory server job delivers results, even after all players disconnect. Clients cannot call the worker with their player credentials. Allow five minutes plus retries. The dedicated credential uses a Firebase custom-provider session. The writer can read a room creation timestamp and a per-player verified counter for reconciliation, and write only monotonic counters under verifiedLeaderboard/gold. It cannot enter rooms, edit legacy scores, inspect hands or use God Mode. A stolen writer credential could corrupt the verified projection until revoked. The private SQL ledger stays authoritative. Writes replace absolute totals with increasing played versions. Equal or older deliveries cannot increment counts. Acknowledgment clears only the version sent. This provides exactly-once counting with eventual delivery, not a distributed cross-provider transaction.

A missing Firebase room triggers a close request and the server job independently checks open instances. Two successful REST reads showing a missing or different timestamp are required. Network errors and authorization failures leave state unchanged. Detection is asynchronous. Whichever finalization or confirmed cancellation commits first under the SQL lock wins. If cancellation wins, no ranking is recorded. A new code incarnation gets a distinct room. The server job runs every five minutes while active or pending. No extra heartbeat writes.

### Capacity and availability

Estimate for four human seats per table, one move per ten seconds, one hour daily for thirty days. The local SQL sample completed 70 moves. We counted UTF-8 JSON bytes for one actor response plus four private state reads, with a 1 KB allowance per revision notification. This is a model, not a hosted load test. It excludes protocol, Firebase heartbeat downloads, Code names, Auth, bots, and reconnect traffic. The Edge budget includes one join, leave and renewal per player-day, three starts and two rematches per table-day, guest confirmations for each deal, 0.75 extra lifecycle calls per seat-day for retries, and up to 8,640 scheduled invocations monthly. **Zero Edge invocations per card move.**

| Seats | Moves/month | Realtime messages | Delivery GB | Edge budget |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 27,000 | 108,000 | 0.35 | 10,815 |
| 50 | 135,000 | 540,000 | 1.75 | 19,515 |
| 80 | 216,000 | 864,000 | 2.81 | 26,040 |
| 200 | 540,000 | 2,160,000 | 7.01 | 52,140 |

80 actual Firebase connections is the operating budget across the hub, not a hard admission controller. Tabs and other games count. Spark caps one database at 100 concurrent connections and 10 GB monthly download. Existing heartbeat traffic is excluded from estimates and may exhaust download earlier. 200 is unsupported. Supabase Free caps are 200 peak Realtime connections, 2M messages, 500K Edge invocations, 5 GB egress and 500 MB PostgreSQL per project. Share headroom with Code names, Auth, reconnects, HTTP overhead, bot actions and retries. At 80 seats a 4 KB projection would already push estimated delivery over 5 GB. Review actual usage at 60%, hold expansion at 80%, stop creating new matches before 90% or 80 Firebase connections. Do not activate overages.

The separate maintenance script retries pending deliveries at most every five minutes (up to 8,640 scheduled attempts per 30 days if constantly pending), removes expired links, inactive matches after seven days and old unreferenced receipts after 30 days. Durable totals remain. Review Auth account growth separately. Keep the existing external four-day routine of a real small session, such as a short unranked bot game and reconnect. Verify a successful state read, alert only on failure. No external schedule was discovered in the repo or enabled here. A paused project cannot wake itself with SQL cron. Restore it from the dashboard if necessary. Never fail over a live SQL match to browser authority.

Sources: [Firebase limits](https://firebase.google.com/docs/database/usage/limits), [Supabase billing](https://supabase.com/docs/guides/platform/billing-on-supabase), [Firebase provider](https://supabase.com/docs/guides/auth/third-party/firebase-auth).

## Approval gates and operations

1. Fetch main again and compare against the package baseline. Stop on upstream conflicts. Check deployed Firebase rules and Supabase grants separately. Keep profile writes, legacy boards and verified admin checks unchanged.
2. After explicit approval for the corresponding step, apply the reviewed PostgreSQL migration to the existing project. Verify RLS with two non-admin sessions, publication membership, private schema isolation and RPC grants. No service credential in static files.
3. Separately review and approve the Firebase rules diff including Gold timestamp immutability. For the private verifiedWriter setting use a unique reserved Firebase UID. A trusted operator must mint a one-time custom token for that UID using the Admin SDK outside the site and exchange it using Firebase Auth signInWithCustomToken. Keep the resulting refresh token in Edge secrets only. Never give Edge a Firebase service-account key. Confirm sign_in_provider is custom even after refresh and do not link Google or guest accounts to this UID. Confirm invalid player writes and unrelated writer reads are denied. Rotate by provisioning a new dedicated UID and revoking the previous session.
4. With separate approval, configure Edge secrets FIREBASE_WEB_KEY, WRITER_UID, WRITER_REFRESH_TOKEN and GAMIEZ_RETRY_SECRET in the existing project. Use the standard injected SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY. Restrict logs, rotate writer credentials on revocation, never paste secrets into chat. Deploy only the gamiez function with gateway JWT verification disabled because it independently verifies two tokens or the private retry credential. Verify CORS on both origins. The job is required before enabling ranked play. Require separate approval for pg_cron, pg_net, Vault and maintenance.sql. Vault entries gamiez_endpoint and gamiez_retry_secret hold the function endpoint and matching private retry secret. Monitor pending rows and failures.
5. Drain old Gold tables before the static release. After explicit code push approval compare hashes and HTTP status on both origins, check icon, install, offline practice, Google and guest join, separate hands, concurrent moves, disconnect, rematch, writer retry and legacy isolation. Do not perform live account writes without permission.
6. Roll back per game by stopping new starts at the service boundary, preserving state and pending delivery, finishing existing games or restoring the service first. Only once drained, switch verifiedGold to false for an approved legacy build or revert the static release. Legacy matches are unranked. Never destroy the SQL state or loosen privacy during rollback.

## Next pilots

Move Moon and Liars Bar next, followed by Village, Muamara and Atrash. Then tackle the larger Phase 10, Phase 20 and Domino engines. Follow with Flip 7, Dmaghna Wahda, Kelma, Khalia, Huroof and Aila. Reconcile Code names identity last without rewriting its private guide map. Keep offline practice local. Reuse the browser contract and verified identity pattern with game-specific RPCs and RLS, independent rollout gates and parity fixtures for each title.
