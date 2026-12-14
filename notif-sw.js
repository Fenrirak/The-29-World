/* Service worker for 29 World™.
   1. Device alerts: lets alerts show on phones (Android Chrome refuses page-created
      notifications; iOS only allows notifications from a Home Screen web app) and
      brings the site to the front when one is tapped.
   2. App shell caching: so pages open fast and still open on flaky school Wi-Fi.
      Only the app's own files and the pinned Firebase SDK files are cached. Firestore,
      Auth and every other network request pass straight through untouched, so no
      student or class data is ever stored by this worker.

   No file list to maintain: install reads the core pages' own <script>/<link> tags
   (so the ?v=hash names always match), and everything else is cached as it is used.
   To wipe every old cache, change CACHE below. */
const CACHE_PREFIX = "t29-shell:" + self.registration.scope + ":";
const CACHE = CACHE_PREFIX + "2";
const OFFLINE_URL = "offline.html";
// Pages (and everything they load) saved at install. Other pages cache the first time they are opened.
// The offline page keeps its palette inline so it can render from this cache without a stylesheet request.
const CORE_PAGES = ["./", "login", "student", "teacher-home", "teacher", "help", OFFLINE_URL,
  "bank", "market", "loan", "transport", "property", "store", "marketplace"];
const NAV_TIMEOUT_MS = 4000;
const UNCACHED_NAV_TIMEOUT_MS = 12000;

self.addEventListener("install", e => {
  e.waitUntil(precache().catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", e => e.waitUntil((async () => {
  try {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(CACHE_PREFIX) && n !== CACHE).map(n => caches.delete(n)));
    // Earlier releases shared this cache across paths. Retire only this installation's entries.
    if (names.includes("t29-cache-v5")) {
      const legacy = await caches.open("t29-cache-v5");
      const current = await caches.open(CACHE);
      const keys = await legacy.keys();
      for (const key of keys.filter(k => k.url.startsWith(self.registration.scope))) {
        if (!(await cachedResponse(current, key))) {
          const response = await legacy.match(key);
          if (canCache(response, key)) await current.put(key, response);
        }
        await legacy.delete(key);
      }
      if (!(await legacy.keys()).length) await caches.delete("t29-cache-v5");
    }
  } catch (err) { /* old caches are harmless */ }
  await self.clients.claim();
})()));

/* ---------------- Install-time precache (never fails the install) ---------------- */
function pageKey(u) {
  const url = new URL(u, self.registration.scope);
  let p = url.pathname;
  if (p.endsWith("/")) p += "index";
  p = p.replace(/\.html$/i, "");
  return url.origin + p;
}
function isSdkUrl(url) {
  return url.origin === "https://www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
}
function inScope(url) {
  return url.origin === self.location.origin && url.href.startsWith(self.registration.scope);
}
function canCache(res, key) {
  if (!res?.ok || res.status === 206 || (res.type !== "basic" && res.type !== "cors")) return false;
  if (res.redirected) {
    const redirected = new URL(res.url);
    if (!inScope(redirected) && !isSdkUrl(redirected)) return false;
  }
  const path = new URL(key.url || key, self.registration.scope).pathname.toLowerCase();
  const type = (res.headers.get("Content-Type") || "").split(";", 1)[0].trim().toLowerCase();
  if (path.endsWith(".js")) return /^(application|text)\/(x-)?(java|ecma)script(1\.[0-5])?$/.test(type);
  if (path.endsWith(".css")) return type === "text/css";
  if (path.endsWith(".html") || !/\.[a-z0-9]+$/.test(path)) return type === "text/html" || type === "application/xhtml+xml";
  if (path.endsWith(".json")) return type === "application/json" || type === "application/manifest+json";
  if (path.endsWith(".woff2")) return type === "font/woff2" || /^(application\/)(x-)?font-woff2?$/.test(type) || type === "application/octet-stream";
  return /\.(png|ico|jpe?g|webp)$/.test(path) && type.startsWith("image/");
}
async function cachedResponse(cache, key, options) {
  const hit = await cache.match(key, options);
  return canCache(hit, key) ? hit : null;
}
async function putOk(cache, key, res) {
  if (canCache(res, key)) await cache.put(key, res.clone());
}
async function precache() {
  const cache = await caches.open(CACHE);
  const assets = new Set();
  const sdk = new Set();
  await Promise.all(CORE_PAGES.map(async page => {
    try {
      const res = await fetch(page, { cache: "no-cache", priority: "low" });
      if (!canCache(res, page)) return;
      const html = await res.clone().text();
      await putOk(cache, pageKey(page), res);
      const re = /(?:src|href)\s*=\s*["']([^"'#]+)["']/gi;
      let m;
      while ((m = re.exec(html))) {
        const ref = m[1];
        if (/^(mailto:|tel:|data:|javascript:)/i.test(ref)) continue;
        let u;
        try { u = new URL(ref, new URL(page, self.registration.scope)); } catch (err) { continue; }
        if (!inScope(u)) continue;
        if (/\.(js|css|json)$/i.test(u.pathname) || u.pathname.endsWith("/icon-512.png")) assets.add(u.href);
      }
    } catch (err) { /* offline during install: runtime caching still works later */ }
  }));
  await Promise.all(Array.from(assets).map(async a => {
    try {
      const url = new URL(a);
      let res = url.searchParams.has("v") ? await cachedResponse(cache, a, { ignoreVary: true }) : null;
      if (!res) {
        res = await fetch(a, { priority: "low" });
        await saveAsset(cache, a, res).catch(() => {});
      }
      if (canCache(res, a) && url.pathname.endsWith("/firebase-init.js")) {
        // Reuse this response when finding the pinned Firebase SDK imports.
        const txt = await res.text();
        (txt.match(/https:\/\/www\.gstatic\.com\/firebasejs\/[^"'`\s]+\.js/g) || []).forEach(u => sdk.add(u));
      }
    } catch (err) { /* cached at runtime instead */ }
  }));
  const seen = new Set();
  async function crawl(urls, depth) {
    const next = new Set();
    await Promise.all(urls.map(async u => {
      if (seen.has(u) || !isSdkUrl(new URL(u))) return;
      seen.add(u);
      try {
        let res = await cachedResponse(cache, u, { ignoreVary: true });
        if (!res) {
          res = await fetch(u, { mode: "cors", priority: "low" });
          await putOk(cache, u, res).catch(() => {});
        }
        if (!canCache(res, u)) return;
        if (depth < 2) {
          const txt = await res.text();
          const re = /["'](\.{1,2}\/[^"']+\.js|https:\/\/www\.gstatic\.com\/firebasejs\/[^"']+\.js)["']/g;
          let m;
          while ((m = re.exec(txt))) { try { next.add(new URL(m[1], u).href); } catch (err) { /* skip */ } }
        }
      } catch (err) { /* cached at runtime instead */ }
    }));
    if (next.size) await crawl(Array.from(next), depth + 1);
  }
  await crawl(Array.from(sdk), 0);
}

/* ---------------- Fetch strategies ---------------- */
async function cacheFirst(e, req) {
  const cache = await caches.open(CACHE).catch(() => null);
  if (!cache) return fetch(req);
  const hit = await cachedResponse(cache, req, { ignoreVary: true }).catch(() => null);
  if (hit) return hit;
  const res = await fetch(req);
  if (canCache(res, req)) {
    // Let the browser use the network response while the worker saves its copy.
    e.waitUntil(saveAsset(cache, req, res).catch(() => {}));
  }
  return res;
}
async function saveAsset(cache, req, res) {
  if (!canCache(res, req)) return;
  await cache.put(req, res.clone());
  const url = new URL(req.url || req);
  if (url.origin !== self.location.origin || !url.searchParams.has("v")) return;
  // A cached page can still use the previous revision during an update.
  const keys = await cache.keys(req, { ignoreSearch: true, ignoreVary: true });
  const versions = [...new Set(keys.map(key => key.url).filter(key => new URL(key).searchParams.has("v")))];
  await Promise.all(versions.slice(0, -2).map(key => cache.delete(key, { ignoreVary: true })));
}
async function staleWhileRevalidate(e, req) {
  const cache = await caches.open(CACHE).catch(() => null);
  if (!cache) return fetch(req);
  const hit = await cachedResponse(cache, req, { ignoreVary: true }).catch(() => null);
  const update = fetch(req).then(res => {
    e.waitUntil(putOk(cache, req, res).catch(() => {}));
    return res;
  });
  if (hit) { e.waitUntil(update.catch(() => {})); return hit; }
  return update;
}
function offlineResponse() {
  // CacheStorage can be unavailable, including on a worker's first run.
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
    <title>You're offline | 29 World™</title></head><body><main>
    <h1>You're offline</h1><p>Reconnect to the internet to open 29 World™.</p><a href="">Try again</a>
    </main><script>addEventListener('online', () => location.reload(), {once:true});</script></body></html>`,
  { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
function pageFirstNetwork(e) {
  const req = e.request;
  const key = pageKey(req.url);
  const net = fetch(req);
  const cache = caches.open(CACHE).catch(() => null);
  const cached = cache.then(store => store && cachedResponse(store, key)).catch(() => null);
  let offlineCopy;
  const offlinePage = cache.then(store => store && cachedResponse(store, pageKey(OFFLINE_URL))).catch(() => null)
    .then(hit => { offlineCopy = hit; return hit; });
  // Keep the worker alive to refresh the saved copy even after serving it.
  e.waitUntil(net.then(async res => {
    if (!canCache(res, key)) return;
    const copy = res.clone();
    await (await cache)?.put(key, copy);
  }).catch(() => {}));

  const response = net.then(async res => res.status >= 500 ? (await cached) || res : res, async () => {
    const hit = await cached;
    if (hit) return hit;
    return (await offlinePage) || offlineResponse();
  });
  // Have a saved copy: use the network if it answers quickly, otherwise the saved copy.
  let cachedTimer, offlineTimer;
  return Promise.race([
    response,
    new Promise(resolve => {
      cachedTimer = setTimeout(() => resolve(cached.then(hit => hit || response)), NAV_TIMEOUT_MS);
    }),
    new Promise(resolve => {
      offlineTimer = setTimeout(() => resolve(offlineCopy || offlineResponse()), UNCACHED_NAV_TIMEOUT_MS);
    })
  ]).finally(() => { clearTimeout(cachedTimer); clearTimeout(offlineTimer); });
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const isSdk = isSdkUrl(url);
  if (!isSdk && !inScope(url)) return;
  if (sameOrigin && /\/notif-sw\.js$/.test(url.pathname)) return;
  if (req.mode === "navigate") {
    if (url.pathname.endsWith("/") || /\.html$/i.test(url.pathname) || !/\.[a-z0-9]+$/i.test(url.pathname)) {
      e.respondWith(pageFirstNetwork(e));
    }
    return;
  }
  if (!isSdk && !/\.(?:js|css|json|woff2|png|ico|jpg|jpeg|webp)$/i.test(url.pathname)) return;
  if (isSdk || url.searchParams.has("v")) { e.respondWith(cacheFirst(e, req)); return; }
  e.respondWith(staleWhileRevalidate(e, req));
});

/* ---------------- Device alerts ---------------- */
self.addEventListener("notificationclick", e => {
  e.notification.close();
  let url = self.registration.scope;
  try {
    const target = new URL(e.notification.data?.url || ".", self.registration.scope);
    if (target.href.startsWith(self.registration.scope)) url = target.href;
  } catch { /* open the site home */ }
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = all.find(client => client.url === url) || all.find(client => client.url.startsWith(self.registration.scope));
    if (open) {
      await open.focus();
      if (e.notification.data?.url && open.url !== url && "navigate" in open) { try { await open.navigate(url); } catch (err) { /* stay where they are */ } }
    } else {
      await self.clients.openWindow(url || self.registration.scope);
    }
  })());
});
