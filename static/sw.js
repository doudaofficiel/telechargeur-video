// Service worker de VidéoFacile : rend le site installable comme une application.
// Il ne touche JAMAIS aux publicités, aux téléchargements (/api/) ni aux autres sites.
const CACHE = "vf-v1";
const SHELL = ["/", "/static/style.css", "/static/app.js", "/static/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Tout le reste passe directement par Internet, sans intervention.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/pub/")) return;
  if (req.mode !== "navigate" && !url.pathname.startsWith("/static/")) return;

  // Réseau d'abord (toujours la dernière version), copie de secours si pas de connexion.
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("/")))
  );
});
