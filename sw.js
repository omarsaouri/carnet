// Garde l'application (jamais les tickets ni le jeton) pour l'ouvrir hors ligne.
// Réseau d'abord, copie gardée si le réseau ne répond pas en 4 s. Juste après une mise en ligne sur un réseau lent,
// une ouverture peut mélanger deux versions ; la suivante est bonne.
const CACHE = "carnet";
const FICHIERS = ["./", "style.css", "app.js", "hub.js", "ticket.js", "regles.js", "manifest.webmanifest",
  "polices/atkinson.woff2", "icones/180.png", "icones/192.png", "icones/512.png"];

self.addEventListener("install", (e) => e.waitUntil(
  caches.open(CACHE).then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const garde = await cache.match(request, { ignoreSearch: true });
    try {
      const r = await fetch(request, { cache: "no-cache", ...(garde && { signal: AbortSignal.timeout(4000) }) });
      if (r.ok) await cache.put(request, r.clone());
      return r.ok || !garde ? r : garde;
    } catch (erreur) {
      if (garde) return garde;
      throw erreur;
    }
  })());
});
