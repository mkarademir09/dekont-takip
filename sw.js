const CACHE_NAME = "dekont-takip-pwa-v10";
const SHARE_CACHE = "dekont-share-target-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"]).catch(() => {})
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== SHARE_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Intercept Android Web Share Target (WhatsApp / Dosyalar / Galeri -> Paylaş -> Dekont Takip)
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (event.request.method === "POST" && url.pathname.endsWith("/share-target")) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const collected = [];
          for (const [, value] of formData.entries()) {
            if (value && typeof value === "object" && typeof value.arrayBuffer === "function") {
              collected.push(value);
            }
          }

          if (collected.length > 0) {
            const cache = await caches.open(SHARE_CACHE);
            const oldKeys = await cache.keys();
            await Promise.all(oldKeys.map((k) => cache.delete(k)));

            const meta = [];
            for (let i = 0; i < collected.length; i++) {
              const f = collected[i];
              const key = `./__shared_file_${i}`;
              const buf = await f.arrayBuffer();
              const fname = f.name || (f.type && f.type.includes("pdf") ? `dekont_${i + 1}.pdf` : `dekont_${i + 1}.jpg`);
              const ftype = f.type || (fname.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
              await cache.put(
                key,
                new Response(buf, {
                  headers: {
                    "Content-Type": ftype,
                    "X-Shared-Filename": encodeURIComponent(fname),
                  },
                })
              );
              meta.push({ key, name: fname, type: ftype });
            }
            await cache.put(
              "./__shared_meta",
              new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } })
            );
            return Response.redirect("./index.html?shared=1", 303);
          }
        } catch (err) {
          console.error("Share target error:", err);
        }
        return Response.redirect("./index.html?shared=err", 303);
      })()
    );
    return;
  }

  if (event.request.method !== "GET") return;

  // Serve cached shared metadata & files cleanly to the app
  if (url.pathname.endsWith("/__shared_meta")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHARE_CACHE);
        const match = await cache.match("./__shared_meta");
        return match || new Response("[]", { headers: { "Content-Type": "application/json" } });
      })()
    );
    return;
  }

  if (url.pathname.includes("/__shared_file_")) {
    const fileKey = "./" + url.pathname.split("/").pop();
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHARE_CACHE);
        const match = await cache.match(fileKey);
        return match || new Response("Not Found", { status: 404 });
      })()
    );
    return;
  }

  // Network-first for API & app files so updates arrive immediately
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});

// Real Web Push notifications (rings & drops down even when app/browser is closed!)
self.addEventListener("push", (event) => {
  let data = { title: "Dekont Takip Pro", body: "Yeni bildiriminiz var.", url: "./", tag: "dekont-push" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        data = { ...data, ...parsed };
      }
    }
  } catch (_) {
    try {
      const txt = event.data?.text();
      if (txt) data.body = txt;
    } catch (_) {}
  }

  event.waitUntil(
    self.registration.showNotification(data.title || "Dekont Takip Pro", {
      body: data.body || "",
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      vibrate: [220, 100, 220],
      renotify: true,
      tag: data.tag || "dekont-push",
      data: { url: data.url || "./" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "./";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ("focus" in client) {
          client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
