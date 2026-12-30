// Lets the installed app open without a signal: always tries the network first,
// then falls back to the last page and figures that loaded.
const CACHE = "grid-v3";
const PAGE = "/";
const PATIENCE = 6000;

/** Saves the page together with every file it uses, then drops files from older versions. */
async function savePage(response) {
  const html = await response.clone().text();
  const files = [...new Set([...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]))];
  const cache = await caches.open(CACHE);
  const wanted = [];
  // Vite gives changed files in /assets/ a new name. The rest, such as the manifest, keep theirs, so fetch them again.
  for (const f of files) if (!f.startsWith("/assets/") || !(await cache.match(f))) wanted.push(f);
  await cache.addAll(wanted);
  await cache.put(PAGE, response);
  for (const { url } of await cache.keys()) {
    const { pathname } = new URL(url);
    if (pathname !== PAGE && !pathname.startsWith("/api/") && !files.includes(pathname)) await cache.delete(url);
  }
}

async function networkFirst(event, key, save) {
  const network = fetch(event.request).then((response) => {
    if (response.ok) event.waitUntil(save(response.clone()).catch(console.error));
    return response;
  });
  network.catch(() => {}); // it may fail after we have already answered from the cache
  const cached = await caches.match(key);
  if (!cached) return network;
  const saved = () => {
    const headers = new Headers(cached.headers);
    headers.set("X-Saved-Copy", "1");
    return new Response(cached.body, { status: cached.status, headers });
  };
  const slow = new Promise((resolve) => setTimeout(resolve, PATIENCE));
  const response = await Promise.race([network.catch(() => undefined), slow]);
  return response?.ok ? response : saved();
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(fetch(PAGE, { cache: "no-store" }).then((r) => {
    if (!r.ok) throw new Error(`Page: ${r.status}`);
    return savePage(r);
  }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) {
    const key = url.pathname + url.search;
    event.respondWith(networkFirst(event, key, async (r) => (await caches.open(CACHE)).put(key, r)));
  } else if (event.request.mode === "navigate") {
    if (url.pathname === PAGE) event.respondWith(networkFirst(event, PAGE, savePage));
  } else {
    event.respondWith(caches.match(url.pathname).then((hit) => hit ?? fetch(event.request)));
  }
});
