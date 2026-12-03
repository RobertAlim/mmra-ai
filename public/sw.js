/*
 * MMRA service worker – lets technicians reopen inspection pages without a connection.
 *  - /_next/static/* (versioned build assets): cache first
 *  - /inspections/* pages: network first, falling back to the last copy seen on this device
 * Inspection data itself is kept in IndexedDB by the page, not here. API calls are never cached.
 */
const STATIC = "mmra-static-v1";
const PAGES = "mmra-pages-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => ![STATIC, PAGES].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // Sent by the login page so a shared device does not keep another user's pages.
  if (event.data === "clear-pages") event.waitUntil(caches.delete(PAGES));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  const isInspectionPage = req.mode === "navigate" && /^\/inspections(\/|$)/.test(url.pathname) && !url.pathname.endsWith("/report");
  if (isInspectionPage) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !res.redirected) caches.open(PAGES).then((c) => c.put(url.pathname, res.clone()));
          return res;
        })
        .catch(async () => (await caches.match(url.pathname, { cacheName: PAGES })) || new Response(offlineHtml(), { headers: { "content-type": "text/html; charset=utf-8" } })),
    );
  }
});

function offlineHtml() {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>
<body style="font-family:system-ui;padding:24px;max-width:520px;margin:auto">
<h2>You are offline</h2><p>This inspection has not been opened on this device yet, so it is not available offline.</p>
<p>Inspections you opened before are available offline, and any changes you made are kept on this device until they sync.</p>
<button onclick="location.reload()">Try again</button></body>`;
}
