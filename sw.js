/* ============================================================
   VIERNES MOBIL — Service Worker PWA (Offline + Actualización)
   ============================================================ */
const CACHE_NAME = 'viernes-mobil-v3';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/mobile.css',
  './js/state.js',
  './js/theme.js',
  './js/voice.js',
  './js/avatar.js',
  './js/realtime.js',
  './js/gemini.js',
  './js/boletas.js',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './avatares/09_Holograma_Particulas_Luz.jpg',
  './avatares/08_Anime_SciFi_Esmeralda.jpg',
  './avatares/10_Obsidiana_Cibernetica_Neon.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // No cachear APIs externas ni peticiones a otros orígenes
  if (url.origin !== self.location.origin) {
    return;
  }

  // Estrategia stale-while-revalidate para carga instantánea y actualización automática
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200 && resp.type === 'basic') {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return resp;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
