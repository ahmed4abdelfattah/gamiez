// Bump the version when the offline bundle changes. New workers activate
// immediately (skipWaiting + clients.claim) so updates show right away.
const base = self.registration.scope;
const prefix = 'gamiez-static:' + base + ':';
const version = prefix + '45';
const assets = [
  'trivia.html', 'css/trivia.css', 'js/trivia.mjs', 'js/trivia-room.mjs', 'js/trivia-show.mjs',
  ...[
    'index.html',
    'data/questions_db.json',
    'styles/animations-3d.css',
    'styles/app.css',
    'styles/tokens.css',
    'src/app.js',
    'src/components/category_wheel.js',
    'src/components/question_renderer.js',
    'src/engine/audio_sfx.js',
    'src/engine/game_state.js',
    'src/engine/mental_math_gen.js',
    'src/engine/scoring.js',
    'src/engine/tilt_and_fx.js',
  ].map(path => 'midnight-synapse-trivia/' + path),
  'phase20.html','js/phase20-engine.js','js/phase20-expansion.js','js/phase20-sfx.js','js/phase20-ui.js','css/themes/phase20.css',
  'js/phase10-expansion.js', 'js/phase10-ui.js', 'css/themes/phase10.css',
  'marsad.html', 'css/marsad.css', 'js/marsad.js', 'js/marsad-config.js',
  'moon.html', 'css/moon.css', 'fonts/cairo.woff2', 'js/moon.js', 'js/moon-art.js', 'js/moon-engine.mjs', 'js/moon-room.mjs', 'js/moon-proof.mjs', 'js/moon-fx.js',
  'gold.html', 'css/gold.css', 'js/gold.js', 'js/gold-art.js', 'js/gold-engine.mjs', 'js/gold-room.mjs', 'js/gold-pilot.mjs', 'js/verified-match.mjs', 'js/verified-lobby.mjs',
  'index.html', 'offline.html', 'install.html', 'leaderboard.html', 'huroof.html',
  'suggestions.html', 'js/suggestions.js', 'trivia-start.html',
  'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest',
  'css/pwa.css', 'css/gamiez-auth.css', 'css/platform-base.css',
  'css/themes/huroof.css', 'css/themes/eqlib7.css',
  'js/pwa.js', 'js/gamiez-auth.js', 'js/game-room-bridge.js',
  'js/firebase-config.js', 'js/firebase-helpers.js', 'js/firebase-core.js',
  'js/firebase-realtime-engine.js'
].map(path => new URL(path, base).href);

const onlineGames = ['aila', 'atrash', 'dmaghna-wahda', 'domino', 'eqlib7',
  'kelma', 'khalia', 'liarsbar', 'muamara', 'phase10', 'village']
  .map(game => new URL(game + '.html', base).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(
    assets.map(url => new Request(url, {credentials:'omit', cache:'reload', redirect:'error'}))
  )).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('authorization') || req.headers.has('range')) return;
  const url = req.url === base ? new URL('index.html', base).href : req.url;
  // Exact absolute URLs exclude query strings, auth callbacks, SDKs and database traffic.
  const onlineOnly = req.mode === 'navigate' && onlineGames.includes(url);
  if (!onlineOnly && !assets.includes(url)) return;
  event.respondWith(fetch(req).catch(async () => {
    if (onlineOnly) return caches.match('offline.html', {cacheName: version});
    return (await caches.match(url, {cacheName: version})) || Response.error();
  }));
});
