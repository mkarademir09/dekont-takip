export const STATUS_MAP = {
  BEKLIYOR: { label: "Bekliyor", icon: "⏳" },
  KONTROL: { label: "Kontrol Ediliyor", icon: "🔎" },
  EKSIK: { label: "Eksik", icon: "⚠️" },
  ONAYLANDI: { label: "Onaylandı", icon: "✅" },
  RET: { label: "Ret Edildi", icon: "❌" },
};

export const ROLE_LABELS = {
  SUPER_ADMIN: "Süper Yönetici",
  IDARE: "Okul İdaresi",
  OGRETMEN: "Koordinatör Öğretmen",
  ISLETME: "İşletme",
};

export function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatTL(amount) {
  const n = Number(amount || 0);
  return n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₺";
}

export function formatBytes(bytes) {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDate(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("tr-TR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "";
  }
}

export function statusBadge(status) {
  const info = STATUS_MAP[status] || { label: status, icon: "•" };
  return `<span class="badge badge-${esc(status)}">${info.icon} ${esc(info.label)}</span>`;
}

export function toast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    el.style.transition = "all 0.2s";
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

export function openModal(html, { wide = false, locked = false } = {}) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop">
      <div class="modal-box ${wide ? "modal-wide" : ""}">
        ${html}
      </div>
    </div>
  `;
  const backdrop = document.getElementById("active-modal-backdrop");
  if (!locked) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
  }
  return root.querySelector(".modal-box");
}

export function closeModal() {
  const root = document.getElementById("modal-root");
  if (root) root.innerHTML = "";
}

export function buildWhatsAppUrl(record, note, template) {
  const rawTpl =
    template ||
    "Sayın ilgili, {ogrenci} ({isletme}) öğrencimizin {ay} ayı ({ucret} TL) dekontu hakkında bilgilendirme: {not}";
  const text = rawTpl
    .replaceAll("{ogrenci}", record.student_name || "")
    .replaceAll("{isletme}", record.business_name || "")
    .replaceAll("{ay}", record.month || "")
    .replaceAll("{ucret}", Number(record.expected_amount || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2 }))
    .replaceAll("{not}", note || record.admin_note || "Lütfen eksik/hatalı dekontu kontrol ediniz.");

  const phone = (record.business_phone || record.teacher_phone || "").replace(/\D/g, "");
  let intl = phone;
  if (intl.startsWith("0") && intl.length === 11) intl = "9" + intl;
  else if (intl.length === 10) intl = "90" + intl;

  return intl
    ? `https://wa.me/${intl}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

// Reads files shared from Android WhatsApp -> Share -> Dekont Takip PWA
export async function consumeSharedFilesFromCache() {
  const out = [];
  // Method 1: Fetch via Service Worker endpoints (most reliable on Android Chrome)
  try {
    const metaResp = await fetch("./__shared_meta", { cache: "no-store" });
    if (metaResp.ok) {
      const meta = await metaResp.json();
      if (Array.isArray(meta) && meta.length > 0) {
        for (const item of meta) {
          const fResp = await fetch(item.key, { cache: "no-store" });
          if (fResp.ok) {
            const blob = await fResp.blob();
            out.push(new File([blob], item.name, { type: item.type || blob.type || "application/pdf" }));
          }
        }
      }
    }
  } catch (_) {}

  // Method 2: Direct CacheStorage fallback
  if (out.length === 0 && "caches" in window) {
    try {
      const cache = await caches.open("dekont-share-target-v1");
      const metaResp = (await cache.match("./__shared_meta")) || (await cache.match("/__shared_meta"));
      if (metaResp) {
        const meta = await metaResp.json();
        for (const item of meta) {
          const fResp = (await cache.match(item.key)) || (await cache.match(item.key.replace(/^\./, "")));
          if (fResp) {
            const blob = await fResp.blob();
            out.push(new File([blob], item.name, { type: item.type || blob.type || "application/pdf" }));
          }
        }
      }
    } catch (_) {}
  }

  // Clear share cache once consumed
  if (out.length > 0 && "caches" in window) {
    try {
      const cache = await caches.open("dekont-share-target-v1");
      const keys = await cache.keys();
      await Promise.all(keys.map((k) => cache.delete(k)));
    } catch (_) {}
  }
  return out;
}

// ============ WEB PUSH & NOTIFICATION HELPERS ============
export function isPushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const out = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) out[i] = rawData.charCodeAt(i);
  return out;
}

export async function getPushSubscriptionState() {
  if (!isPushSupported()) return { supported: false, permission: "unsupported", subscribed: false };
  const permission = Notification.permission;
  if (permission !== "granted") return { supported: true, permission, subscribed: false };
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return { supported: true, permission, subscribed: Boolean(sub) };
  } catch (_) {
    return { supported: true, permission, subscribed: false };
  }
}

export async function subscribeDeviceToPush(apiFetchFn) {
  if (!isPushSupported()) {
    throw new Error("Bu tarayıcı anlık telefon bildirimlerini desteklemiyor. (iPhone'da önce 'Ana Ekrana Ekle' yapıp oradan açın.)");
  }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error("Bildirim izni verilmedi. Tarayıcı/telefon ayarlarından bu site için bildirimlere izin verin.");
  }
  const reg = await navigator.serviceWorker.ready;
  const { public_key } = await apiFetchFn("/api/v1/push/vapid-public-key");
  const appServerKey = urlBase64ToUint8Array(public_key);

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey,
    });
  }
  const subJson = sub.toJSON();
  await apiFetchFn("/api/v1/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      endpoint: subJson.endpoint,
      keys: subJson.keys,
    }),
  });
  return subJson;
}

export async function showLocalNotificationViaSW(title, body) {
  try {
    if ("Notification" in window && Notification.permission === "granted" && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, {
        body,
        icon: "./icon-192.png",
        badge: "./icon-192.png",
        vibrate: [200, 100, 200],
      });
    }
  } catch (_) {}
}

export function playNotificationChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.24);
    });
  } catch (_) {}
}

export function promptMgmtPin({ title = "🔐 Yönetim Şifresi", subtitle = "Devam etmek için yönetim şifresini girin.", apiFetchFn }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(val);
    };

    const box = openModal(
      `
        <div class="card-header">
          <div class="card-title">${esc(title)}</div>
          <button type="button" class="btn btn-ghost btn-sm" id="pin-close">✕</button>
        </div>
        <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px; line-height:1.5;">${esc(subtitle)}</p>
        <form id="pin-verify-form">
          <div class="form-group">
            <label class="form-label">Yönetim Şifresi (PIN)</label>
            <input
              class="input"
              type="password"
              inputmode="numeric"
              pattern="[0-9]*"
              autocomplete="one-time-code"
              name="pin"
              id="pin-input"
              placeholder="••••"
              required
              style="text-align:center; font-size:22px; font-weight:800; letter-spacing:8px; padding:12px;"
            />
          </div>
          <div id="pin-err" style="display:none; color:#b91c1c; background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:8px 10px; font-size:12.5px; font-weight:700; margin-bottom:12px;"></div>
          <div style="display:flex; gap:8px; justify-content:flex-end;">
            <button type="button" class="btn btn-outline" id="pin-cancel">Vazgeç</button>
            <button type="submit" class="btn btn-primary" id="pin-submit" style="flex:1;">🔓 Doğrula & Devam Et</button>
          </div>
        </form>
      `,
      { locked: true }
    );

    const inp = box.querySelector("#pin-input");
    const errEl = box.querySelector("#pin-err");
    const btn = box.querySelector("#pin-submit");
    setTimeout(() => inp?.focus(), 40);

    box.querySelector("#pin-close").onclick = () => finish(null);
    box.querySelector("#pin-cancel").onclick = () => finish(null);

    box.querySelector("#pin-verify-form").onsubmit = async (e) => {
      e.preventDefault();
      const pin = (inp.value || "").trim();
      if (!pin) return;
      btn.disabled = true;
      btn.textContent = "Doğrulanıyor...";
      errEl.style.display = "none";
      try {
        await apiFetchFn("/api/v1/admin/verify-mgmt-pin", {
          method: "POST",
          body: JSON.stringify({ pin }),
        });
        finish(pin);
      } catch (err) {
        errEl.textContent = `❌ ${err.message || "Şifre hatalı!"}`;
        errEl.style.display = "block";
        inp.value = "";
        inp.focus();
        btn.disabled = false;
        btn.textContent = "🔓 Doğrula & Devam Et";
      }
    };
  });
}
