/* WATAQUIZ service worker: app shell offline + cache de estáticos versionado. */
const VERSION =
  new URL(self.location.href).searchParams.get("v") || "dev";
const CACHE_PREFIX = "wataquiz-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${VERSION}`;
const MAX_RUNTIME_ENTRIES = 80;

const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

const CACHEABLE_PATH_PREFIXES = ["/assets/", "/icons/"];

function isCacheablePath(pathname) {
  if (pathname === "/manifest.webmanifest") return true;
  return CACHEABLE_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isCacheableResponse(response) {
  return Boolean(response) && response.ok && response.status === 200;
}

async function trimRuntimeCache(cache) {
  const keys = await cache.keys();
  const overflow = keys.length - MAX_RUNTIME_ENTRIES;
  if (overflow <= 0) return;
  await Promise.all(keys.slice(0, overflow).map((key) => cache.delete(key)));
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      try {
        const response = await fetch(new Request(url, { cache: "reload" }));
        if (isCacheableResponse(response)) {
          await cache.put(url, response);
        }
      } catch {
        /* Un recurso faltante no debe impedir la instalación del SW. */
      }
    })
  );
}

async function handleNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (isCacheableResponse(response)) {
      await cache.put("/index.html", response.clone());
    }
    return response;
  } catch {
    const cached =
      (await cache.match("/index.html")) || (await cache.match("/"));
    if (cached) return cached;
    return new Response(
      "<!doctype html><html lang=\"es\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>WATAQUIZ</title><body style=\"margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#070b16;color:#f1f5f9;font-family:system-ui,sans-serif;text-align:center;padding:24px\"><div><h1>WATAQUIZ</h1><p>Necesitás conexión a internet para jugar. Recargá cuando vuelva la señal.</p></div></body></html>",
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }
    );
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  let cached = await cache.match(request);
  if (!cached) {
    const shell = await caches.open(SHELL_CACHE);
    cached = await shell.match(request);
  }
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    await cache.put(request, response.clone());
    await trimRuntimeCache(cache);
  }
  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              key.startsWith(CACHE_PREFIX) &&
              key !== SHELL_CACHE &&
              key !== RUNTIME_CACHE
          )
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/socket.io")) return;
  if (url.pathname === "/sw.js") return;
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isCacheablePath(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
});
