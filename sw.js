/* ============================================================
   VIERNES MOBIL — Service Worker PWA v5
   - Network-First para HTML/CSS/JS (siempre actualizado, nunca mezcla versiones)
   - Cache-First para avatares e íconos (rápido y offline)
   ============================================================ */
const CACHE_NAME = 'viernes-mobil-v16';

const STATIC_ASSETS = [
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './avatares/09_Holograma_Particulas_Luz.jpg',
  './avatares/08_Anime_SciFi_Esmeralda.jpg',
  './avatares/10_Obsidiana_Cibernetica_Neon.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  const isMedia = /\.(?:jpg|jpeg|png|webp|ico|svg)$/i.test(url.pathname);

  if (isMedia) {
    // Imágenes pesadas: Cache-First
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return resp;
        });
      })
    );
    return;
  }

  // HTML, CSS, JS, manifest: Network-First con fallback a caché si estás offline
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((resp) => {
        if (resp && resp.status === 200) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
