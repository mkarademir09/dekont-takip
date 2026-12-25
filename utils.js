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
