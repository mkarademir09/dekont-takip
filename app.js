import { apiFetch, clearCaches, getToken, setToken } from "./api.js";
import { renderDashboard } from "./dashboard.js";
import { renderLogin } from "./login.js";
import { renderManagement } from "./management.js";
import { renderPortal } from "./portal.js";
import { createReviewController } from "./review.js";
import { closeModal, esc, formatTL, openModal, toast } from "./utils.js";

const appRoot = document.getElementById("app");

let currentUser = null;
let activeSection = "KONTROL"; // DASHBOARD | KONTROL | EKSIK | BEKLIYOR | ONAYLANDI | RET | ALL | MANAGEMENT
let pendingMgmtTab = "excel";
let selectedMonth = "ALL";
let counts = { BEKLIYOR: 0, KONTROL: 0, EKSIK: 0, ONAYLANDI: 0, RET: 0, ALL: 0 };
let filters = { months: [], teachers: [], businesses: [] };
let activeReviewCtrl = null;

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
  if (driveConnectedFlag || driveError) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  if (!getToken()) {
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
  setToken("");
  clearCaches();
  currentUser = null;
  activeReviewCtrl = null;
  toast("Çıkış yapıldı", "info");
  showLogin();
}

function mountAuthenticatedApp(initialSection = "KONTROL") {
  if (currentUser.role === "IDARE" || currentUser.role === "SUPER_ADMIN") {
    activeSection = initialSection;
    renderAdminShell();
  } else {
    renderPortal(appRoot, { user: currentUser, onLogout: logout });
  }
}

function renderAdminShell() {
  const school = currentUser.school;
  appRoot.innerHTML = `
    <div class="admin-shell">
      <aside class="nav-rail">
        <img src="./icon.svg" alt="Logo" class="rail-logo" id="rail-home" title="Genel Özet" />
        <nav class="rail-items">
          <button class="rail-btn ${activeSection === "DASHBOARD" ? "active" : ""}" data-sec="DASHBOARD">
            <span class="rail-icon">📊</span><span>Özet</span>
          </button>
          <button class="rail-btn ${activeSection === "KONTROL" ? "active" : ""}" data-sec="KONTROL">
            <span class="rail-icon">🔎</span><span>Kontrol</span>
            <span class="rail-badge hot" id="badge-KONTROL">${counts.KONTROL || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "EKSIK" ? "active" : ""}" data-sec="EKSIK">
            <span class="rail-icon">⚠️</span><span>Eksikler</span>
            <span class="rail-badge warn" id="badge-EKSIK">${counts.EKSIK || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "BEKLIYOR" ? "active" : ""}" data-sec="BEKLIYOR">
            <span class="rail-icon">⏳</span><span>Bekleyen</span>
            <span class="rail-badge" id="badge-BEKLIYOR">${counts.BEKLIYOR || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "ONAYLANDI" ? "active" : ""}" data-sec="ONAYLANDI">
            <span class="rail-icon">✅</span><span>Onaylı</span>
            <span class="rail-badge ok" id="badge-ONAYLANDI">${counts.ONAYLANDI || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "RET" ? "active" : ""}" data-sec="RET">
            <span class="rail-icon">🗑️</span><span>Ret</span>
            <span class="rail-badge" id="badge-RET">${counts.RET || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "ALL" ? "active" : ""}" data-sec="ALL">
            <span class="rail-icon">📋</span><span>Tümü</span>
            <span class="rail-badge" id="badge-ALL">${counts.ALL || 0}</span>
          </button>
          <button class="rail-btn ${activeSection === "MANAGEMENT" ? "active" : ""}" data-sec="MANAGEMENT">
            <span class="rail-icon">⚙️</span><span>Yönetim</span>
          </button>
        </nav>
        <div class="rail-footer">
          <button class="rail-btn" id="rail-refresh" title="Listeyi Yenile">
            <span class="rail-icon">🔄</span><span>Yenile</span>
          </button>
          <button class="rail-btn" id="rail-logout" style="color:#f87171;" title="Çıkış Yap">
            <span class="rail-icon">🚪</span><span>Çıkış</span>
          </button>
        </div>
      </aside>

      <div class="admin-main">
        <header class="topbar">
          <div class="topbar-left">
            <div class="topbar-title">${esc(school.name)}</div>
            <span class="badge badge-role">${esc(school.code)}</span>
            <button type="button" id="btn-toggle-open" class="status-toggle-pill ${school.submission_open ? "open" : "closed"}" title="Dekont yüklemeyi aç/kapat">
              ${school.submission_open ? "🟢 Yükleme AÇIK" : "🔴 Yükleme KAPALI"}
            </button>
            ${
              school.drive_connected
                ? `<span class="badge badge-ONAYLANDI" style="cursor:pointer;" id="topbar-drive-pill" title="Bağlı: ${esc(school.drive_email)}">☁️ Drive Bağlı</span>`
                : `<span class="badge badge-BEKLIYOR" style="cursor:pointer;" id="topbar-drive-pill" title="Google Drive bağlamak için tıklayın">☁️ Drive Bağla</span>`
            }
          </div>
          <div class="topbar-right">
            <button type="button" id="btn-auto-verify" class="btn btn-primary btn-sm" title="Bekleyen PDF dekontları Alıcı, Gönderici, Tutar ve Dönem kurallarıyla otomatik tara">
              🤖 Otomatik Kontrol
            </button>
            <span style="font-size:12.5px; color:var(--text-muted);">👤 <strong>${esc(currentUser.full_name)}</strong></span>
          </div>
        </header>

        <div id="admin-content" style="flex:1; min-height:0; display:flex; flex-direction:column;"></div>
      </div>
    </div>
  `;

  appRoot.querySelector("#rail-home").onclick = () => switchSection("DASHBOARD");
  appRoot.querySelectorAll("[data-sec]").forEach((btn) => {
    btn.addEventListener("click", () => switchSection(btn.dataset.sec));
  });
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

  appRoot.querySelector("#btn-toggle-open").onclick = async () => {
    const nextVal = !currentUser.school.submission_open;
    try {
      const res = await apiFetch("/api/v1/admin/school", {
        method: "PUT",
        body: JSON.stringify({ submission_open: nextVal }),
      });
      currentUser.school = res.school;
      toast(nextVal ? "🟢 Dekont yükleme AÇILDI" : "🔴 Dekont yükleme KAPATILDI", nextVal ? "success" : "warning");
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
    const el = document.getElementById(`badge-${key}`);
    if (el) el.textContent = counts[key] || 0;
  }
}

function switchSection(sec) {
  activeSection = sec;
  appRoot.querySelectorAll("[data-sec]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.sec === sec);
  });
  loadActiveSection();
}

async function loadActiveSection() {
  const content = document.getElementById("admin-content");
  if (!content) return;
  activeReviewCtrl = null;

  if (activeSection === "DASHBOARD") {
    // Also fetch counts in parallel so rail badges stay fresh
    apiFetch(`/api/v1/records/?month=${encodeURIComponent(selectedMonth)}`)
      .then((d) => {
        updateRailBadges(d.counts);
        filters = d.filters || filters;
      })
      .catch(() => {});

    await renderDashboard(content, {
      selectedMonth,
      months: filters.months,
      onNavigateStatus: (st) => switchSection(st),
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
          dp.className = `badge ${newSchool.drive_connected ? "badge-ONAYLANDI" : "badge-BEKLIYOR"}`;
          dp.textContent = newSchool.drive_connected ? "☁️ Drive Bağlı" : "☁️ Drive Bağla";
        }
      },
      onDataChanged: () => {
        clearCaches();
        apiFetch(`/api/v1/records/?month=${encodeURIComponent(selectedMonth)}`)
          .then((d) => {
            updateRailBadges(d.counts);
            filters = d.filters || filters;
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
    const data = await apiFetch(`/api/v1/records/?${params.toString()}`);
    updateRailBadges(data.counts);
    filters = data.filters || filters;

    activeReviewCtrl = createReviewController({
      user: currentUser,
      statusFilter: activeSection,
      selectedMonth,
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
