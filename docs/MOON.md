# نقش القمر

Open `moon.html` from the العابنا lobby. Choose **تدريب مع البوتات** for local practice with two bots already seated. Add up to three more. Refreshing the practice URL restores the local game. The online client loads Firebase only when creating, joining or resuming a room.

## Rules

Each player has two flowers, one crescent and a skull. Flowers give one light and crescents give two. A simultaneous secret placement starts each round. Then players place or bid clockwise. A bid targets a number of lights up to the number of face-down discs on the table. A bidder can raise or withdraw on subsequent turns. The last bidder or maximum bidder reveals their own stack from the top until the target is reached or the stack empties, then chooses opponent stacks.

A successful bidder earns a seal, or two for a bid of four or more. Three seals or being the last survivor wins. A skull stops the reveal. Its owner starts the next round and breaks a shuffled disc from the challenger without seeing its face. A challenger who reveals their own skull chooses the loss privately. Eliminated players spectate. The winner of a successful challenge leads the next round.

## Online play on Firebase Spark

Moon uses the existing العابنا Firebase app and Google sign-in. Create a room, share the six-digit code or the `moon.html#123456` link, and fill empty seats with bots. Only the current host controls the lobby and rematch. Online play needs a network connection. Practice needs neither Firebase nor sign-in. No ranking result is submitted.

The client loads the hub's existing config, helpers, RTDB engine, core, Auth and game room bridge. The only game code executed is in browsers. No application server, function deployment or billing upgrade is needed. The legacy Gold House files in `functions/` are unrelated to Moon.

The shared bridge allocates `rooms/{code}` with `gameType` set to `moon`. The host processes authenticated action intents through the unmodified practice engine and commits a single multi-path update. The bridge supplies the sender. The host checks seat, control authority, phase, round, revision, deadline and legal moves. Simultaneous opening locks can refer to an earlier revision of the same opening. Ready counts and hashes become visible as players lock in. The game advances only when all active seats have placed, with random placement for missing players at the deadline.

- `publicState` contains the table projection, seat IDs, deadlines, counts, scores, bids, revealed faces, ordered commitments and opening proofs. No hidden faces, loss identity, permutation or hand is included.
- `privateState/{uid}` contains that player's hand, stack, salts, personal loss and private prompts. The bridge joins the public and private snapshots by revision and seat. Other ordinary guests cannot read this node.
- `hostState` is the host-only checkpoint. Bot inventories stay there. Human inventories are omitted, even from a pending flip. On promotion or refresh the optional bridge hydration hook reads each player's corresponding private record using the new host's permissions, checks the seat and revision, then restores the full reducer in memory. All other game adapters retain their original synchronous restoration path.
- `actions` carries intents to the host. Legal actions are cleared with the commit. This is a restricted transport, not a public game log.

## Commitments, penalties and trust

At each placement the owner generates 16 random bytes using Web Crypto. The SHA-256 input is the ASCII string `round:seat:depth:face:salt` with zero-based seat and bottom-up depth, and lowercase hexadecimal salt. The ordered hash list binds the stack. A short synchronous SHA-256 implementation fits the bridge reducer and is checked against Node's native digest.

On a legal flip the host requests the top opening from the owner. The owner's browser automatically responds with the face and salt. The host verifies before publishing. Each client checks the hash, reveal order, visible faces, local hidden stack and consistency with previously observed commitments during the round. A bad opening aborts the room with an Arabic warning. A client that sees a corrupted public transcript independently stops accepting it. The host supplies commitments for bots and idle moves. A missing owner response falls back to the saved opening after 3.5 seconds so an absent player cannot freeze the table.

After an opponent's skull, the engine gathers and shuffles the challenger's inventory. The challenger's browser additionally sends a secure random permutation of indices. The host validates it before enabling the blind picker. The skull owner sees only backs. Only the challenger receives the destroyed face in their private view. On an own skull the challenger chooses privately. If the challenger is a bot or cannot reply within 3.5 seconds, the engine shuffle stands.

**Trust limit.** The host, including a replacement host, can read every private record and inspect the in-memory engine, placements, salts, shuffle and penalty decisions. A skull owner who is also the host could inspect a loss outside the UI. Existing verified administrator permissions are unchanged. Hashes detect inconsistent openings against observed commitments. They cannot prevent a modified host from inspecting secrets, suppressing moves, falsifying a fresh transcript, abusing a timeout or refusing to abort. A fresh client cannot independently attest to data it never saw. This is a casual host-authoritative game.

## Continuity and release

Leaving a lobby removes the seat. Refresh or reopen Moon using the same signed-in account and browser to resume a saved match. The code also lets the same account rejoin from another device. Mid-game seats persist. The shared presence system uses heartbeats and an election transaction. After an explicit disconnect another connected human typically takes over in about 9–11.5 seconds. A stale heartbeat without a disconnect signal can take about 27 seconds plus polling. The original host returns as a guest. An idle seat places, bids the minimum, passes or makes a legal automatic selection. No browser is running the timer when all humans are away. An overdue action is processed after a host reconnects.

1. Compare GitHub `main` with the build base `ddc8b460ad8cc7af1c62372fe7a9debfb533fc90`. If it moved, reconcile the changes before release. Compare the published rules with the repository baseline as well.
2. Ahmed publishes the one allowlist addition to `rooms/$roomCode/meta/.validate` first. The added clause is `|| newData.child('gameType').val() === 'moon'`. Preserve every other rule. Do not grant access to a separate Moon namespace.
3. Only after the rule is active, publish the static repository. The worker uses bundle v11. Close old tabs before checking the updated installed PWA.
4. Run `node --test tests/*.test.mjs`, `python tests/moon-ui.py` and `python tests/pwa.py`. The browser tests use Chromium, Playwright and a loopback mock database. They do not test live OAuth or enforce deployed Firebase rules.
5. After deployment use two Google accounts and one bot. Check code and link joins, concurrent locks, owner reveals, both penalties, idle moves, offline badges, refresh, host leave and promotion, returning as guest, and rematch. Verify that an ordinary guest cannot read another hand or host snapshot, that unauthenticated access still returns 401 and that rankings are unchanged. Check both origins and offline practice after worker activation.
