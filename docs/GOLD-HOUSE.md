# دار الدهب · Gold House

Open `gold.html` from the game lobby. Practice runs entirely on the device. Choose **تدريب مع الكمبيوتر** or **Practice with bots**, set Basic or Pro, adjust the bots and deal. The last practice table is saved in this browser. Starting another practice replaces it.

## Online play on Spark

Serve the static site over HTTPS on a Firebase Auth authorized domain. For local development use `python -m http.server 3000 --bind 127.0.0.1` at the repository root. Online play uses the hub's Google sign-in and Firebase Realtime Database. No anonymous accounts, billing upgrade, Cloud Functions or application server are required.

The deployed database rules must allow `gold` in the game type list at `rooms/$roomCode/meta/.validate`. The repository includes this entry. Pushing the static site does not publish rules. Check the deployed list separately before live testing. The existing room permissions and verified administrator exception are unchanged.

Sign in, create a table and share the six-digit code or invite link. The host chooses Basic or Pro and can add bots for a total of two to six seats. Refreshing the room URL restores the signed-in player's seat. Leaving mid-match keeps that seat available to the same account. The other players can continue.

## Host authority and privacy

`js/gold-room.mjs` connects the rules engine to `js/game-room-bridge.js` and `js/firebase-realtime-engine.js`. Guests send action intents. The host checks the sender, revision, turn, deadline and legal cards before committing the next table. The shared bridge handles heartbeat, presence, rejoin and host election. A new host restores the snapshot from `hostState` without renumbering seats during play. Timers need a connected host to advance. After an interruption the host processes an overdue action when it resumes.

The table in `publicState` shows counts and exposed cards. Each player's hand and available moves go to `privateState/{uid}`. Ordinary guests cannot read another player's private state. As in the hub's other games, the host has the full deck and hands in the browser and could inspect them or cheat. A replacement host inherits that trust. Match totals stay at the table and never enter global rankings.

The host deals first to the seat on their right. A turn allows 35 seconds per action, and a counter allows 20 seconds. An idle player automatically discards the first card, ends an optional action or concedes a duel. A Gold challenge requires a pair of matching assets or Silvers in any combination, or one Gold. Either response restores single-card play. The active player refills first, followed by defenders in challenge order. Empty hands leave the turn rotation once the stock is exhausted. Highest totals share ties.

## Offline bundle and verification

Practice and the online host run `js/gold-engine.mjs`. A test checks that this static copy matches `functions/engine.js` byte for byte. Keep both in sync when editing the rules. The legacy `functions/` directory and `firebase.json` are dormant and excluded from the offline bundle. The service worker caches only listed static assets. Auth and database traffic bypass it.

- Run `node --test tests/gold.test.mjs tests/sw.test.mjs` for game rules, host validation and cache scope, then `node --test tests/*.test.mjs` for the full suite.
- With Playwright and Chromium, run `python tests/pwa.py`, `python tests/gold-ui.py` and `python tests/gold-online.py`. The online test uses two browser contexts, simulated identities and a local mock database. It does not exercise deployed security rules or live OAuth.
- For a separately authorized live check, use two Google accounts in different browser profiles. Verify sign-in, code and invite joins, distinct hands, a duel, an idle turn, refresh and host failover. Finish a match and check totals without a global ranking submission.
