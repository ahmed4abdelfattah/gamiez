# Gamiez continuity instructions

Start with `docs/NATIVE_ANDROID.md`, `docs/VERIFIED-GAMES.md`, `docs/VERIFIED-PROGRESS.md`, the latest commit and test evidence. The existing web app and verified backend stay authoritative. Native Android development is isolated in `feature/android-native-kotlin`; don't merge main or deploy any backend without owner approval.

All 16 games have different contracts; preserve canonical IDs, the existing server roles, exact command kinds/fields and expected revision. Do not send private hands, room IDs, credentials or logs externally. Never award ranked results on client authority. Do not use a WebView for native features. Use native Arabic RTL and readable accessible actions, restrained animations, and honest unavailable/offline states. Use synthetic fixture accounts and local disposable databases for automated tests, not the real Firebase/Supabase project without separate authorization.

Before every meaningful checkpoint, update `docs/NATIVE_ANDROID.md` with the exact source SHA, game(s), paths, commands/test counts, verified artifacts, failures, external blockers, and the next action. Do not mark full conversion, live multiplayer, actual device install or physical UI tests as complete until those paths are verified. Keep previous results.
