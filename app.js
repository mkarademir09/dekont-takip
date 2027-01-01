import { apiFetch, clearCaches, getToken, invalidateRecordCache, setToken } from "./api.js";
import { renderDashboard } from "./dashboard.js";
import { renderLogin } from "./login.js";
import { renderManagement } from "./management.js";
import { renderPortal } from "./portal.js";
import { createReviewController } from "./review.js";
import { verifyPdfFileInBrowser } from "./pdf_verify_browser.js";
import { closeModal, consumeSharedFilesFromCache, esc, formatBytes, formatTL, openModal, promptMgmtPin, statusBadge, toast } from "./utils.js";

const appRoot = document.getElementById("app");

let currentUser = null;
let activeSection = "DASHBOARD"; // DASHBOARD | KONTROL | EKSIK | BEKLIYOR | ONAYLANDI | RET | ALL | MANAGEMENT
let pendingMgmtTab = "excel";
let pendingSharedFiles = [];
let selectedMonth = "ALL";
let selectedPeriodId = null; // number | "ALL" | null (defaults to active period)
let activePeriodId = null;
let periodsList = [];
let counts = { BEKLIYOR: 0, KONTROL: 0, EKSIK: 0, ONAYLANDI: 0, RET: 0, ALL: 0 };
let filters = { months: [], teachers: [], businesses: [] };
let activeReviewCtrl = null;

// Capture Android/Chrome PWA install prompt globally
window.__deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  window.__deferredInstallPrompt = e;
});

// Register PWA Service Worker (enables Android Install & WhatsApp Share Target)
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

window.addEventListener("dekont:unauthorized", () => {
  currentUser = null;
  activeReviewCtrl = null;
  showLogin();
});

window.addEventListener("keydown", (e) => {
  if (activeReviewCtrl) activeReviewCtrl.handleKeydown(e);
});

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const driveConnectedFlag = params.get("drive_connected");
  const driveError = params.get("drive_error");
  const sharedFlag = params.get("shared");
  if (driveConnectedFlag || driveError || sharedFlag) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  // Always check if Android Share Target delivered receipt file(s)
  const sharedNow = await consumeSharedFilesFromCache();
  if (sharedNow.length > 0) {
    pendingSharedFiles = sharedNow;
  } else if (sharedFlag === "err") {
    toast("Paylaşılan dosya alınamadı, lütfen tekrar deneyin.", "warning");
  }

  if (!getToken()) {
    if (pendingSharedFiles.length > 0) {
      toast(`📲 ${pendingSharedFiles.length} paylaşılan dekont hazır! Göndermek için giriş yapın.`, "info");
    }
    showLogin();
    return;
  }
  try {
    currentUser = await apiFetch("/api/v1/auth/me");
    if (driveConnectedFlag === "1") {
      toast("☁️ Google Drive başarıyla bağlandı ve 4 klasörünüz oluşturuldu!", "success");
      pendingMgmtTab = "drive";
      mountAuthenticatedApp("MANAGEMENT");
      return;
    }
    if (driveError) {
      toast(`Google Drive bağlantısı tamamlanamadı: ${driveError}`, "warning");
      pendingMgmtTab = "drive";
      mountAuthenticatedApp("MANAGEMENT");
      return;
    }
    mountAuthenticatedApp();
  } catch (_) {
    setToken("");
    showLogin();
  }
}

function showLogin() {
  activeReviewCtrl = null;
  renderLogin(appRoot, {
    onLoginSuccess: (user) => {
      currentUser = user;
      mountAuthenticatedApp();
    },
  });
}

function logout() {
  if (!confirm("Oturumu kapatıp çıkış yapmak istediğinize emin misiniz?")) return;
  setToken("");
  clearCaches();
  currentUser = null;
  activeReviewCtrl = null;
  toast("Çıkış yapıldı", "info");
  showLogin();
}

function openPasswordModal({ forced = false, onDone = null } = {}) {
  const box = openModal(
    `
      <div class="card-header">
        <div class="card-title">${forced ? "🔐 İlk Giriş — Yeni Şifrenizi Belirleyin" : "🔑 Şifre Değiştir"}</div>
        ${forced ? "" : `<button class="btn btn-ghost btn-sm" id="pw-close">✕</button>`}
      </div>
      <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px;">
        ${
          forced
            ? `Hoş geldiniz <strong>${esc(currentUser?.full_name || "")}</strong>! Başlangıç şifresiyle giriş yaptınız. Devam etmek için lütfen kendinize özel yeni bir şifre belirleyin (en az 4 karakter, <code>123456</code> dışında).`
            : `Hesabınızın (<strong>${esc(currentUser?.username || "")}</strong>) şifresini güncelleyebilirsiniz.`
        }
      </p>
      <form id="pw-change-form">
        ${
          forced
            ? ""
            : `<div class="form-group">
                <label class="form-label">Mevcut Şifre</label>
                <input class="input" type="password" inputmode="numeric" name="current_password" required autocomplete="current-password" />
              </div>`
        }
        <div class="form-group">
          <label class="form-label">Yeni Şifre</label>
          <input class="input" type="password" inputmode="numeric" name="new_password" required minlength="4" placeholder="En az 4 karakter (rakam)" autocomplete="new-password" />
        </div>
        <div class="form-group">
          <label class="form-label">Yeni Şifre (Tekrar)</label>
          <input class="input" type="password" inputmode="numeric" name="new_password2" required minlength="4" placeholder="Yeni şifreyi tekrar yazın" autocomplete="new-password" />
        </div>
        <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:14px;">
          ${forced ? `<button type="button" class="btn btn-outline" id="pw-logout">🚪 Çıkış Yap</button>` : ""}
          <button type="submit" class="btn btn-primary" style="flex:1;">💾 Yeni Şifreyi Kaydet</button>
        </div>
      </form>
    `,
    { locked: forced }
  );

  box.querySelector("#pw-close")?.addEventListener("click", closeModal);
  box.querySelector("#pw-logout")?.addEventListener("click", () => {
    closeModal();
    setToken("");
    clearCaches();
    currentUser = null;
    activeReviewCtrl = null;
    showLogin();
  });

  box.querySelector("#pw-change-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const p1 = f.new_password.value.trim();
    const p2 = f.new_password2.value.trim();
    if (p1.length < 4) { toast("Yeni şifre en az 4 karakter olmalıdır.", "warning"); return; }
    if (p1 !== p2) { toast("Girdiğiniz iki şifre birbiriyle eşleşmiyor!", "error"); return; }
    if (forced && p1 === "123456") { toast("Lütfen 123456 dışında kendinize özel bir şifre seçin.", "warning"); return; }

    const btn = f.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Kaydediliyor...";
    try {
      const payload = { new_password: p1 };
      if (!forced) payload.current_password = f.current_password.value;
      const res = await apiFetch("/api/v1/auth/change-password", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (res.user) currentUser = res.user;
      else if (currentUser) currentUser.must_change_password = false;
      closeModal();
      toast("✅ Şifreniz başarıyla güncellendi!", "success");
      if (onDone) onDone();
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
      btn.textContent = "💾 Yeni Şifreyi Kaydet";
    }
  };
}

function mountAuthenticatedApp(initialSection = "DASHBOARD") {
  if (currentUser?.must_change_password) {
    appRoot.innerHTML = `<div style="min-height:100vh; background:var(--bg);"></div>`;
    openPasswordModal({
      forced: true,
      onDone: () => mountAuthenticatedApp(initialSection),
    });
    return;
  }
  if (currentUser.role === "IDARE" || currentUser.role === "SUPER_ADMIN") {
    activeSection = initialSection;
    renderAdminShell();
    if (pendingSharedFiles.length > 0) {
      openSharedAssignModal(pendingSharedFiles);
    }
  } else {
    renderPortal(appRoot, {
      user: currentUser,
      initialSharedFiles: pendingSharedFiles,
      onSharedConsumed: () => { pendingSharedFiles = []; },
      onChangePassword: () => openPasswordModal({ forced: false }),
      onLogout: logout,
    });
    if (pendingSharedFiles.length > 0) {
      openSharedAssignModal(pendingSharedFiles);
    }
  }
}

async function openSharedAssignModal(filesList) {
  if (!filesList || filesList.length === 0) return;
  const box = openModal(`<div class="empty-state">📲 Paylaşılan dekont hazırlanıyor...</div>`, { wide: true });

  let allRecords = [];
  let filtersData = { months: [], teachers: [], businesses: [] };
  let q = "";
  let fTeacher = "ALL";
  let fBiz = "ALL";
  let fMonth = "ALL";
  let onlyPending = true;
  let uploading = false;

  try {
    const data = await apiFetch("/api/v1/records/");
    allRecords = data.records || [];
    filtersData = data.filters || filtersData;
  } catch (err) {
    toast(err.message, "error");
    closeModal();
    return;
  }

  // Preview thumbnail if first file is image
  let previewHtml = "";
  const first = filesList[0];
  let objUrl = "";
  if (first && (first.type || "").startsWith("image/")) {
    objUrl = URL.createObjectURL(first);
    previewHtml = `<img src="${objUrl}" alt="" style="width:54px; height:54px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" />`;
  } else {
    previewHtml = `<div style="width:54px; height:54px; border-radius:8px; background:#fee2e2; color:#b91c1c; display:flex; align-items:center; justify-content:center; font-size:24px;">📄</div>`;
  }

  const cleanup = () => {
    if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (_) {} }
    closeModal();
  };

  function matchedRecords() {
    const needle = q.trim().toLowerCase();
    return allRecords.filter((r) => {
      if (onlyPending && r.status === "ONAYLANDI") return false;
      if (fMonth !== "ALL" && r.month !== fMonth) return false;
      if (fTeacher !== "ALL" && r.teacher_name !== fTeacher) return false;
      if (fBiz !== "ALL" && r.business_name !== fBiz) return false;
      if (!needle) return true;
      return (
        (r.student_name || "").toLowerCase().includes(needle) ||
        (r.business_name || "").toLowerCase().includes(needle) ||
        (r.teacher_name || "").toLowerCase().includes(needle)
      );
    });
  }

  async function sendToRecord(rec) {
    if (uploading) return;
    uploading = true;
    draw();
    try {
      const fd = new FormData();
      const verifications = [];
      for (const f of filesList) {
        fd.append("files", f);
        if ((f.type || "").includes("pdf") || (f.name || "").toLowerCase().endsWith(".pdf")) {
          const v = await verifyPdfFileInBrowser(f, {
            studentName: rec.student_name,
            businessName: rec.business_name,
            monthStr: rec.month,
            expectedAmount: rec.expected_amount,
            payDayStart: currentUser.school?.pay_day_start || 1,
            payDayEnd: currentUser.school?.pay_day_end || 8,
          });
          verifications.push(v);
        } else {
          verifications.push(null);
        }
      }
      fd.append("verifications", JSON.stringify(verifications));
      const res = await apiFetch(`/api/v1/files/upload/${rec.id}`, { method: "POST", body: fd });
      invalidateRecordCache(rec.id);
      pendingSharedFiles = [];
      if (res.auto_approved) {
        toast(`⚡ ${rec.student_name}: 4/4 doğrulandı ve ANINDA ONAYLANDI!`, "success");
      } else {
        toast(`✅ ${rec.student_name} için dekont başarıyla Drive'a yüklendi!`, "success");
      }
      cleanup();
      if (currentUser.role === "IDARE" || currentUser.role === "SUPER_ADMIN") {
        clearCaches();
        loadActiveSection();
      } else {
        mountAuthenticatedApp();
      }
    } catch (err) {
      uploading = false;
      toast(err.message, "error");
      draw();
    }
  }

  function draw() {
    const list = matchedRecords();
    const isAdmin = currentUser.role === "IDARE" || currentUser.role === "SUPER_ADMIN";
    const mOpts = [`<option value="ALL">Tüm Aylar</option>`].concat((filtersData.months || []).map((m) => `<option value="${esc(m)}" ${m === fMonth ? "selected" : ""}>${esc(m)}</option>`)).join("");
    const tOpts = [`<option value="ALL">Tüm Öğretmenler</option>`].concat((filtersData.teachers || []).map((t) => `<option value="${esc(t)}" ${t === fTeacher ? "selected" : ""}>${esc(t)}</option>`)).join("");
    const bOpts = [`<option value="ALL">Tüm İşletmeler</option>`].concat((filtersData.businesses || []).map((b) => `<option value="${esc(b)}" ${b === fBiz ? "selected" : ""}>${esc(b)}</option>`)).join("");

    box.innerHTML = `
      <div class="card-header">
        <div class="card-title">📲 Paylaşılan Dekontu Öğrenciye Gönder</div>
        <button class="btn btn-ghost btn-sm" id="sa-close">✕</button>
      </div>

      <div style="display:flex; align-items:center; gap:12px; background:var(--primary-soft); border:1px solid #c7d2fe; padding:12px; border-radius:10px; margin-bottom:14px;">
        ${previewHtml}
        <div style="min-width:0; flex:1;">
          <div style="font-weight:800; font-size:13.5px; color:var(--primary); word-break:break-all;">${filesList.map((f) => esc(f.name)).join(", ")}</div>
          <div style="font-size:12px; color:var(--text-muted);">${filesList.length} dosya (${formatBytes(filesList.reduce((a, b) => a + (b.size || 0), 0))}) • Aşağıdan öğrenciyi seçip Gönder'e dokunun.</div>
        </div>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-bottom:10px;">
        <input class="input" id="sa-q" type="search" placeholder="🔍 Öğrenci veya işletme ara..." value="${esc(q)}" />
        <select class="select" id="sa-month">${mOpts}</select>
        ${isAdmin ? `<select class="select" id="sa-teacher">${tOpts}</select>` : ""}
        ${currentUser.role !== "ISLETME" ? `<select class="select" id="sa-biz">${bOpts}</select>` : ""}
      </div>

      <label style="display:flex; align-items:center; gap:6px; font-size:12.5px; margin-bottom:10px; cursor:pointer;">
        <input type="checkbox" id="sa-only-pending" ${onlyPending ? "checked" : ""} />
        <span>Sadece onaylanmamış (Bekleyen / Eksik / Ret) öğrencileri göster (${list.length})</span>
      </label>

      <div style="max-height:360px; overflow-y:auto; display:flex; flex-direction:column; gap:8px; padding-right:4px;">
        ${
          uploading
            ? `<div class="empty-state" style="padding:30px;">🚀 Dekont analiz ediliyor ve Google Drive'a yükleniyor...</div>`
            : list.length === 0
            ? `<div class="empty-state" style="padding:24px;">Eşleşen öğrenci bulunamadı.</div>`
            : list
                .slice(0, 60)
                .map(
                  (r) => `
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--surface);">
                    <div style="min-width:0;">
                      <div style="font-weight:800; font-size:13.5px;">${esc(r.student_name)} ${statusBadge(r.status)}</div>
                      <div style="font-size:12px; color:var(--text-muted); margin-top:2px;">🏢 ${esc(r.business_name)} • 📅 ${esc(r.month)} • 💰 ${formatTL(r.expected_amount)}</div>
                    </div>
                    <button type="button" class="btn btn-success btn-sm" data-sa-send="${r.id}">🚀 Gönder</button>
                  </div>`
                )
                .join("")
        }
      </div>
    `;

    box.querySelector("#sa-close").onclick = () => { pendingSharedFiles = []; cleanup(); };
    box.querySelector("#sa-q")?.addEventListener("input", (e) => {
      q = e.target.value;
      draw();
      const inp = box.querySelector("#sa-q");
      inp?.focus();
      inp?.setSelectionRange(inp.value.length, inp.value.length);
    });
    box.querySelector("#sa-month")?.addEventListener("change", (e) => { fMonth = e.target.value; draw(); });
    box.querySelector("#sa-teacher")?.addEventListener("change", (e) => { fTeacher = e.target.value; draw(); });
    box.querySelector("#sa-biz")?.addEventListener("change", (e) => { fBiz = e.target.value; draw(); });
    box.querySelector("#sa-only-pending")?.addEventListener("change", (e) => { onlyPending = e.target.checked; draw(); });

    box.querySelectorAll("[data-sa-send]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = allRecords.find((x) => x.id === Number(btn.dataset.saSend));
        if (rec) sendToRecord(rec);
      });
    });
  }

  draw();
}

function renderAdminShell() {
  const school = currentUser.school;
  const isReviewSec = ["KONTROL", "EKSIK", "BEKLIYOR", "ONAYLANDI", "RET", "ALL"].includes(activeSection);
  appRoot.innerHTML = `
    <div class="admin-shell ${isReviewSec ? "mobile-in-review" : ""}">
      <header class="admin-header">
        <div class="admin-header-top">
          <div class="portal-brand" id="rail-home" style="cursor:pointer;" title="Genel Özet">
            <img src="./icon.svg" alt="Logo" class="portal-logo" />
            <div style="min-width:0;">
              <div class="portal-school-name">${esc(school.name)}</div>
              <div class="admin-school-sub">${esc(school.code)} • ${esc(currentUser.full_name)}</div>
            </div>
          </div>
          <div class="portal-actions">
            <button type="button" id="btn-auto-verify" class="btn btn-primary btn-sm" title="Bekleyen PDF dekontları 4 kurala göre otomatik tara">
              <span>🤖</span><span class="admin-btn-label"> Otomatik Kontrol</span>
            </button>
            <button type="button" class="btn btn-outline btn-sm portal-icon-btn" id="rail-password" title="Şifre Değiştir">🔑</button>
            <button type="button" class="btn btn-outline btn-sm portal-icon-btn" id="rail-refresh" title="Listeyi Yenile">🔄</button>
            <button type="button" class="btn btn-danger btn-sm" id="rail-logout">Çıkış</button>
          </div>
        </div>
        <div class="admin-status-strip">
          <button type="button" id="btn-toggle-open" class="status-toggle-pill ${school.submission_open ? "open" : "closed"}" title="Dekont yüklemeyi aç/kapat">
            ${school.submission_open ? "🟢 Yükleme AÇIK" : "🔴 Yükleme KAPALI"}
          </button>
          ${
            school.drive_connected
              ? `<button type="button" class="admin-pill ok" id="topbar-drive-pill" title="Bağlı: ${esc(school.drive_email)}">☁️ Drive Bağlı</button>`
              : `<button type="button" class="admin-pill warn" id="topbar-drive-pill" title="Google Drive bağlamak için tıklayın">☁️ Drive Bağla</button>`
          }
          <select id="topbar-period-select" class="admin-period-select" title="Çalışılan Dönem / Arşiv Seçimi">
            ${
              periodsList.length
                ? periodsList
                    .map(
                      (p) =>
                        `<option value="${p.id}" ${String(selectedPeriodId) === String(p.id) ? "selected" : ""}>📂 ${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`
                    )
                    .join("") + `<option value="ALL" ${selectedPeriodId === "ALL" ? "selected" : ""}>🗂️ Tüm Dönemler</option>`
                : `<option value="">📂 Dönem yükleniyor...</option>`
            }
          </select>
          <span class="admin-role-tag">🏛️ İdare Paneli</span>
        </div>
      </header>

      <nav class="admin-nav-bar" aria-label="İdare Menü">
        <button class="admin-tab mobile-hide-tab ${activeSection === "DASHBOARD" ? "active" : ""}" data-sec="DASHBOARD">
          <span>📊</span><span>Özet</span>
        </button>
        <button class="admin-tab ${activeSection === "KONTROL" ? "active" : ""}" data-sec="KONTROL">
          <span>🔎</span><span>Kontrol</span>
          <span class="tab-badge hot" id="badge-KONTROL">${counts.KONTROL || 0}</span>
        </button>
        <button class="admin-tab ${activeSection === "EKSIK" ? "active" : ""}" data-sec="EKSIK">
          <span>⚠️</span><span>Eksikler</span>
          <span class="tab-badge warn" id="badge-EKSIK">${counts.EKSIK || 0}</span>
        </button>
        <button class="admin-tab ${activeSection === "BEKLIYOR" ? "active" : ""}" data-sec="BEKLIYOR">
          <span>⏳</span><span>Bekleyen</span>
          <span class="tab-badge" id="badge-BEKLIYOR">${counts.BEKLIYOR || 0}</span>
        </button>
        <button class="admin-tab ${activeSection === "ONAYLANDI" ? "active" : ""}" data-sec="ONAYLANDI">
          <span>✅</span><span>Onaylı</span>
          <span class="tab-badge ok" id="badge-ONAYLANDI">${counts.ONAYLANDI || 0}</span>
        </button>
        <button class="admin-tab ${activeSection === "RET" ? "active" : ""}" data-sec="RET">
          <span>🗑️</span><span>Ret</span>
          <span class="tab-badge" id="badge-RET">${counts.RET || 0}</span>
        </button>
        <button class="admin-tab ${activeSection === "ALL" ? "active" : ""}" data-sec="ALL">
          <span>📋</span><span>Tümü</span>
          <span class="tab-badge" id="badge-ALL">${counts.ALL || 0}</span>
        </button>
        <button class="admin-tab mobile-hide-tab ${activeSection === "MANAGEMENT" ? "active" : ""}" data-sec="MANAGEMENT">
          <span>⚙️</span><span>Yönetim</span>
        </button>
      </nav>

      <div id="admin-content" class="admin-content"></div>

      <nav class="admin-mobile-bottom-nav" aria-label="Mobil Alt Menü">
        <button type="button" class="mobile-nav-item ${activeSection === "DASHBOARD" ? "active" : ""}" data-sec="DASHBOARD">
          <span class="mnav-ico">📊</span>
          <span class="mnav-lbl">Özet</span>
        </button>
        <button type="button" class="mobile-nav-item ${activeSection === "KONTROL" ? "active" : ""}" data-sec="KONTROL">
          <span class="mnav-ico">🔎<span class="mnav-badge hot" id="m-badge-KONTROL" style="display:${(counts.KONTROL || 0) > 0 ? "inline-flex" : "none"};">${counts.KONTROL || 0}</span></span>
          <span class="mnav-lbl">Kontrol</span>
        </button>
        <button type="button" class="mobile-nav-item ${activeSection === "EKSIK" || activeSection === "RET" ? "active" : ""}" data-sec="EKSIK">
          <span class="mnav-ico">⚠️<span class="mnav-badge warn" id="m-badge-EKSIK" style="display:${(counts.EKSIK || 0) > 0 ? "inline-flex" : "none"};">${counts.EKSIK || 0}</span></span>
          <span class="mnav-lbl">Eksikler</span>
        </button>
        <button type="button" class="mobile-nav-item ${activeSection === "ALL" || activeSection === "BEKLIYOR" || activeSection === "ONAYLANDI" ? "active" : ""}" data-sec="ALL">
          <span class="mnav-ico">📋</span>
          <span class="mnav-lbl">Liste</span>
        </button>
        <button type="button" class="mobile-nav-item ${activeSection === "MANAGEMENT" ? "active" : ""}" data-sec="MANAGEMENT">
          <span class="mnav-ico">⚙️</span>
          <span class="mnav-lbl">Yönetim</span>
        </button>
      </nav>
    </div>
  `;

  appRoot.querySelector("#rail-home").onclick = () => switchSection("DASHBOARD");
  appRoot.querySelectorAll("[data-sec]").forEach((btn) => {
    btn.addEventListener("click", () => switchSection(btn.dataset.sec));
  });
  appRoot.querySelector("#rail-password").onclick = () => openPasswordModal({ forced: false });
  appRoot.querySelector("#rail-refresh").onclick = () => {
    clearCaches();
    loadActiveSection();
    toast("Veriler yenilendi", "info");
  };
  appRoot.querySelector("#rail-logout").onclick = logout;
  appRoot.querySelector("#btn-auto-verify").onclick = openAutoVerifyModal;
  appRoot.querySelector("#topbar-drive-pill")?.addEventListener("click", () => {
    pendingMgmtTab = "drive";
    switchSection("MANAGEMENT");
  });
  appRoot.querySelector("#topbar-period-select")?.addEventListener("change", (e) => {
    const val = e.target.value;
    selectedPeriodId = val === "ALL" ? "ALL" : Number(val);
    selectedMonth = "ALL";
    clearCaches();
    loadActiveSection();
  });

  appRoot.querySelector("#btn-toggle-open").onclick = async () => {
    const nextVal = !currentUser.school.submission_open;
    try {
      const res = await apiFetch("/api/v1/admin/school", {
        method: "PUT",
        body: JSON.stringify({ submission_open: nextVal }),
      });
      currentUser.school = res.school;
      if (!nextVal && res.sheet_synced?.url) {
        toast("🔴 Yükleme KAPATILDI ve Drive Sonuç Tablosu otomatik güncellendi!", "warning");
      } else {
        toast(nextVal ? "🟢 Dekont yükleme AÇILDI" : "🔴 Dekont yükleme KAPATILDI", nextVal ? "success" : "warning");
      }
      renderAdminShell();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  loadActiveSection();
}

function openAutoVerifyModal() {
  const school = currentUser.school || {};
  let dayStart = school.pay_day_start || 1;
  let dayEnd = school.pay_day_end || 8;
  let includeMissing = false;
  let lastData = null;

  const box = openModal(`<div class="empty-state">Otomatik kontrol hazırlanıyor...</div>`, { wide: true });

  async function runScan(dryRun) {
    box.innerHTML = `
      <div class="card-header">
        <div class="card-title">🤖 Otomatik PDF Dekont Kontrolü</div>
        <button class="btn btn-ghost btn-sm" id="av-close">✕</button>
      </div>
      <div class="empty-state">${dryRun ? "PDF dekontlar 4 kritere göre taranıyor..." : "4/4 uygun dekontlar otomatik onaylanıyor..."}</div>
    `;
    box.querySelector("#av-close").onclick = closeModal;

    try {
      const res = await apiFetch("/api/v1/files/auto-verify", {
        method: "POST",
        body: JSON.stringify({
          dry_run: dryRun,
          month: selectedMonth,
          period_id: selectedPeriodId || activePeriodId,
          include_missing: includeMissing,
          pay_day_start: dayStart,
          pay_day_end: dayEnd,
        }),
      });
      lastData = res;
      if (!dryRun) {
        clearCaches();
        if (res.counts) updateRailBadges(res.counts);
        toast(`🤖 ${res.approved_count} dekont otomatik onaylandı!`, "success");
        loadActiveSection();
      }
      renderModalContent();
    } catch (err) {
      toast(err.message, "error");
      closeModal();
    }
  }

  function renderModalContent() {
    const d = lastData;
    const rowsHtml = (d.results || [])
      .map((item) => {
        const ch = item.checks || {};
        const pills = ["alici", "gonderici", "tutar", "donem"]
          .map((k) => {
            const c = ch[k];
            if (!c) return `<span class="verify-chip neutral">${k}</span>`;
            return `<span class="verify-chip ${c.ok ? "ok" : "fail"}" title="${esc(c.detail)}">${c.ok ? "✅" : "❌"} ${esc(c.label)}</span>`;
          })
          .join(" ");
        return `
          <tr>
            <td>
              <strong>${esc(item.student_name)}</strong>
              <div style="font-size:11.5px; color:var(--text-muted);">${esc(item.business_name)} • ${esc(item.month)} • ${formatTL(item.expected_amount)}</div>
            </td>
            <td>
              <div style="display:flex; gap:4px; flex-wrap:wrap;">${pills}</div>
              ${item.reasons?.length ? `<div style="font-size:11.5px; color:var(--danger); margin-top:4px;">${esc(item.reasons.join(" | "))}</div>` : ""}
            </td>
            <td style="text-align:right; white-space:nowrap;">
              ${
                item.approved_now
                  ? `<span class="badge badge-ONAYLANDI">✅ Onaylandı</span>`
                  : item.passed
                  ? `<span class="badge badge-MATCH">🤖 4/4 Hazır</span>`
                  : `<span class="badge badge-EKSIK">Manuel Kontrol</span>`
              }
            </td>
          </tr>
        `;
      })
      .join("");

    box.innerHTML = `
      <div class="card-header">
        <div>
          <div class="card-title">🤖 Otomatik PDF Dekont Kontrolü (Alıcı • Gönderici • Tutar • Dönem)</div>
          <div style="font-size:12px; color:var(--text-muted);">Tüm 4 kontrolden geçen PDF'ler onaylanır; uyuşmazlık olanlar manuel kontrol için yerinde bırakılır.</div>
        </div>
        <button class="btn btn-ghost btn-sm" id="av-close">✕</button>
      </div>

      <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; background:var(--surface-alt); padding:10px 12px; border-radius:10px; margin-bottom:14px; border:1px solid var(--border);">
        <label style="font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:6px;">
          Ödeme Gün Aralığı:
          <input type="number" id="av-day-start" class="input" style="width:64px; padding:5px 8px;" min="1" max="28" value="${dayStart}" />
          -
          <input type="number" id="av-day-end" class="input" style="width:64px; padding:5px 8px;" min="1" max="31" value="${dayEnd}" />
        </label>
        <label style="font-size:12.5px; display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" id="av-inc-missing" ${includeMissing ? "checked" : ""} />
          <span>Eksik listesindekileri de tara</span>
        </label>
        <button type="button" class="btn btn-outline btn-sm" id="av-rescan">🔄 Yeniden Tara (Önizle)</button>
      </div>

      <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:10px; margin-bottom:14px;">
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:11.5px; color:var(--text-muted); font-weight:700;">İNCELENEN</div>
          <div style="font-size:22px; font-weight:800;">${d.total_scanned}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center; border-color:#a7f3d0; background:#ecfdf5;">
          <div style="font-size:11.5px; color:#047857; font-weight:700;">${d.dry_run ? "4/4 ONAYA HAZIR" : "OTOMATİK ONAYLANAN"}</div>
          <div style="font-size:22px; font-weight:800; color:#047857;">${d.dry_run ? d.passed_count : d.approved_count}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center; border-color:#fde68a; background:#fffbeb;">
          <div style="font-size:11.5px; color:#b45309; font-weight:700;">MANUEL KONTROL</div>
          <div style="font-size:22px; font-weight:800; color:#b45309;">${d.mismatch_count}</div>
        </div>
      </div>

      ${
        d.results.length === 0
          ? `<div class="empty-state" style="padding:24px;">Kontrol kuyruğunda taranacak kayıt bulunamadı.</div>`
          : `<div class="table-wrap" style="max-height:360px; overflow-y:auto; border:1px solid var(--border); border-radius:10px;">
              <table class="data-table">
                <thead><tr><th>Öğrenci / İşletme</th><th>4'lü Kontrol Sonucu</th><th style="text-align:right;">Durum</th></tr></thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>`
      }

      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-top:16px; flex-wrap:wrap;">
        <button type="button" class="btn btn-outline btn-sm" id="av-download-report">📄 Raporu İndir (kontrol_raporu.txt)</button>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-outline" id="av-cancel">Kapat</button>
          ${
            d.dry_run && d.passed_count > 0
              ? `<button type="button" class="btn btn-success" id="av-approve-all">⚡ 4/4 Uygun Olanları Onayla (${d.passed_count})</button>`
              : ""
          }
        </div>
      </div>
    `;

    box.querySelector("#av-close").onclick = closeModal;
    box.querySelector("#av-cancel").onclick = closeModal;
    box.querySelector("#av-rescan").onclick = () => {
      dayStart = Math.max(1, Math.min(28, Number(box.querySelector("#av-day-start").value) || 1));
      dayEnd = Math.max(dayStart, Math.min(31, Number(box.querySelector("#av-day-end").value) || 8));
      includeMissing = box.querySelector("#av-inc-missing").checked;
      runScan(true);
    };
    box.querySelector("#av-approve-all")?.addEventListener("click", () => {
      dayStart = Math.max(1, Math.min(28, Number(box.querySelector("#av-day-start").value) || 1));
      dayEnd = Math.max(dayStart, Math.min(31, Number(box.querySelector("#av-day-end").value) || 8));
      includeMissing = box.querySelector("#av-inc-missing").checked;
      runScan(false);
    });
    box.querySelector("#av-download-report").onclick = () => {
      const blob = new Blob([d.report_text || ""], { type: "text/plain;charset=utf-8" });
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u;
      a.download = "kontrol_raporu.txt";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 3000);
    };
  }

  runScan(true);
}

function updateRailBadges(newCounts) {
  counts = { ...counts, ...newCounts };
  for (const key of ["KONTROL", "EKSIK", "BEKLIYOR", "ONAYLANDI", "RET", "ALL"]) {
    const val = counts[key] || 0;
    const el = document.getElementById(`badge-${key}`);
    if (el) el.textContent = val;
    const mel = document.getElementById(`m-badge-${key}`);
    if (mel) {
      mel.textContent = val > 99 ? "99+" : val;
      mel.style.display = val > 0 ? "inline-flex" : "none";
    }
  }
}

async function switchSection(sec, { skipPin = false } = {}) {
  if (sec === "MANAGEMENT" && activeSection !== "MANAGEMENT" && !skipPin) {
    const pin = await promptMgmtPin({
      title: "🔐 Yönetim Sekmesi Şifresi",
      subtitle: "Dönem yönetimi, Excel yükleme, kullanıcılar ve okul ayarlarına erişmek için yönetim şifresini girin.",
      apiFetchFn: apiFetch,
    });
    if (!pin) return;
  }
  activeSection = sec;
  document.body.classList.remove("mobile-viewer-open");
  const shell = appRoot.querySelector(".admin-shell");
  if (shell) {
    shell.classList.toggle("mobile-in-review", ["KONTROL", "EKSIK", "BEKLIYOR", "ONAYLANDI", "RET", "ALL"].includes(sec));
  }
  appRoot.querySelectorAll(".admin-tab[data-sec]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.sec === sec);
  });
  appRoot.querySelectorAll(".mobile-nav-item[data-sec]").forEach((btn) => {
    const ds = btn.dataset.sec;
    const isAct =
      ds === sec ||
      (ds === "EKSIK" && sec === "RET") ||
      (ds === "ALL" && (sec === "BEKLIYOR" || sec === "ONAYLANDI"));
    btn.classList.toggle("active", isAct);
  });
  if (window.innerWidth <= 768) window.scrollTo({ top: 0, behavior: "instant" });
  loadActiveSection();
}

function syncPeriodSelectorUI() {
  const sel = document.getElementById("topbar-period-select");
  if (!sel || !periodsList.length) return;
  sel.innerHTML =
    periodsList
      .map(
        (p) =>
          `<option value="${p.id}" ${String(selectedPeriodId) === String(p.id) ? "selected" : ""}>📂 ${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`
      )
      .join("") + `<option value="ALL" ${selectedPeriodId === "ALL" ? "selected" : ""}>🗂️ Tüm Dönemler</option>`;
}

function applyPeriodsPayload(d) {
  if (Array.isArray(d?.periods) && d.periods.length) {
    periodsList = d.periods;
    activePeriodId = d.active_period_id || periodsList.find((p) => p.is_active)?.id || periodsList[0].id;
    if (selectedPeriodId === null) selectedPeriodId = d.selected_period_id || activePeriodId;
    syncPeriodSelectorUI();
  }
}

async function loadActiveSection() {
  const content = document.getElementById("admin-content");
  if (!content) return;
  activeReviewCtrl = null;

  const pQs = selectedPeriodId ? `&period_id=${encodeURIComponent(selectedPeriodId)}` : "";

  if (activeSection === "DASHBOARD") {
    // Fetch counts & periods first if periods not loaded yet
    try {
      const d = await apiFetch(`/api/v1/records/?month=${encodeURIComponent(selectedMonth)}${pQs}`);
      updateRailBadges(d.counts);
      filters = d.filters || filters;
      applyPeriodsPayload(d);
    } catch (_) {}

    const activeP = periodsList.find((p) => String(p.id) === String(selectedPeriodId));
    await renderDashboard(content, {
      selectedMonth,
      selectedPeriodId: selectedPeriodId || activePeriodId,
      selectedPeriod: activeP || null,
      months: filters.months,
      onNavigateStatus: (st) => switchSection(st),
      onOpenManagement: (tab) => {
        pendingMgmtTab = tab || "excel";
        switchSection("MANAGEMENT");
      },
      onAutoVerify: openAutoVerifyModal,
      onMonthChange: (m) => {
        selectedMonth = m;
        loadActiveSection();
      },
    });
    return;
  }

  if (activeSection === "MANAGEMENT") {
    const startTab = pendingMgmtTab || "excel";
    pendingMgmtTab = "excel";
    await renderManagement(content, {
      user: currentUser,
      months: filters.months,
      periods: periodsList,
      activePeriodId,
      selectedPeriodId: selectedPeriodId || activePeriodId,
      initialTab: startTab,
      onSchoolUpdated: (newSchool) => {
        currentUser.school = { ...currentUser.school, ...newSchool };
        const pill = document.getElementById("btn-toggle-open");
        if (pill && typeof newSchool.submission_open === "boolean") {
          pill.className = `status-toggle-pill ${newSchool.submission_open ? "open" : "closed"}`;
          pill.textContent = newSchool.submission_open ? "🟢 Yükleme AÇIK" : "🔴 Yükleme KAPALI";
        }
        const dp = document.getElementById("topbar-drive-pill");
        if (dp && typeof newSchool.drive_connected === "boolean") {
          dp.className = `admin-pill ${newSchool.drive_connected ? "ok" : "warn"}`;
          dp.textContent = newSchool.drive_connected ? "☁️ Drive Bağlı" : "☁️ Drive Bağla";
        }
      },
      onPeriodChanged: async (newPid) => {
        selectedPeriodId = newPid;
        selectedMonth = "ALL";
        clearCaches();
        try {
          const d = await apiFetch(`/api/v1/records/?period_id=${encodeURIComponent(newPid)}`);
          updateRailBadges(d.counts);
          filters = d.filters || filters;
          applyPeriodsPayload(d);
        } catch (_) {}
      },
      onDataChanged: () => {
        clearCaches();
        const curPQs = selectedPeriodId ? `&period_id=${encodeURIComponent(selectedPeriodId)}` : "";
        apiFetch(`/api/v1/records/?month=${encodeURIComponent(selectedMonth)}${curPQs}`)
          .then((d) => {
            updateRailBadges(d.counts);
            filters = d.filters || filters;
            applyPeriodsPayload(d);
          })
          .catch(() => {});
      },
    });
    return;
  }

  // Review Workstation for KONTROL | EKSIK | BEKLIYOR | ONAYLANDI | RET | ALL
  content.innerHTML = `<div class="empty-state" style="margin:auto;">Kayıtlar yükleniyor...</div>`;
  try {
    const params = new URLSearchParams();
    if (activeSection !== "ALL") params.set("status", activeSection);
    if (selectedMonth !== "ALL") params.set("month", selectedMonth);
    if (selectedPeriodId) params.set("period_id", String(selectedPeriodId));
    const data = await apiFetch(`/api/v1/records/?${params.toString()}`);
    updateRailBadges(data.counts);
    filters = data.filters || filters;
    applyPeriodsPayload(data);

    activeReviewCtrl = createReviewController({
      user: currentUser,
      statusFilter: activeSection,
      selectedMonth,
      selectedPeriodId: selectedPeriodId || activePeriodId,
      records: data.records || [],
      filters,
      onCountsUpdated: (c) => updateRailBadges(c),
      onRecordMutated: () => {},
      onFiltersChanged: ({ month }) => {
        selectedMonth = month;
        loadActiveSection();
      },
    });
    activeReviewCtrl.mount(content);
  } catch (err) {
    toast(err.message, "error");
    content.innerHTML = `<div class="empty-state">Veriler yüklenemedi: ${esc(err.message)}</div>`;
  }
}

boot();
