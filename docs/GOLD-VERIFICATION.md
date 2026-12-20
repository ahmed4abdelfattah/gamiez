# Gold pilot verification · local only

Baseline 54558a06ceae168b31f62ecdef581832bd13ed63, checked again during packaging. No hosted rules, SQL, functions, secrets, projects, schedules, commits or billing changes were published.

| Check | Result |
| --- | --- |
| Node repository suite | 139 passed, 0 failed |
| PostgreSQL via PGlite with test auth claims | 11 passed, 0 failed |
| Deno Edge with signed test tokens and mocked upstream services | 9 passed, 0 failed |
| Local Firebase Database emulator | 3 passed, 0 failed |
| PostgreSQL 17.5 two simultaneous connections | 1 passed, 0 failed |
| Chromium pilot, legacy rollback, offline practice and PWA scripts | 4 scripts passed |

The 163 test cases exclude the four browser scripts. PGlite executes the migration and real SQL. It models Auth with two session claims and roles. A separate PostgreSQL 17.5 process with two connections accepted one move and rejected the duplicate as stale. Hosted concurrency still needs verification. The pilot browser script uses isolated sessions, actual room bridge, loopback Firebase mock and PostgreSQL. It simulates identity, RPC transport and revision notifications. It checks missed event recovery, explicit readiness, 5 viewport sizes, hand preservation, leave and return, and Firebase promotion. The old Gold online script explicitly selects the unranked rollback build. No production database writes.

## Reproduce

Use Node 24, Python Playwright with Chromium, Java and Deno. Install test-only PGlite outside the site. Run from repository root.

```sh
npm install --prefix ../pgtools @electric-sql/pglite@0.3.14
export PGLITE="$PWD/../pgtools/node_modules/@electric-sql/pglite/dist/index.js"
node --test tests/*.test.mjs
node --test --test-isolation=none tests/gold-postgres.mjs
deno test --allow-env --no-lock tests/gold-edge.ts
python tests/gold-pilot.py
python tests/gold-online.py
python tests/gold-ui.py
python tests/pwa.py
```

For the race test create an empty disposable PostgreSQL 17 cluster listening only on a local Unix socket with wal_level=logical. The test creates a fresh database and test roles there. Install pg outside the site, set PG_DRIVER to its absolute pg/esm/index.mjs file and GOLD_TEST_SOCKET to the socket directory. Run node --test --test-isolation=none tests/gold-race.mjs. Dispose of the local test cluster after use.

Start a disposable Firebase Database emulator on 127.0.0.1 port 19091, tested with version 4.11.2. Run `node --test --test-isolation=none tests/gold-verified-rules.mjs`. The script replaces rules and contents of the **local demo-gamiez namespace**.

## Remaining release checks

After individual approvals only, test actual Auth refresh, REST CORS, PostgREST grants, two parallel RPCs at the same revision, Supabase Realtime subscriptions after failover, refresh while a duel is pending and a rejected secret read by the Firebase host. Confirm that only the verified Firebase board receives results, including shared wins, interrupted projection writes and scheduled retries. Confirm bot exclusion. Test each origin separately with Google and a real guest profile. Measure provider quotas, real mobile latency and connection usage. Verify the private writer setup, scheduler, retention and four-day session procedure. Check both origins against the approved build. No live pilot, capacity test or cross-provider delivery test has been performed.
