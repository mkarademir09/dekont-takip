const SHARE_CACHE = "dekont-share-target-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Intercept Android PWA Share Target POST (WhatsApp -> Share -> Dekont Takip)
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.pathname.endsWith("/share-target")) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const files = formData.getAll("receipt");
          const cache = await caches.open(SHARE_CACHE);
          const oldKeys = await cache.keys();
          await Promise.all(oldKeys.map((k) => cache.delete(k)));

          const meta = [];
          for (let i = 0; i < files.length; i++) {
            const f = files[i];
            if (f && typeof f.arrayBuffer === "function") {
              const key = `/__shared_file_${i}`;
              const buf = await f.arrayBuffer();
              await cache.put(
                key,
                new Response(buf, {
                  headers: {
                    "Content-Type": f.type || "application/octet-stream",
                    "X-File-Name": encodeURIComponent(f.name || `dekont_${i + 1}.pdf`),
                  },
                })
              );
              meta.push({ key, name: f.name || `dekont_${i + 1}.pdf`, type: f.type || "application/octet-stream" });
            }
          }
          await cache.put("/__shared_meta", new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
        } catch (err) {
          console.error("Share target error:", err);
        }
        const base = url.pathname.replace(/\/share-target$/, "/");
        return Response.redirect(`${url.origin}${base}?shared=1`, 303);
      })()
    );
  }
});
