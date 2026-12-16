# العابنا on iPhone

Serve the HTML, icons, manifest, sw.js, css/ and js/ together at the existing
HTTPS site. Keep the same Firebase-authorized hostname. Serve sw.js as
JavaScript at the lobby directory with revalidation enabled. Keep all file
paths relative to that directory. No database deployment is needed.

In Safari, open the lobby and choose **تثبيت على الآيفون** for the instructions.
Return to the lobby, choose Share → Add to Home Screen, enable Open as Web
App if offered and tap Add. The original manifest uses **العابنا**.
Launch from the icon and sign in with Google inside the app for online play.
Safari and Home Screen sessions can have separate storage.

## Checks before release

- Launch from the icon, check the top and bottom safe areas and verify the
  install link disappears. Open a game and use its home link to return.
- On the authorized site, sign in, create and join a room from two devices,
  finish a round and verify the corresponding leaderboard tab.
- After the first online launch and worker installation, enable airplane mode
  and reopen the lobby. Start حروف وثواني or الشيفرة on one device.
  Other games require a connection. Reconnect and reload to restore online
  services. iOS may evict offline files when storage is low.
- Run `python tests/pwa.py` with Playwright and Chromium, plus
  `node --test tests/sw.test.mjs tests/game-parity.test.mjs tests/firebase-realtime-engine.test.mjs`.

The worker uses the network first and a fixed, versioned offline bundle.
Bump the version in sw.js whenever a bundled file changes. Close existing
app windows before checking the new offline version. The bundle contains
local scripts only. Firebase SDKs, authentication requests, account data
and multiplayer traffic are excluded.
