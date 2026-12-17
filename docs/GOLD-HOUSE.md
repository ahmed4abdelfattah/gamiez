# دار الدهب · Gold House

Open `gold.html` from the game lobby. Practice runs entirely on the device. Choose **تدريب مع الكمبيوتر** or **Practice with bots**, set Basic or Pro, adjust the bots and deal. The last practice table is saved in this browser. Starting another practice replaces it.

## Run and deploy

1. Serve the site at the project root or a subdirectory over HTTPS. For local testing use `python -m http.server 3000 --bind 127.0.0.1` in the repository root. Keep `functions/engine.js` in the static distribution. It contains the shared game rules and no admin credentials.
2. Online play needs the existing Firebase project, Google sign-in, Realtime Database and a billing-enabled Firebase plan for second-generation Functions. Use Node 22, the Firebase CLI and a Firebase account authorized to deploy. From the repository root run the following.

   ```sh
   npm ci --prefix functions
   firebase deploy --only functions:goldhouse --project village-gamez
   ```

3. The browser uses the project ID from `js/firebase-config.js` and calls `goldHouse` in `us-central1`. Keep the frontend on a Firebase Auth authorized domain. Upload the static files after the function is ready. Leave the platform's database rules untouched. Never include node_modules or service account files in the published site.
4. In separate browser profiles, sign in as two different Google users. Create a room and share its six-digit code or invite link. Join, start the game and refresh the second client to verify rejoin. Practice is available even if the function has not been deployed.

## Server model

The function verifies Google ID tokens, serializes each room under `goldhouse/{code}` in Realtime Database and commits versioned moves in transactions. The platform's existing default deny covers this new path. Never grant browser clients direct read access to it. Only the caller's hand, legal actions and visible table information are returned. The end screen computes the match totals from banked cards. It does not submit global platform rankings.

Clients hold an authenticated request open until the next database update or deadline, up to 24 seconds. An expired deadline advances exactly once through a revision check. If everyone closes the game, processing resumes when someone returns. A player who leaves mid-match keeps their seat. While others remain, their turns run on the same timer. Room codes expire after 24 hours without changes and can be reused. Expired records remain until overwritten. For sustained production usage, schedule retention cleanup and monitor function billing.

The host deals first to the seat on their right. A turn allows 35 seconds per action, and a counter allows 20 seconds. An idle player automatically discards the first card, ends an optional action or concedes a duel. A Gold challenge requires a pair of matching assets or Silvers in any combination, or one Gold. Either response restores single-card play. The active player refills first, followed by defenders in challenge order. Empty hands leave the turn rotation once the stock is exhausted. Highest totals share ties.

## Verification

- `node --test tests/gold.test.mjs tests/sw.test.mjs` checks game rules and offline cache scope.
- `python tests/gold-ui.py` uses Chromium and Playwright for offline play and scoring.
- With the Firebase Realtime Database emulator running on loopback, run `FIREBASE_DATABASE_EMULATOR_HOST=127.0.0.1:9009 node tests/gold-firebase.mjs`. The test uses demo-gold and requires the installed function dependencies. The test calls the backend directly with synthetic player IDs. It does not verify live OAuth.
