import { apiFetch, downloadFileWithAuth, fetchAuthorizedBlobUrl, isCloudMode } from "./api.js";
import { parseCoordinatorFileInBrowser, parseUploadFileInBrowser, parseXlsxInBrowser } from "./excel_browser.js";
import { closeModal, esc, formatDate, formatTL, openModal, promptMgmtPin, ROLE_LABELS, subscribeDeviceToPush, toast } from "./utils.js";

const TR_MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const TR_MONTHS_UPPER = ["OCAK", "ŞUBAT", "MART", "NİSAN", "MAYIS", "HAZİRAN", "TEMMUZ", "AĞUSTOS", "EYLÜL", "EKİM", "KASIM", "ARALIK"];

function buildPeriodFolderName(year, monthNum) {
  const idx = Math.max(1, Math.min(12, Number(monthNum) || 1)) - 1;
  return `${Number(year) || new Date().getFullYear()}-${String(idx + 1).padStart(2, "0")}-${TR_MONTHS_UPPER[idx]} DEKONTLARI`;
}

export async function renderManagement(container, { user, months, periods = [], activePeriodId = null, selectedPeriodId = null, initialTab = "excel", onSchoolUpdated, onPeriodChanged, onDataChanged }) {
  let subTab = initialTab; // excel | assign | approvals | drive | users | settings | schools
  let usersList = [];
  let userSearch = "";
  let userRoleFilter = "ALL";
  let assignData = { period_id: null, period_name: "", teachers: [], unassigned_count: 0, businesses: [] };
  let assignSearch = "";
  let assignFilter = "ALL"; // ALL | UNASSIGNED | teacherName
  let approvalsData = { period_id: null, period_name: "", items: [] };
  let periodsList = [...(periods || [])];
  let curActivePeriodId = activePeriodId;
  let curSelectedPeriodId = selectedPeriodId || activePeriodId;
  let schoolSettings = user.school;
  let driveStatus = null;
  let schoolsAll = [];
  let netInfo = null;

  async function refreshApprovals() {
    try {
      const qs = curSelectedPeriodId && curSelectedPeriodId !== "ALL" ? `?period_id=${encodeURIComponent(curSelectedPeriodId)}` : "";
      approvalsData = await apiFetch(`/api/v1/admin/approvals${qs}`);
    } catch (_) {
      approvalsData = { period_id: curSelectedPeriodId, period_name: "", items: [] };
    }
  }

  async function refreshAssignments() {
    try {
      const qs = curSelectedPeriodId && curSelectedPeriodId !== "ALL" ? `?period_id=${encodeURIComponent(curSelectedPeriodId)}` : "";
      assignData = await apiFetch(`/api/v1/admin/business-assignments${qs}`);
    } catch (_) {
      assignData = { period_id: curSelectedPeriodId, period_name: "", teachers: [], unassigned_count: 0, businesses: [] };
    }
  }

  async function refreshPeriods() {
    try {
      const res = await apiFetch("/api/v1/periods");
      periodsList = res.periods || [];
      curActivePeriodId = res.active_period_id || periodsList.find((p) => p.is_active)?.id || null;
      if (!curSelectedPeriodId || curSelectedPeriodId === "ALL") curSelectedPeriodId = curActivePeriodId;
    } catch (_) {}
  }

  async function refreshUsers() {
    const res = await apiFetch("/api/v1/admin/users");
    usersList = res.users || [];
  }

  async function refreshDrive() {
    try {
      const qs = curSelectedPeriodId && curSelectedPeriodId !== "ALL" ? `?period_id=${encodeURIComponent(curSelectedPeriodId)}` : "";
      driveStatus = await apiFetch(`/api/v1/drive/status${qs}`);
    } catch (_) {
      driveStatus = null;
    }
  }

  async function refreshSettings() {
    schoolSettings = await apiFetch("/api/v1/admin/school");
    if (isCloudMode()) {
      const base = `${window.location.origin}${window.location.pathname}`;
      netInfo = { share_url: `${base}?school=${schoolSettings.code}`, school_code: schoolSettings.code };
    } else {
      try {
        netInfo = await apiFetch("/api/v1/admin/network-info");
      } catch (_) {}
    }
  }

  async function refreshSchools() {
    if (user.role !== "SUPER_ADMIN") return;
    const res = await apiFetch("/api/v1/admin/schools");
    schoolsAll = res.schools || [];
  }

  async function draw() {
    container.innerHTML = `
      <div class="page-scroll">
        <div class="mgmt-header-row" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:18px;">
          <div>
            <h2 style="font-size:21px; font-weight:800;">Yönetim, Excel & Okul Ayarları</h2>
            <p style="font-size:13px; color:var(--text-muted);">Mevcut Excel listenizi içeri aktarın, rapor/ZIP indirin, öğretmen ve işletme hesaplarını tek tıkla oluşturun.</p>
          </div>
          <div class="mgmt-subtabs" style="display:flex; gap:6px; flex-wrap:wrap;">
            <button class="btn ${subTab === "excel" ? "btn-primary" : "btn-outline"}" data-mtab="excel">📅 Dönem & Excel</button>
            <button class="btn ${subTab === "assign" ? "btn-primary" : "btn-outline"}" data-mtab="assign">👨‍🏫 İşletme & Öğretmen</button>
            <button class="btn ${subTab === "approvals" ? "btn-primary" : "btn-outline"}" data-mtab="approvals">⚠️ Veli / Usta Öğr. Onayı</button>
            <button class="btn ${subTab === "drive" ? "btn-primary" : "btn-outline"}" data-mtab="drive">☁️ Google Drive</button>
            <button class="btn ${subTab === "users" ? "btn-primary" : "btn-outline"}" data-mtab="users">👥 Kullanıcılar</button>
            <button class="btn ${subTab === "settings" ? "btn-primary" : "btn-outline"}" data-mtab="settings">⚙️ Okul & Mobil QR</button>
            ${user.role === "SUPER_ADMIN" ? `<button class="btn ${subTab === "schools" ? "btn-primary" : "btn-outline"}" data-mtab="schools">🌐 Tüm Okullar</button>` : ""}
          </div>
        </div>
        <div id="mgmt-body"></div>
      </div>
    `;

    container.querySelectorAll("[data-mtab]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        subTab = btn.dataset.mtab;
        if (subTab === "assign") await refreshAssignments();
        if (subTab === "approvals") await refreshApprovals();
        if (subTab === "drive") await refreshDrive();
        if (subTab === "users") await refreshUsers();
        if (subTab === "settings") await refreshSettings();
        if (subTab === "schools") await refreshSchools();
        draw();
      });
    });

    const body = container.querySelector("#mgmt-body");
    if (subTab === "excel") renderExcelTab(body);
    else if (subTab === "assign") renderAssignTab(body);
    else if (subTab === "approvals") renderApprovalsTab(body);
    else if (subTab === "drive") renderDriveTab(body);
    else if (subTab === "users") renderUsersTab(body);
    else if (subTab === "settings") renderSettingsTab(body);
    else if (subTab === "schools") renderSchoolsTab(body);
  }

  function renderApprovalsTab(body) {
    const activePeriodObj = periodsList.find((p) => p.is_active) || periodsList[0] || null;
    const targetPeriodObj = periodsList.find((p) => String(p.id) === String(curSelectedPeriodId)) || activePeriodObj;
    const activeMNum = Number(activePeriodObj?.month_num || 12);
    const nextLateMNum = activeMNum === 12 ? 1 : activeMNum + 1;
    const nextLateYear = activeMNum === 12 ? Number(activePeriodObj?.year || new Date().getFullYear()) + 1 : Number(activePeriodObj?.year || new Date().getFullYear());
    const nextLateMonthLabel = TR_MONTHS[nextLateMNum - 1];
    const nextLatePayMonthLabel = TR_MONTHS[nextLateMNum % 12];
    const payWindowStr = `${Number(schoolSettings?.pay_day_start || 1)}-${Number(schoolSettings?.pay_day_end || 6)} ${nextLatePayMonthLabel}`;
    const nextLateMonthWithWindow = `${nextLateMonthLabel} maaşları (${payWindowStr})`;
    const nextLatePeriodName = buildPeriodFolderName(nextLateYear, nextLateMNum);
    const periodOpts = periodsList
      .map((p) => `<option value="${p.id}" ${targetPeriodObj && p.id === targetPeriodObj.id ? "selected" : ""}>${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`)
      .join("");
    const items = approvalsData.items || [];
    const parentCnt = items.filter((x) => x.parent_approval_missing).length;
    const ustaCnt = items.filter((x) => x.business_approval_missing).length;

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px; padding:14px 18px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div>
            <div class="card-title">⚠️ e-MESEM Veli Onayı & Usta Öğretici Onayı Eksik Yönetimi</div>
            <div style="font-size:12.5px; color:var(--text-muted);">
              e-MESEM'den indirdiğiniz <strong>Veli Onayı Eksik (.xls)</strong> ve <strong>Usta Öğretici Eksik (.xls)</strong> dosyalarını tek tıkla yükleyin.
              Bordroda maaşı hesaplanmayan öğrenciler de otomatik olarak bu döneme eklenir ve kartlarında <strong>ücret bilgisi yerine "Veli onayı eksik !"</strong> uyarısı görünür.
            </div>
          </div>
          <select class="select" id="appr-period-select" style="width:240px;">${periodOpts}</select>
        </div>
      </div>

      <div class="grid-2">
        <div class="card" style="border-color:#fecaca; background:linear-gradient(180deg,#ffffff,#fef2f2);">
          <div class="card-header">
            <div class="card-title" style="color:#b91c1c;">⚠️ 1. Veli Onayı Eksik Listesi (e-MESEM .xls)</div>
            <span class="badge badge-RET">${parentCnt} kayıt</span>
          </div>
          <p style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">
            e-MESEM'deki <code>rgVeliOnay</code> tablosunu (<strong>.xls / .html</strong>) seçin. <code>Reddedildi</code> satırları otomatik atlanır, öğretmen ve işletme bilgileri tablodan doğrudan alınır.
          </p>
          <form id="form-upload-parent-appr">
            <div class="form-group">
              <input type="file" name="file" accept=".xls,.html,.htm" class="input" required />
            </div>
            <label style="display:flex; align-items:center; gap:7px; font-size:12.5px; margin-bottom:6px; cursor:pointer;">
              <input type="checkbox" name="create_missing" checked />
              <span><strong>➕ Bordroda olmayanları bu döneme ekle</strong> (ücret yerine "Veli onayı eksik !" gösterir)</span>
            </label>
            <label style="display:flex; align-items:center; gap:7px; font-size:12.5px; margin-bottom:10px; cursor:pointer;">
              <input type="checkbox" name="clear_others" checked />
              <span>Listede olmayan öğrencilerin veli onayı eksiğini temizle (onaylandı yap)</span>
            </label>
            <div style="display:flex; gap:8px;">
              <button type="submit" class="btn btn-danger" style="flex:1;">⚠️ Veli Onayı Listesini Yükle</button>
              ${parentCnt > 0 ? `<button type="button" class="btn btn-outline btn-sm" id="btn-undo-parent-appr" title="Bu dönemdeki tüm veli onayı eksik kayıtlarını geri al">↩️ Geri Al</button>` : ""}
            </div>
          </form>
          <div id="res-parent-appr" style="margin-top:10px;"></div>
        </div>

        <div class="card" style="border-color:#fed7aa; background:linear-gradient(180deg,#ffffff,#fff7ed);">
          <div class="card-header">
            <div class="card-title" style="color:#9a3412;">🛠️ 2. Usta Öğretici Onayı Eksik Listesi (e-MESEM .xls)</div>
            <span class="badge badge-EKSIK">${ustaCnt} kayıt</span>
          </div>
          <p style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">
            e-MESEM'deki <code>rgUStaOgreticiEksikOgrenci</code> tablosunu (<strong>.xls / .html</strong>) seçin. Her yeni yüklemede onaylananların uyarısı otomatik temizlenir.
          </p>
          <form id="form-upload-usta-appr">
            <div class="form-group">
              <input type="file" name="file" accept=".xls,.html,.htm" class="input" required />
            </div>
            <label style="display:flex; align-items:center; gap:7px; font-size:12.5px; margin-bottom:6px; cursor:pointer;">
              <input type="checkbox" name="create_missing" checked />
              <span><strong>➕ Bordroda olmayanları da bu döneme ekle</strong> (ücret yerine onay uyarısı gösterir)</span>
            </label>
            <label style="display:flex; align-items:center; gap:7px; font-size:12.5px; margin-bottom:10px; cursor:pointer;">
              <input type="checkbox" name="clear_others" checked />
              <span>Listede olmayan öğrencilerin usta öğretici eksiğini temizle (onaylandı yap)</span>
            </label>
            <div style="display:flex; gap:8px;">
              <button type="submit" class="btn btn-warning" style="flex:1;">🛠️ Usta Öğretici Listesini Yükle</button>
              ${ustaCnt > 0 ? `<button type="button" class="btn btn-outline btn-sm" id="btn-undo-usta-appr" title="Bu dönemdeki tüm usta öğretici eksik kayıtlarını geri al">↩️ Geri Al</button>` : ""}
            </div>
          </form>
          <div id="res-usta-appr" style="margin-top:10px;"></div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <div class="card-title">📋 Şu An Onayı Eksik İşaretli Öğrenciler (${items.length})</div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-manual-appr-modal">➕ Elle İsim Yapıştırarak Ekle</button>
        </div>
        ${
          items.length === 0
            ? `<div class="empty-state" style="padding:28px;">🎉 Bu dönemde onayı eksik işaretli öğrenci bulunmuyor.</div>`
            : `<div class="table-wrap" style="max-height:460px; overflow-y:auto;">
                <table class="data-table">
                  <thead><tr><th>Öğrenci / İşletme</th><th>Öğretmen</th><th>Ücret / Eksik Durumu</th><th style="text-align:right;">Onaylandı (Kaldır)</th></tr></thead>
                  <tbody>
                    ${items
                      .map(
                        (it) => `<tr>
                          <td>
                            <strong>${esc(it.student_name)}</strong> <span style="font-size:11.5px; color:var(--text-muted);">(${esc(it.month)})</span>
                            <div style="font-size:11.5px; color:var(--text-muted);">${esc(it.business_name)}</div>
                          </td>
                          <td style="font-size:12px;">${esc(it.teacher_name || "-")}</td>
                          <td>
                            ${it.is_approval_only ? `<span style="font-size:11.5px; color:#b91c1c; font-weight:700;">Maaş hesaplanmadı</span> ` : `<span style="font-size:12px; font-weight:700;">${formatTL(it.expected_amount)}</span> `}
                            ${it.parent_approval_missing ? `<span class="approval-alert-pill sm">Veli Onayı Eksik</span> ` : ""}
                            ${it.business_approval_missing ? `<span class="approval-alert-pill sm biz">Usta Öğr. Onayı Eksik</span>` : ""}
                          </td>
                          <td style="text-align:right; white-space:nowrap;">
                            ${it.parent_approval_missing ? `<button type="button" class="btn btn-outline btn-sm" data-clear-appr="${it.id}" data-clear-kind="parent">✓ Veli Tamam</button> ` : ""}
                            ${it.business_approval_missing ? `<button type="button" class="btn btn-outline btn-sm" data-clear-appr="${it.id}" data-clear-kind="business">✓ Usta Öğr. Tamam</button>` : ""}
                          </td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </div>
    `;

    function normHeader(s) {
      return String(s || "")
        .trim()
        .replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i")
        .toLowerCase()
        .replace(/\u0307/g, "")
        .replace(/ğ/g, "g").replace(/ü/g, "u")
        .replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c")
        .replace(/\s+/g, " ");
    }

    async function parseEmesemApprovalHtmlFile(file) {
      const buf = await file.arrayBuffer();
      let text = new TextDecoder("utf-8").decode(new Uint8Array(buf));
      if (text.includes("\uFFFD")) {
        try { text = new TextDecoder("windows-1254").decode(new Uint8Array(buf)); } catch (_) {}
      }
      const doc = new DOMParser().parseFromString(text, "text/html");
      const table = doc.querySelector("#rgVeliOnay_ctl00") || doc.querySelector("#rgUStaOgreticiEksikOgrenci_ctl00") || doc.querySelector("table");
      if (!table) throw new Error("Dosyada geçerli bir e-MESEM tablosu bulunamadı.");

      let stuIdx = -1, bizIdx = -1, tchIdx = -1, statusIdx = -1;
      for (const hr of table.querySelectorAll("thead tr")) {
        const cells = Array.from(hr.querySelectorAll("th,td"));
        cells.forEach((c, idx) => {
          const n = normHeader(c.textContent);
          if (n.includes("ad soyad") && stuIdx < 0) stuIdx = idx;
          else if ((n === "isletme" || n.includes("isletme adi")) && bizIdx < 0) bizIdx = idx;
          else if ((n === "ogretmen" || n.includes("koordinator")) && tchIdx < 0) tchIdx = idx;
          else if ((n.includes("veli onay") || n.includes("durum")) && statusIdx < 0) statusIdx = idx;
        });
        if (stuIdx >= 0) break;
      }
      if (stuIdx < 0) stuIdx = 3;

      const entries = [];
      for (const tr of table.querySelectorAll("tbody tr")) {
        const tds = tr.querySelectorAll("td");
        if (tds.length <= stuIdx) continue;
        const stTxt = statusIdx >= 0 ? normHeader(tds[statusIdx]?.textContent || "") : "";
        // Skip explicitly rejected old transfers if status column says Reddedildi
        if (stTxt.includes("reddedildi")) continue;
        const student_name = (tds[stuIdx]?.textContent || "").replace(/\s+/g, " ").trim();
        const business_name = bizIdx >= 0 ? (tds[bizIdx]?.textContent || "").replace(/\s+/g, " ").trim() : "";
        const teacher_name = tchIdx >= 0 ? (tds[tchIdx]?.textContent || "").replace(/\s+/g, " ").trim() : "";
        if (!student_name) continue;
        entries.push({ student_name, business_name, teacher_name });
      }
      if (!entries.length) throw new Error("Tabloda onay bekleyen öğrenci satırı bulunamadı.");
      return entries;
    }

    async function handleApprovalFileSubmit(form, kind, resSel) {
      const file = form.file?.files?.[0];
      if (!file) return;
      const btn = form.querySelector('button[type="submit"]');
      const origTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "İşleniyor...";
      try {
        const entries = await parseEmesemApprovalHtmlFile(file);
        const pid = Number(body.querySelector("#appr-period-select")?.value || targetPeriodObj?.id || curActivePeriodId);
        const res = await apiFetch("/api/v1/admin/sync-approvals", {
          method: "POST",
          body: JSON.stringify({
            period_id: pid,
            kind,
            entries,
            create_missing: form.create_missing ? form.create_missing.checked : true,
            clear_others: form.clear_others.checked,
          }),
        });
        toast(`✅ ${res.matched_count} mevcut işaretlendi, ${res.created_count || 0} öğrenci döneme eklendi!`, "success");
        await refreshApprovals();
        onDataChanged();
        renderApprovalsTab(body);
        const rBox = body.querySelector(resSel);
        if (rBox) {
          rBox.innerHTML = `<div style="background:var(--success-soft); color:#065f46; padding:10px 12px; border-radius:8px; font-size:12px;">
            ✅ <strong>${res.matched_count}</strong> mevcut kayıt işaretlendi, <strong>${res.created_count || 0}</strong> bordroda olmayan öğrenci bu döneme eklendi${res.cleared_count ? `, <strong>${res.cleared_count}</strong> temizlendi` : ""}${res.removed_placeholder_count ? `, <strong>${res.removed_placeholder_count}</strong> onaylanan kaldırıldı` : ""}${res.created_users ? `, <strong>${res.created_users}</strong> yeni hesap açıldı` : ""}.
          </div>`;
        }
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = origTxt;
      }
    }

    body.querySelector("#appr-period-select")?.addEventListener("change", async (e) => {
      curSelectedPeriodId = Number(e.target.value);
      await refreshApprovals();
      renderApprovalsTab(body);
    });

    body.querySelector("#form-upload-parent-appr")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await handleApprovalFileSubmit(e.target, "parent", "#res-parent-appr");
    });

    body.querySelector("#form-upload-usta-appr")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await handleApprovalFileSubmit(e.target, "business", "#res-usta-appr");
    });

    const wireUndoBtn = (sel, kind, label) => {
      body.querySelector(sel)?.addEventListener("click", async () => {
        if (!confirm(`Bu dönemdeki tüm ${label} işaretleri ve bordroda olmayan eklenmiş satırlar geri alınsın mı?`)) return;
        try {
          const pid = Number(body.querySelector("#appr-period-select")?.value || targetPeriodObj?.id || curActivePeriodId);
          const res = await apiFetch("/api/v1/admin/approvals/clear-all", {
            method: "POST",
            body: JSON.stringify({ period_id: pid, kind }),
          });
          toast(`↩️ Geri alındı: ${res.cleared_flags} işaret temizlendi, ${res.removed_placeholders} satır kaldırıldı.`, "success");
          await refreshApprovals();
          onDataChanged();
          renderApprovalsTab(body);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    };
    wireUndoBtn("#btn-undo-parent-appr", "parent", "Veli Onayı Eksik");
    wireUndoBtn("#btn-undo-usta-appr", "business", "Usta Öğretici Onayı Eksik");

    body.querySelector("#btn-manual-appr-modal")?.addEventListener("click", () => {
      const box = openModal(`
        <div class="card-header">
          <div class="card-title">➕ Elle İsim Yapıştırarak Eksik Onay İşaretle</div>
          <button class="btn btn-ghost btn-sm" id="ma-close">✕</button>
        </div>
        <form id="ma-form">
          <div class="form-group">
            <label class="form-label">Eksik Onay Türü</label>
            <select class="select" name="kind">
              <option value="parent">⚠️ Veli Onayı Eksik</option>
              <option value="business">🛠️ Usta Öğretici Onayı Eksik</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Öğrenci İsimleri (Her satıra 1 öğrenci)</label>
            <textarea class="textarea" name="names" rows="6" placeholder="Devran BEBE&#10;Ali ŞAN" required></textarea>
          </div>
          <button type="submit" class="btn btn-danger" style="width:100%;">⚠️ İşaretle</button>
        </form>
      `);
      box.querySelector("#ma-close").onclick = closeModal;
      box.querySelector("#ma-form").onsubmit = async (e) => {
        e.preventDefault();
        const entries = e.target.names.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((student_name) => ({ student_name }));
        if (!entries.length) return;
        try {
          const pid = Number(body.querySelector("#appr-period-select")?.value || targetPeriodObj?.id || curActivePeriodId);
          const res = await apiFetch("/api/v1/admin/sync-approvals", {
            method: "POST",
            body: JSON.stringify({ period_id: pid, kind: e.target.kind.value, entries, clear_others: false }),
          });
          closeModal();
          toast(`✅ ${res.matched_count} kayıt işaretlendi!`, "success");
          await refreshApprovals();
          onDataChanged();
          renderApprovalsTab(body);
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });

    body.querySelectorAll("[data-clear-appr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const recId = Number(btn.dataset.clearAppr);
        const payload = btn.dataset.clearKind === "business" ? { business_approval_missing: false } : { parent_approval_missing: false };
        try {
          await apiFetch(`/api/v1/records/${recId}`, { method: "PUT", body: JSON.stringify(payload) });
          toast("✅ Onay eksik uyarısı kaldırıldı!", "success");
          await refreshApprovals();
          onDataChanged();
          renderApprovalsTab(body);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  }

  function renderAssignTab(body) {
    const activePeriodObj = periodsList.find((p) => p.is_active) || periodsList[0] || null;
    const targetPeriodObj = periodsList.find((p) => String(p.id) === String(curSelectedPeriodId)) || activePeriodObj;
    const activeMNum = Number(activePeriodObj?.month_num || 12);
    const nextLateMNum = activeMNum === 12 ? 1 : activeMNum + 1;
    const nextLateYear = activeMNum === 12 ? Number(activePeriodObj?.year || new Date().getFullYear()) + 1 : Number(activePeriodObj?.year || new Date().getFullYear());
    const nextLateMonthLabel = TR_MONTHS[nextLateMNum - 1];
    const nextLatePayMonthLabel = TR_MONTHS[nextLateMNum % 12];
    const payWindowStr = `${Number(schoolSettings?.pay_day_start || 1)}-${Number(schoolSettings?.pay_day_end || 6)} ${nextLatePayMonthLabel}`;
    const nextLateMonthWithWindow = `${nextLateMonthLabel} maaşları (${payWindowStr})`;
    const nextLatePeriodName = buildPeriodFolderName(nextLateYear, nextLateMNum);
    const periodOpts = periodsList
      .map((p) => `<option value="${p.id}" ${targetPeriodObj && p.id === targetPeriodObj.id ? "selected" : ""}>${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`)
      .join("");

    const teachers = assignData.teachers || [];
    const allBiz = assignData.businesses || [];
    const needle = assignSearch.trim().toLowerCase();
    const filteredBiz = allBiz.filter((b) => {
      if (assignFilter === "UNASSIGNED" && !b.unassigned) return false;
      if (assignFilter !== "ALL" && assignFilter !== "UNASSIGNED") {
        const hasT = b.students.some((s) => s.teacher_name === assignFilter);
        if (!hasT) return false;
      }
      if (!needle) return true;
      return (
        (b.business_name || "").toLowerCase().includes(needle) ||
        (b.teacher_name || "").toLowerCase().includes(needle) ||
        (b.business_phone || "").toLowerCase().includes(needle) ||
        b.students.some((s) => (s.student_name || "").toLowerCase().includes(needle))
      );
    });

    body.innerHTML = `
      <div class="card" style="margin-bottom:18px; border-color:#bbf7d0; background:linear-gradient(180deg,#ffffff,#f0fdf4);">
        <div class="card-header" style="flex-wrap:wrap; gap:8px;">
          <div>
            <div class="card-title">📥 e-MESEM İşletme-Koordinatör Öğretmen Listesi Yükle (.xls / .html)</div>
            <div style="font-size:12.5px; color:var(--text-muted);">
              e-MESEM'den aldığınız <strong>İşletme-Öğrenci / Koordinatör</strong> tablosunu yükleyin:
              <strong>1)</strong> Önce bu tablodan öğretmen & işyeri telefonunu eşler,
              <strong>2)</strong> Tabloda olmayanları bir önceki dönemden tamamlar,
              <strong>3)</strong> Hâlâ eşleşmeyenleri aşağıda size bırakır.
            </div>
          </div>
          ${
            assignData.unassigned_count > 0
              ? `<span class="badge badge-EKSIK">⚠️ ${assignData.unassigned_count} İşletme Atama Bekliyor</span>`
              : `<span class="badge badge-ONAYLANDI">✅ Tüm İşletmeler Eşleştirildi</span>`
          }
        </div>
        <form id="coord-sync-form" style="background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:14px;">
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">
            <div>
              <label class="form-label">Hedef Dönem</label>
              <select class="select" name="period_id" id="coord-period-select">${periodOpts}</select>
            </div>
            <div>
              <label class="form-label">e-MESEM Koordinatör Listesi (.xls / .html)</label>
              <input type="file" name="file" accept=".xls,.html,.htm" class="input" required />
            </div>
          </div>
          <div style="display:flex; gap:16px; flex-wrap:wrap; font-size:12.5px; margin-bottom:12px;">
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="fallback_prev" checked />
              <span>🔄 Tabloda olmayanları önceki dönem verilerinden otomatik eşle</span>
            </label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="auto_create_teachers" checked />
              <span>👨‍🏫 Yeni öğretmenler için giriş hesabı aç (ilk şifre: <strong>123456</strong>)</span>
            </label>
          </div>
          <button type="submit" class="btn btn-success">🚀 Koordinatörleri & Telefonları Otomatik Eşle</button>
        </form>
        <div id="coord-sync-result" style="margin-top:10px;"></div>
      </div>

      <div class="card">
        <div class="card-header" style="flex-wrap:wrap; gap:8px;">
          <div>
            <div class="card-title">🏢 İşletme & Koordinatör Öğretmen Kontrol Paneli (${filteredBiz.length} / ${allBiz.length} işletme)</div>
            <div style="font-size:12px; color:var(--text-muted);">
              Dönem: <strong>${esc(assignData.period_name || targetPeriodObj?.name || "")}</strong> — Herhangi bir işletmenin öğretmenini aşağıdan tek tıkla değiştirebilir, işletme adı/telefonu düzenleyebilir veya tekil öğrenci bazlı atama yapabilirsiniz.
            </div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-assign-add-teacher">➕ Yeni Öğretmen Ekle</button>
        </div>

        <div style="display:grid; grid-template-columns:1fr 220px; gap:8px; margin-bottom:12px;">
          <input class="input" id="assign-search" type="search" placeholder="🔍 İşletme, öğretmen, telefon veya öğrenci ara..." value="${esc(assignSearch)}" />
          <select class="select" id="assign-filter">
            <option value="ALL" ${assignFilter === "ALL" ? "selected" : ""}>Tüm İşletmeler (${allBiz.length})</option>
            <option value="UNASSIGNED" ${assignFilter === "UNASSIGNED" ? "selected" : ""}>⚠️ Öğretmeni Atanmamışlar (${assignData.unassigned_count || 0})</option>
            ${teachers.map((t) => `<option value="${esc(t)}" ${assignFilter === t ? "selected" : ""}>👨‍🏫 ${esc(t)}</option>`).join("")}
          </select>
        </div>

        ${
          filteredBiz.length === 0
            ? `<div class="empty-state" style="padding:28px;">Bu filtrede işletme bulunamadı.</div>`
            : `<div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>İşletme Adı</th>
                      <th>Öğrenci</th>
                      <th>İşyeri Tel</th>
                      <th style="min-width:220px;">Koordinatör Öğretmen (Değiştir)</th>
                      <th style="text-align:right;">Müdahale</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filteredBiz
                      .map((b, idx) => {
                        const rowBg = b.unassigned ? "background:#fffbeb;" : "";
                        const tOpts = [`<option value="">— Seçiniz (Atanmamış) —</option>`]
                          .concat(
                            teachers.map(
                              (t) => `<option value="${esc(t)}" ${!b.mixed_teachers && b.teacher_name === t ? "selected" : ""}>${esc(t)}</option>`
                            )
                          )
                          .concat([`<option value="__NEW__">➕ Yeni Öğretmen Yaz...</option>`])
                          .join("");
                        return `<tr style="${rowBg}">
                          <td>
                            <strong>${esc(b.business_name)}</strong>
                            ${b.unassigned ? `<div><span class="badge badge-EKSIK" style="margin-top:3px;">⚠️ Öğretmen Atanmamış</span></div>` : ""}
                            ${b.mixed_teachers ? `<div><span class="badge badge-BEKLIYOR" style="margin-top:3px;">🔀 Öğrencilerde farklı öğretmenler var</span></div>` : ""}
                          </td>
                          <td><span class="badge badge-role">${b.student_count} öğrenci</span></td>
                          <td style="font-size:12px; color:var(--text-muted); white-space:nowrap;">${esc(b.business_phone || "-")}</td>
                          <td>
                            <select class="select" data-biz-teacher-idx="${idx}" style="padding:6px 8px; font-size:12.5px;">
                              ${tOpts}
                            </select>
                          </td>
                          <td style="text-align:right; white-space:nowrap;">
                            <button type="button" class="btn btn-outline btn-sm" data-biz-students-idx="${idx}" title="Öğrenci bazlı tekil düzenleme">👁️ Öğrenciler</button>
                            <button type="button" class="btn btn-outline btn-sm" data-biz-edit-idx="${idx}" title="İşletme adı ve telefonunu düzenle">✏️ Düzenle</button>
                          </td>
                        </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </div>
    `;

    body.querySelector("#coord-period-select")?.addEventListener("change", async (e) => {
      curSelectedPeriodId = Number(e.target.value);
      await refreshAssignments();
      draw();
    });

    body.querySelector("#coord-sync-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.target;
      const file = form.file.files[0];
      if (!file) return;
      const btn = form.querySelector('button[type="submit"]');
      const pid = Number(form.period_id.value || targetPeriodObj?.id || curActivePeriodId);
      btn.disabled = true;
      btn.textContent = "Eşleştiriliyor ve telefonlar güncelleniyor...";
      try {
        const parsed = await parseCoordinatorFileInBrowser(file);
        const res = await apiFetch("/api/v1/admin/sync-coordinators", {
          method: "POST",
          body: JSON.stringify({
            period_id: pid,
            mappings: parsed.mappings,
            fallback_previous_period: form.fallback_prev.checked,
            auto_create_teachers: form.auto_create_teachers.checked,
          }),
        });
        // Also archive raw coordinator list into Drive "5 - Yüklenen Veri Kaynakları"
        try {
          const sfd = new FormData();
          sfd.append("file", file);
          sfd.append("period_id", String(pid));
          await apiFetch("/api/v1/drive/upload-source", { method: "POST", body: sfd });
        } catch (_) {}

        const resBox = body.querySelector("#coord-sync-result");
        if (resBox) {
          resBox.innerHTML = `
            <div style="background:var(--success-soft); color:#065f46; padding:12px; border-radius:10px; font-size:12.5px; line-height:1.5;">
              ✅ <strong>${esc(res.period_name)}</strong> koordinatör eşleştirmesi tamamlandı!
              <div style="margin-top:4px;">
                📋 Tablodan eşleşen: <strong>${res.matched_from_table}</strong> •
                🔄 Önceki dönemden tamamlanan: <strong>${res.matched_from_previous}</strong> •
                📱 Güncellenen işyeri teli: <strong>${res.updated_phones}</strong> •
                👨‍🏫 Yeni öğretmen hesabı: <strong>${res.created_teachers}</strong> •
                ⚠️ Atama bekleyen: <strong>${res.unmatched_count}</strong>
              </div>
              ${
                res.unmatched_businesses?.length
                  ? `<div style="margin-top:5px; color:#92400e;">⚠️ Aşağıdaki tabloda en üstte sarı olarak işaretlenen <strong>${res.unmatched_businesses.length}</strong> işletme için öğretmeni elle seçebilirsiniz.</div>`
                  : ""
              }
            </div>
          `;
        }
        toast(`✅ ${res.matched_from_table + res.matched_from_previous} kayıt eşleştirildi!`, "success");
        curSelectedPeriodId = pid;
        await refreshAssignments();
        onDataChanged();
        renderAssignTab(body);
        // Preserve result message after re-render
        const afterBox = body.querySelector("#coord-sync-result");
        if (afterBox) {
          afterBox.innerHTML = `
            <div style="background:var(--success-soft); color:#065f46; padding:12px; border-radius:10px; font-size:12.5px; line-height:1.5;">
              ✅ <strong>${esc(res.period_name)}</strong> koordinatör eşleştirmesi tamamlandı!
              Tablodan: <strong>${res.matched_from_table}</strong> • Önceki dönemden: <strong>${res.matched_from_previous}</strong> • Telefon: <strong>${res.updated_phones}</strong> • Yeni öğretmen: <strong>${res.created_teachers}</strong> • Atama bekleyen: <strong>${res.unmatched_count}</strong>.
            </div>
          `;
        }
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "🚀 Koordinatörleri & Telefonları Otomatik Eşle";
      }
    });

    body.querySelector("#assign-search")?.addEventListener("input", (e) => {
      assignSearch = e.target.value;
      renderAssignTab(body);
      const inp = body.querySelector("#assign-search");
      inp?.focus();
      inp?.setSelectionRange(inp.value.length, inp.value.length);
    });
    body.querySelector("#assign-filter")?.addEventListener("change", (e) => {
      assignFilter = e.target.value;
      renderAssignTab(body);
    });

    body.querySelector("#btn-assign-add-teacher")?.addEventListener("click", () => {
      const tName = prompt("Yeni koordinatör öğretmenin Adı Soyadı:");
      if (!tName || !tName.trim()) return;
      const clean = tName.trim();
      if (!assignData.teachers.includes(clean)) {
        assignData.teachers.push(clean);
        assignData.teachers.sort((a, b) => a.localeCompare(b, "tr"));
      }
      toast(`👨‍🏫 '${clean}' listeye eklendi; şimdi dilediğiniz işletmeye seçebilirsiniz.`, "success");
      renderAssignTab(body);
    });

    body.querySelectorAll("[data-biz-teacher-idx]").forEach((sel) => {
      sel.addEventListener("change", async (e) => {
        const b = filteredBiz[Number(sel.dataset.bizTeacherIdx)];
        if (!b) return;
        let nextT = e.target.value;
        if (nextT === "__NEW__") {
          const entered = prompt(`'${b.business_name}' için yeni koordinatör öğretmen Adı Soyadı:`);
          if (!entered || !entered.trim()) {
            renderAssignTab(body);
            return;
          }
          nextT = entered.trim();
        }
        try {
          const res = await apiFetch("/api/v1/admin/assign-business-teacher", {
            method: "POST",
            body: JSON.stringify({
              period_id: assignData.period_id || targetPeriodObj?.id,
              business_name: b.business_name,
              teacher_name: nextT,
              auto_create_teacher: true,
            }),
          });
          toast(`✅ ${b.business_name} (${res.updated_count} öğrenci) → ${nextT || "Atanmamış"}`, "success");
          await refreshAssignments();
          onDataChanged();
          renderAssignTab(body);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });

    body.querySelectorAll("[data-biz-edit-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = filteredBiz[Number(btn.dataset.bizEditIdx)];
        if (!b) return;
        const box = openModal(`
          <div class="card-header">
            <div class="card-title">✏️ İşletme Bilgilerini Düzenle</div>
            <button class="btn btn-ghost btn-sm" id="be-close">✕</button>
          </div>
          <form id="be-form">
            <div class="form-group"><label class="form-label">İşletme Adı</label><input class="input" name="new_business_name" value="${esc(b.business_name)}" required /></div>
            <div class="form-group"><label class="form-label">İşyeri Telefon (WhatsApp)</label><input class="input" name="business_phone" value="${esc(b.business_phone || "")}" placeholder="Örn: 5351234567" /></div>
            <div class="form-group">
              <label class="form-label">Koordinatör Öğretmen</label>
              <input class="input" name="teacher_name" list="be-teacher-datalist" value="${esc(b.teacher_name || "")}" placeholder="Öğretmen seçin veya yazın" />
              <datalist id="be-teacher-datalist">${teachers.map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist>
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">💾 İşletmeyi & ${b.student_count} Öğrencisini Güncelle</button>
          </form>
        `);
        box.querySelector("#be-close").onclick = closeModal;
        box.querySelector("#be-form").onsubmit = async (e) => {
          e.preventDefault();
          const f = e.target;
          try {
            await apiFetch("/api/v1/admin/assign-business-teacher", {
              method: "POST",
              body: JSON.stringify({
                period_id: assignData.period_id || targetPeriodObj?.id,
                business_name: b.business_name,
                new_business_name: f.new_business_name.value.trim(),
                business_phone: f.business_phone.value.trim(),
                teacher_name: f.teacher_name.value.trim(),
                auto_create_teacher: true,
              }),
            });
            closeModal();
            toast("✅ İşletme bilgileri güncellendi!", "success");
            await refreshAssignments();
            onDataChanged();
            renderAssignTab(body);
          } catch (err) {
            toast(err.message, "error");
          }
        };
      });
    });

    body.querySelectorAll("[data-biz-students-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = filteredBiz[Number(btn.dataset.bizStudentsIdx)];
        if (!b) return;
        const box = openModal(`
          <div class="card-header">
            <div>
              <div class="card-title">👥 ${esc(b.business_name)} (${b.student_count} öğrenci)</div>
              <div style="font-size:12px; color:var(--text-muted);">İsterseniz her öğrencinin koordinatör öğretmenini ayrı ayrı değiştirebilirsiniz.</div>
            </div>
            <button class="btn btn-ghost btn-sm" id="bs-close">✕</button>
          </div>
          <div class="table-wrap" style="max-height:400px; overflow-y:auto;">
            <table class="data-table">
              <thead><tr><th>Öğrenci</th><th>Ay</th><th>Ücret</th><th>Koordinatör Öğretmen</th></tr></thead>
              <tbody>
                ${b.students
                  .map(
                    (s) => `<tr>
                      <td><strong>${esc(s.student_name)}</strong></td>
                      <td>${esc(s.month)}</td>
                      <td>${formatTL(s.expected_amount)}</td>
                      <td>
                        <select class="select" data-stu-teacher-id="${s.id}" style="padding:5px 8px; font-size:12px;">
                          <option value="">— Atanmamış —</option>
                          ${teachers.map((t) => `<option value="${esc(t)}" ${s.teacher_name === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
                        </select>
                      </td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `, { wide: true });
        box.querySelector("#bs-close").onclick = closeModal;
        box.querySelectorAll("[data-stu-teacher-id]").forEach((sSel) => {
          sSel.addEventListener("change", async (e) => {
            try {
              await apiFetch("/api/v1/admin/assign-business-teacher", {
                method: "POST",
                body: JSON.stringify({
                  period_id: assignData.period_id || targetPeriodObj?.id,
                  record_id: Number(sSel.dataset.stuTeacherId),
                  teacher_name: e.target.value,
                }),
              });
              toast("✅ Öğrencinin koordinatör öğretmeni güncellendi!", "success");
              await refreshAssignments();
              onDataChanged();
              renderAssignTab(body);
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      });
    });
  }

  function renderDriveTab(body) {
    const ds = driveStatus || { oauth_configured: false, connected: false, email: "", local_files_count: 0, drive_files_count: 0, folders: {} };
    const f = ds.folders || {};

    body.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div class="card-title">☁️ Okul Google Drive Depolaması</div>
            ${ds.connected ? `<span class="badge badge-ONAYLANDI">🟢 Bağlı</span>` : `<span class="badge badge-BEKLIYOR">⚪ Yerel Mod</span>`}
          </div>
          <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px;">
            Google Drive hesabınızı bağladığınızda tüm yeni PDF ve fotoğraf dekontlar <strong>doğrudan sizin Google Drive hesabınıza</strong> yüklenir.
            Uygulama yalnızca kendi oluşturduğu <strong>Dekont Takip Pro - ${esc(user.school.code)}</strong> klasörüne erişir; diğer Drive dosyalarınıza kesinlikle dokunmaz.
          </p>

          ${
            ds.connected
              ? `
                <div style="background:var(--success-soft); border:1px solid #a7f3d0; color:#065f46; padding:12px 14px; border-radius:10px; margin-bottom:14px;">
                  <div><strong>Bağlı Hesap:</strong> ${esc(ds.email || "Google Hesabı")}</div>
                  <div style="font-size:12.5px; margin-top:4px;">Drive'da saklanan belge: <strong>${ds.drive_files_count}</strong> • Yerelde bekleyen: <strong>${ds.local_files_count}</strong></div>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                  ${f.root?.url ? `<a href="${esc(f.root.url)}" target="_blank" rel="noopener" class="btn btn-primary">📁 Ana Klasörü Drive'da Aç</a>` : ""}
                  ${
                    ds.local_files_count > 0
                      ? `<button type="button" class="btn btn-success" id="btn-sync-local">☁️ Yerel ${ds.local_files_count} Dosyayı Drive'a Aktar</button>`
                      : ""
                  }
                  <button type="button" class="btn btn-outline" id="btn-drive-reconnect">🔄 Yeniden Bağla</button>
                  <button type="button" class="btn btn-danger" id="btn-drive-disconnect">Bağlantıyı Kes</button>
                </div>
              `
              : `
                <div style="background:var(--surface-alt); border:1px solid var(--border); padding:14px; border-radius:10px; margin-bottom:16px; font-size:13px;">
                  <strong>Nasıl çalışır?</strong>
                  <ul style="margin:6px 0 0 18px; color:var(--text-muted);">
                    <li>Aşağıdaki butona tıklayıp okulunuzun Google hesabıyla giriş yapın.</li>
                    <li>Sistem Drive'ınızda otomatik 4 klasör oluşturur (Kontrol, Onaylananlar, Eksikler, Ret).</li>
                    <li>Öğretmen/İşletme dekont yükledikçe dosyalar anında Drive'ınıza gider; siz Onay/Eksik/Ret dedikçe klasörler arası taşınır.</li>
                  </ul>
                </div>
                <button type="button" class="btn btn-primary btn-lg" id="btn-drive-connect" ${!ds.oauth_configured ? "disabled" : ""}>
                  🔗 Google Drive Hesabımı Bağla
                </button>
                ${!ds.oauth_configured ? `<div style="font-size:12px; color:var(--danger); margin-top:8px;">Sunucuda Google OAuth yapılandırılmamış.</div>` : ""}
              `
          }
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">🗂️ Dönem Klasör Yapısı ${ds.active_period ? `(${esc(ds.active_period.name)})` : ""}</div></div>
          ${
            ds.connected && f.root?.url
              ? `
                <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:12px;">
                  İdare panelinde verdiğiniz kararlar ve yüklediğiniz Excel veri kaynakları <strong>bu dönemin</strong> Drive klasöründe toplanır:
                </p>
                <div style="display:flex; flex-direction:column; gap:8px;">
                  ${ds.school_root_url ? `<a href="${esc(ds.school_root_url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">🏛️ Okul Ana Klasörü (Dekont Takip Pro - ${esc(user.school.code)}) ↗</a>` : ""}
                  <a href="${esc(f.root.url)}" target="_blank" rel="noopener" class="btn btn-primary" style="justify-content:flex-start;">📂 Dönem Klasörü: ${esc(ds.active_period?.name || "Aktif Dönem")} ↗</a>
                  <a href="${esc(f.pending?.url || f.root.url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">🔎 1 - Kontrol Edilenler (Yeni Yüklenenler) ↗</a>
                  <a href="${esc(f.approved?.url || f.root.url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">✅ 2 - Onaylananlar (Onaylı Arşiv) ↗</a>
                  <a href="${esc(f.missing?.url || f.root.url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">⚠️ 3 - Eksikler (Tamamlayıcı Bekleyenler) ↗</a>
                  <a href="${esc(f.rejected?.url || f.root.url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">🗑️ 4 - Ret Edilenler (İptal Arşivi) ↗</a>
                  ${f.sources?.url ? `<a href="${esc(f.sources.url)}" target="_blank" rel="noopener" class="btn btn-outline" style="justify-content:flex-start;">📥 5 - Yüklenen Veri Kaynakları (Excel Dosyaları) ↗</a>` : ""}
                  ${ds.sheet_url ? `<a href="${esc(ds.sheet_url)}" target="_blank" rel="noopener" class="btn btn-success" style="justify-content:flex-start;">📊 Dekont Sonuç Tablosu (Google E-Tablo) ↗</a>` : ""}
                </div>
                ${
                  (ds.periods || []).length > 1
                    ? `<hr style="margin:14px 0; border:none; border-top:1px solid var(--border);" />
                       <div style="font-size:12.5px; font-weight:700; margin-bottom:8px;">📦 Tüm Dönem Klasörleri (${ds.periods.length})</div>
                       <div style="display:flex; flex-direction:column; gap:6px;">
                         ${ds.periods
                           .map(
                             (p) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12.5px; padding:6px 8px; background:var(--surface-alt); border-radius:8px;">
                               <span><strong>${esc(p.name)}</strong> ${p.is_active ? `<span class="badge badge-ONAYLANDI">Aktif</span>` : `<span class="badge badge-BEKLIYOR">Arşiv</span>`}</span>
                               <span style="display:flex; gap:6px;">
                                 ${p.drive_folder_url ? `<a href="${esc(p.drive_folder_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">📁 Klasör</a>` : ""}
                                 ${p.sheet_url ? `<a href="${esc(p.sheet_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">📊 Tablo</a>` : ""}
                               </span>
                             </div>`
                           )
                           .join("")}
                       </div>`
                    : ""
                }
              `
              : `<div class="empty-state" style="padding:30px 10px;">
                  <div class="empty-icon">📁</div>
                  <div>Google Drive bağlandığında dönem klasör linkleriniz burada görünecek.</div>
                </div>`
          }
        </div>
      </div>
    `;

    const startOAuth = async () => {
      try {
        const ret = encodeURIComponent(`${window.location.origin}${window.location.pathname}`);
        const res = await apiFetch(`/api/v1/drive/connect-url?return_url=${ret}`);
        window.location.href = res.auth_url;
      } catch (err) {
        toast(err.message, "error");
      }
    };

    body.querySelector("#btn-drive-connect")?.addEventListener("click", startOAuth);
    body.querySelector("#btn-drive-reconnect")?.addEventListener("click", startOAuth);

    body.querySelector("#btn-drive-disconnect")?.addEventListener("click", async () => {
      if (!confirm("Google Drive bağlantısı kesilsin mi? (Drive'daki mevcut dosyalarınız silinmez.)")) return;
      try {
        await apiFetch("/api/v1/drive/disconnect", { method: "POST" });
        toast("Google Drive bağlantısı kesildi.", "warning");
        await refreshDrive();
        onSchoolUpdated({ ...schoolSettings, drive_connected: false, drive_email: "" });
        draw();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#btn-sync-local")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Drive'a aktarılıyor...";
      try {
        const res = await apiFetch("/api/v1/drive/sync-local", { method: "POST" });
        toast(`☁️ ${res.migrated} belge başarıyla Google Drive'a aktarıldı!`, "success");
        await refreshDrive();
        draw();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    });
  }

  function renderExcelTab(body) {
    const monthOpts = [`<option value="ALL">Tüm Maaş Ayları</option>`]
      .concat((months || []).map((m) => `<option value="${esc(m)}">${esc(m)}</option>`))
      .join("");
    const activePeriodObj = periodsList.find((p) => p.is_active) || periodsList[0] || null;
    const targetPeriodObj = periodsList.find((p) => String(p.id) === String(curSelectedPeriodId)) || activePeriodObj;
    const activeMNum = Number(activePeriodObj?.month_num || 12);
    const nextLateMNum = activeMNum === 12 ? 1 : activeMNum + 1;
    const nextLateYear = activeMNum === 12 ? Number(activePeriodObj?.year || new Date().getFullYear()) + 1 : Number(activePeriodObj?.year || new Date().getFullYear());
    const nextLateMonthLabel = TR_MONTHS[nextLateMNum - 1];
    const nextLatePayMonthLabel = TR_MONTHS[nextLateMNum % 12];
    const payWindowStr = `${Number(schoolSettings?.pay_day_start || 1)}-${Number(schoolSettings?.pay_day_end || 6)} ${nextLatePayMonthLabel}`;
    const nextLateMonthWithWindow = `${nextLateMonthLabel} maaşları (${payWindowStr})`;
    const nextLatePeriodName = buildPeriodFolderName(nextLateYear, nextLateMNum);
    const now = new Date();
    const defMonthNum = now.getMonth() === 0 ? 12 : now.getMonth();
    const defYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
    const defPeriodName = buildPeriodFolderName(defYear, defMonthNum);

    const periodSelectOpts = periodsList
      .map((p) => `<option value="${p.id}" ${targetPeriodObj && p.id === targetPeriodObj.id ? "selected" : ""}>${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`)
      .join("");

    body.innerHTML = `
      <div class="card" style="margin-bottom:18px; border-color:#c7d2fe; background:linear-gradient(180deg,#ffffff,#f8faff);">
        <div class="card-header" style="flex-wrap:wrap; gap:8px;">
          <div>
            <div class="card-title">📅 Dönem Yönetimi & Yeni Dönem Başlat</div>
            <div style="font-size:12.5px; color:var(--text-muted);">
              Yeni dönem açtığınızda Google Drive'daki <strong>Dekont Takip Pro - ${esc(user.school.code)}</strong> klasörü içinde yeni dönem klasörü, 5 alt klasör (Kontrol, Onaylanan, Eksik, Ret, Veri Kaynakları) ve dönem Sonuç Tablosu otomatik oluşur.
              Önceki dönem arşivlenir (İdare ve Öğretmenler geriye dönük görür; İşletmeler yalnızca aktif dönemi görür).
            </div>
          </div>
          ${activePeriodObj ? `<span class="badge badge-ONAYLANDI">🟢 Aktif: ${esc(activePeriodObj.name)}</span>` : ""}
        </div>

        <form id="new-period-form" style="background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:14px; margin-bottom:14px;">
          <div class="np-grid" style="display:grid; grid-template-columns:110px 150px 1fr; gap:10px; margin-bottom:10px;">
            <div>
              <label class="form-label">Yıl</label>
              <select class="select" name="year" id="np-year">
                ${[2025, 2026, 2027, 2028].map((y) => `<option value="${y}" ${y === defYear ? "selected" : ""}>${y}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="form-label">Dönem Ayı</label>
              <select class="select" name="month_num" id="np-month">
                ${TR_MONTHS.map((m, idx) => `<option value="${idx + 1}" ${idx + 1 === defMonthNum ? "selected" : ""}>${String(idx + 1).padStart(2, "0")} - ${m}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="form-label">Drive Dönem Klasörü Adı (Düzenlenebilir)</label>
              <input class="input" name="name" id="np-name" value="${esc(defPeriodName)}" required />
            </div>
          </div>

          <div style="display:flex; gap:16px; flex-wrap:wrap; align-items:center; margin-bottom:12px; font-size:13px;">
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="copy_prev" id="np-copy-prev" />
              <span>Önceki dönemin öğrenci listesini kopyala (Excel yükleyecekseniz işaretsiz bırakın)</span>
            </label>
            <input class="input" type="number" step="0.01" name="new_amount_override" id="np-amt-override" placeholder="Opsiyonel yeni ücret (TL)" style="width:190px; display:none;" />
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="notify_all" />
              <span>📢 Herkese "Yeni Dönem Başladı" bildirimi gönder</span>
            </label>
          </div>
          <button type="submit" class="btn btn-primary">🚀 Yeni Dönemi Başlat & Drive Klasörlerini Oluştur</button>
        </form>

        ${
          activePeriodObj
            ? `<div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:10px; padding:12px 14px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div style="flex:1; min-width:240px; font-size:12.5px; color:#92400e; line-height:1.45;">
                  <strong>🕒 Ayın 8'i / 9'u Geçişi — Dönemi Kapat & Geç Ödeme Modu (${esc(activePeriodObj.month_label || "")} → ${esc(nextLateMonthLabel)}):</strong><br/>
                  e-MESEM girişi bitince tıklayın: <strong>${esc(activePeriodObj.name)}</strong> arşive kapanır, 2 ay önceki maaşlar tamamen kaldırılır, sadece ödenmeyen <strong>${esc(activePeriodObj.month_label || "")}</strong> kayıtları <strong>${esc(nextLatePeriodName)}</strong> dönemine geç ödeme olarak aktarılır ve yükleme yapan işletmelere <em>"Geç ödeme gerçekleştirdiğiniz için dönem kapanmıştır, ${esc(nextLateMonthWithWindow)} ile işleme alınacaktır"</em> bilgisi gösterilir.
                </div>
                <button type="button" class="btn btn-warning" id="btn-close-open-late" style="white-space:nowrap;">
                  🔒 Dönemi Kapat & ${esc(nextLateMonthLabel)} Geç Ödeme Başlat
                </button>
              </div>`
            : ""
        }

        ${
          periodsList.length > 0
            ? `<div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Dönem Klasörü</th>
                      <th>Durum</th>
                      <th>Kayıt</th>
                      <th>Google Drive</th>
                      <th style="text-align:right;">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${periodsList
                      .map(
                        (p) => `<tr>
                          <td><strong>📂 ${esc(p.name)}</strong></td>
                          <td>
                            ${p.is_active ? `<span class="badge badge-ONAYLANDI">🟢 Aktif Dönem</span>` : `<span class="badge badge-BEKLIYOR">📦 Arşiv</span>`}
                            ${p.late_collection_mode ? ` <span class="badge badge-EKSIK">🕒 Geç Ödeme Modu</span>` : ""}
                          </td>
                          <td>${p.records_count !== undefined ? `<strong>${p.records_count}</strong>` : "-"}</td>
                          <td style="white-space:nowrap;">
                            ${p.drive_folder_url ? `<a href="${esc(p.drive_folder_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">📁 Klasör</a>` : `<span style="font-size:11.5px; color:var(--text-muted);">-</span>`}
                            ${p.sheet_url ? `<a href="${esc(p.sheet_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm" style="margin-left:4px;">📊 E-Tablo</a>` : ""}
                          </td>
                          <td style="text-align:right; white-space:nowrap;">
                            <button type="button" class="btn btn-outline btn-sm" data-view-period="${p.id}">👁️ Görüntüle</button>
                            ${p.is_active ? `<button type="button" class="btn btn-outline btn-sm" data-toggle-late="${p.id}" title="Geç Ödeme uyarısını aç/kapat">${p.late_collection_mode ? "🕒 Geç Ödeme Kapat" : "🕒 Geç Ödeme Aç"}</button>` : ""}
                            ${!p.is_active ? `<button type="button" class="btn btn-primary btn-sm" data-activate-period="${p.id}">Aktif Yap</button>` : ""}
                            <button type="button" class="btn btn-outline btn-sm" data-rename-period="${p.id}" title="Dönem adını düzenle">✏️</button>
                            ${periodsList.length > 1 ? `<button type="button" class="btn btn-danger btn-sm" data-delete-period="${p.id}" title="Dönemi sil">🗑️</button>` : ""}
                          </td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
            : ""
        }
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><div class="card-title">📥 e-MESEM Devlet Katkısı (.xls) / Excel (.xlsx) Liste Yükle & Optimize Et</div></div>
          <div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; padding:10px 12px; border-radius:9px; font-size:12.5px; margin-bottom:12px;">
            <strong>🤖 Hazır Maaşlı e-MESEM Okuma & Akıllı Güncelleme:</strong>
            e-MESEM Devlet Katkısı <strong>.xls</strong> dosyasındaki <strong>Ücret</strong> sütunu doluysa maaşlar <strong>doğrudan tablodan hazır alınır</strong> (asgari ücret girmeniz gerekmez!).
            Aynı işletmedeki çift satırların ücretleri otomatik toplanır, farklı işletmeler ayrı satır olur, <strong>Gün=0 → 0 TL</strong> yazılır.
            Listeyi sonradan tekrar yüklerseniz onaylı/yüklü dekontlara dokunmadan sadece yeni/değişen kayıtları optimize eder.
          </div>
          <form id="excel-import-form">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px;">
              ${
                periodsList.length
                  ? `<div class="form-group" style="margin-bottom:0; grid-column:1 / -1;">
                      <label class="form-label">Hedef Dönem Klasörü</label>
                      <select class="select" name="period_id" id="import-period-select">${periodSelectOpts}</select>
                    </div>`
                  : ""
              }
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label">📅 Maaş Ayı</label>
                <input class="input" name="month_label" id="import-month-label" value="${esc(targetPeriodObj?.month_label || schoolSettings?.active_month || "Aralık")}" placeholder="Örn: Aralık / Ocak" required />
                <span style="font-size:11px; color:var(--text-muted);">Yüklenen dosyanın maaş ayı</span>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label">💰 Yedek Asgari Ücret (Opsiyonel)</label>
                <input class="input" type="number" step="0.01" name="min_wage_net" id="import-min-wage" value="${esc(schoolSettings?.min_wage_net || 22104.67)}" />
                <span style="font-size:11px; color:var(--text-muted);">Yalnızca dosyada Ücret boşsa kullanılır</span>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">e-MESEM (.xls / .html) veya Excel (.xlsx) Dosyası</label>
              <input type="file" name="file" accept=".xls,.xlsx,.html,.htm" class="input" required />
            </div>
            <div style="display:flex; flex-direction:column; gap:7px; margin-bottom:14px; font-size:12.5px;">
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="carry_over_unpaid" checked />
                <span><strong>🔄 Sadece bir önceki ayın yatmayan / onaylanmamış geriye dönük maaşlarını otomatik ekle</strong> (2 ay öncesi artık kapanır, taşınmaz)</span>
              </label>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="auto_match_teachers" checked />
                <span>👨‍🏫 Koordinatör öğretmenleri önceki dönemden otomatik eşleştir</span>
              </label>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="auto_create_businesses" checked />
                <span>🏢 Yeni işletmeler için otomatik giriş hesabı aç (ilk şifre: <strong>123456</strong>)</span>
              </label>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="import_users" checked />
                <span>Excel'de <strong>Ayarlar / Sayfa2</strong> varsa kullanıcıları da içeri aktar</span>
              </label>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="overwrite_status" />
                <span>Mevcut öğrencilerin onay/ret durumlarını sıfırla (önerilmez — işaretsizken onaylı dekontlar korunur)</span>
              </label>
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="notify_all" />
                <span>📢 Yükleme bitince tüm öğretmen ve işletmelere "Yeni Liste Yayınlandı" bildirimi gönder</span>
              </label>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline" id="btn-preview-import">👁️ Önizle & Maaşları Gör</button>
              <button type="submit" class="btn btn-primary">📥 Hesapla, Yükle & Optimize Et</button>
              ${periodsList.length > 1 ? `<button type="button" class="btn btn-outline btn-sm" id="btn-carry-over-only" title="Sadece bir önceki ayın onaylanmamış/yatmayan maaşlarını seçili döneme aktar (2 ay öncesi taşınmaz)">🔄 1 Ay Öncesinin Yatmayanlarını Çek</button>` : ""}
            </div>
          </form>
          <div id="import-result" style="margin-top:12px;"></div>

          <hr style="margin:18px 0; border:none; border-top:1px solid var(--border);" />
          <div class="card-header" style="margin-bottom:10px;"><div class="card-title">📢 Öğretmen ve İşletmelere Duyuru / Bildirim Gönder</div></div>
          <form id="broadcast-form">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px;">
              <select class="select" name="target_role" style="grid-column:1 / -1;">
                <option value="ALL">📢 Herkes (Tüm Öğretmen ve İşletmeler)</option>
                <option value="OGRETMEN">👨‍🏫 Tüm Öğretmenler</option>
                <option value="ISLETME">🏢 Tüm İşletmeler</option>
                <option value="UNSUBMITTED_ALL">⚠️ Dekont Yüklemeyenler — İşletme & Öğretmen (Bekliyor / Eksik / Ret)</option>
                <option value="UNSUBMITTED_ISLETME">⚠️ Sadece Dekont Yüklemeyen İşletmeler (Bekliyor / Eksik / Ret)</option>
                <option value="UNSUBMITTED_OGRETMEN">⚠️ Dekont Yüklemeyen Öğrencisi Olan Öğretmenler</option>
                <option value="ALL_INC_ADMIN">👥 Herkes (İdare dahil)</option>
              </select>
              <input class="input" name="title" placeholder="Başlık (Örn: Dekont Hatırlatması)" required />
              <select class="select" name="month" title="Dekont yüklemeyenler filtresi için maaş ayı">
                ${monthOpts}
              </select>
            </div>
            <textarea class="textarea" name="message" rows="2" placeholder="Duyuru mesajınızı yazın..." required></textarea>
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px;">
              <button type="submit" class="btn btn-primary btn-sm">📢 Bildirimi Gönder</button>
              <button type="button" class="btn btn-outline btn-sm" id="btn-admin-test-push">🔔 Bu Cihaza Push Bildirimini Aç & Test Et</button>
            </div>
          </form>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">📤 Dönem Sonuç Tablosu & Raporlar</div></div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px;">
            ${
              periodsList.length
                ? `<div class="form-group" style="margin-bottom:0;">
                    <label class="form-label">Dönem</label>
                    <select id="export-period" class="select">${periodSelectOpts}</select>
                  </div>`
                : ""
            }
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label">Maaş Ayı Filtresi</label>
              <select id="export-month" class="select">${monthOpts}</select>
            </div>
          </div>
          <div style="display:flex; flex-direction:column; gap:10px;">
            <button type="button" class="btn btn-primary" id="btn-sync-drive-sheet">☁️ Dönem Sonuç Tablosunu Drive'a Kaydet / Güncelle (E-Tablo)</button>
            <div id="drive-sheet-link-box"></div>
            <button type="button" class="btn btn-success" id="btn-export-excel">📊 Excel / CSV Raporu Bilgisayara İndir</button>
            ${!isCloudMode() ? `<button type="button" class="btn btn-outline" id="btn-export-zip">🗜️ Onaylı Dekontları ZIP İndir</button>` : ""}
          </div>

          <hr style="margin:18px 0; border:none; border-top:1px solid var(--border);" />
          <div class="card-header" style="margin-bottom:10px;"><div class="card-title">💰 Toplu Ücret Güncelleme (${esc(targetPeriodObj?.name || "Aktif Dönem")})</div></div>
          <form id="bulk-amount-form">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px;">
              <select class="select" name="mode" id="ba-mode" style="grid-column:1 / -1;">
                <option value="replace">Belirli Ücreti Değiştir (Örn: 6631.08 → 8400)</option>
                <option value="fixed">Dönemdeki Tüm Öğrencilere Sabit Ücret Ata</option>
                <option value="percent">Yüzde (%) Artış Uygula</option>
              </select>
              <input class="input" name="old_amount" id="ba-old" type="number" step="0.01" placeholder="Eski Ücret (Örn: 6631.08)" />
              <input class="input" name="new_amount" id="ba-new" type="number" step="0.01" placeholder="Yeni Ücret (TL)" />
              <input class="input" name="percent" id="ba-pct" type="number" step="0.1" placeholder="Artış % (Örn: 30)" style="display:none; grid-column:1 / -1;" />
            </div>
            <button type="submit" class="btn btn-outline btn-sm">💰 Ücretleri Toplu Güncelle</button>
          </form>

          <hr style="margin:18px 0; border:none; border-top:1px solid var(--border);" />
          <div class="card-header" style="margin-bottom:10px;"><div class="card-title">➕ Tekil Öğrenci Kaydı Ekle (${esc(targetPeriodObj?.name || "Aktif Dönem")})</div></div>
          <form id="manual-record-form">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
              <input class="input" name="student_name" placeholder="Öğrenci Adı Soyadı" required />
              <input class="input" name="business_name" placeholder="İşletme Adı" required />
              <input class="input" name="month" placeholder="Maaş Ayı (Örn: Aralık / Kasım)" value="${esc(targetPeriodObj?.month_label || "")}" required />
              <input class="input" name="expected_amount" type="number" step="0.01" placeholder="Ücret (TL)" required />
              <input class="input" name="teacher_name" placeholder="Koordinatör Öğretmen" />
              <input class="input" name="business_phone" placeholder="İşletme Tel (WhatsApp)" />
            </div>
            <button type="submit" class="btn btn-outline" style="margin-top:10px;">➕ Kaydı Bu Döneme Ekle</button>
          </form>
        </div>
      </div>
    `;

    // Wire New Period form
    const npYear = body.querySelector("#np-year");
    const npMonth = body.querySelector("#np-month");
    const npName = body.querySelector("#np-name");
    const updateSuggestedName = () => {
      if (npName) npName.value = buildPeriodFolderName(npYear.value, npMonth.value);
    };
    npYear?.addEventListener("change", updateSuggestedName);
    npMonth?.addEventListener("change", updateSuggestedName);
    body.querySelector("#np-copy-prev")?.addEventListener("change", (e) => {
      const ov = body.querySelector("#np-amt-override");
      if (ov) ov.style.display = e.target.checked ? "block" : "none";
    });

    body.querySelector("#new-period-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = f.querySelector('button[type="submit"]');
      const mNum = Number(f.month_num.value);
      const pName = f.name.value.trim();
      const pin = await promptMgmtPin({
        title: "🔐 Yeni Dönem Başlatma Onayı",
        subtitle: `'${pName}' yeni dönem olarak açılacak, önceki dönem arşive alınacak ve Google Drive'da yeni dönem klasörü + 5 alt klasör oluşturulacaktır. Devam etmek için yönetim şifresini girin.`,
        apiFetchFn: apiFetch,
      });
      if (!pin) return;
      btn.disabled = true;
      btn.textContent = "Dönem ve Drive klasörleri oluşturuluyor...";
      try {
        const res = await apiFetch("/api/v1/periods", {
          method: "POST",
          body: JSON.stringify({
            mgmt_pin: pin,
            year: Number(f.year.value),
            month_num: mNum,
            month_label: TR_MONTHS[mNum - 1],
            name: pName,
            set_active: true,
            copy_from_period_id: f.copy_prev.checked && activePeriodObj ? activePeriodObj.id : null,
            new_amount_override: f.copy_prev.checked ? f.new_amount_override.value : null,
            notify_all: f.notify_all.checked,
          }),
        });
        if (res.school) onSchoolUpdated(res.school);
        if (res.drive_error) {
          toast(`Dönem açıldı ancak Drive uyarısı: ${res.drive_error}`, "warning");
        } else {
          toast(`🚀 '${pName}' dönemi açıldı ve Drive klasörleri oluşturuldu!${res.copied_count ? ` (${res.copied_count} öğrenci kopyalandı)` : ""}`, "success");
        }
        await refreshPeriods();
        curSelectedPeriodId = res.period?.id || curActivePeriodId;
        if (onPeriodChanged) await onPeriodChanged(curSelectedPeriodId);
        draw();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "🚀 Yeni Dönemi Başlat & Drive Klasörlerini Oluştur";
      }
    });

    body.querySelectorAll("[data-view-period]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = Number(btn.dataset.viewPeriod);
        curSelectedPeriodId = pid;
        if (onPeriodChanged) await onPeriodChanged(pid);
        toast("Seçilen dönem görüntülendi.", "info");
        draw();
      });
    });

    body.querySelectorAll("[data-activate-period]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = Number(btn.dataset.activatePeriod);
        if (!confirm("Bu dönem tekrar Aktif Dönem yapılsın mı? İşletmeler yalnızca aktif dönemi görebilir.")) return;
        try {
          const res = await apiFetch(`/api/v1/periods/${pid}/activate`, { method: "POST" });
          if (res.school) onSchoolUpdated(res.school);
          await refreshPeriods();
          curSelectedPeriodId = pid;
          if (onPeriodChanged) await onPeriodChanged(pid);
          toast("✅ Aktif dönem değiştirildi!", "success");
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });

    body.querySelectorAll("[data-rename-period]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = periodsList.find((x) => Number(x.id) === Number(btn.dataset.renamePeriod));
        if (!p) return;
        const box = openModal(`
          <div class="card-header">
            <div class="card-title">✏️ Dönem Adını Düzenle</div>
            <button class="btn btn-ghost btn-sm" id="rp-close">✕</button>
          </div>
          <form id="rename-period-form">
            <div class="form-group">
              <label class="form-label">Dönem Klasör Adı</label>
              <input class="input" name="name" value="${esc(p.name)}" required />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">💾 Kaydet</button>
          </form>
        `);
        box.querySelector("#rp-close").onclick = closeModal;
        box.querySelector("#rename-period-form").onsubmit = async (e) => {
          e.preventDefault();
          const newName = e.target.name.value.trim();
          if (!newName) return;
          try {
            await apiFetch(`/api/v1/periods/${p.id}`, {
              method: "PUT",
              body: JSON.stringify({ name: newName }),
            });
            closeModal();
            toast("✅ Dönem adı güncellendi!", "success");
            await refreshPeriods();
            if (onPeriodChanged) await onPeriodChanged(curSelectedPeriodId);
            draw();
          } catch (err) {
            toast(err.message, "error");
          }
        };
      });
    });

    body.querySelector("#btn-close-open-late")?.addEventListener("click", async (e) => {
      if (!activePeriodObj) return;
      const msg =
        `'${activePeriodObj.name}' dönemi kapatılıp '${nextLatePeriodName}' için Geç Ödeme Modu başlatılacak. ` +
        `2 ay önceki maaşlar kapanır, sadece ödenmeyen ${activePeriodObj.month_label || ""} kayıtları taşınır ve işletmelere "${nextLateMonthWithWindow} ile işleme alınacaktır" uyarısı gösterilir. Devam etmek için yönetim şifresini girin.`;
      const pin = await promptMgmtPin({
        title: "🔐 Dönemi Kapat & Geç Ödeme Onayı",
        subtitle: msg,
        apiFetchFn: apiFetch,
      });
      if (!pin) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Dönem kapatılıyor & geç ödeme açılıyor...";
      try {
        const res = await apiFetch("/api/v1/periods/close-and-open-late", {
          method: "POST",
          body: JSON.stringify({
            mgmt_pin: pin,
            source_period_id: activePeriodObj.id,
            next_name: nextLatePeriodName,
          }),
        });
        toast(
          `🕒 ${res.period.name} Geç Ödeme Modu açıldı! ${res.carried_count} ödenmeyen kayıt taşındı${res.skipped_expired_older ? `, ${res.skipped_expired_older} eski ay kapatıldı` : ""}.`,
          "success"
        );
        if (res.school) {
          schoolSettings = res.school;
          onSchoolUpdated(res.school);
        }
        await refreshPeriods();
        curSelectedPeriodId = res.period.id;
        if (onPeriodChanged) await onPeriodChanged(res.period.id);
        draw();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = `🔒 Dönemi Kapat & ${nextLateMonthLabel} Geç Ödeme Başlat`;
      }
    });

    body.querySelectorAll("[data-toggle-late]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const p = periodsList.find((x) => Number(x.id) === Number(btn.dataset.toggleLate));
        if (!p) return;
        const nextVal = !Boolean(p.late_collection_mode);
        try {
          await apiFetch(`/api/v1/periods/${p.id}`, {
            method: "PUT",
            body: JSON.stringify({ late_collection_mode: nextVal }),
          });
          toast(nextVal ? "🕒 Geç Ödeme Modu açıldı!" : "✅ Geç Ödeme Modu kapatıldı (normal dönem).", "success");
          await refreshPeriods();
          if (onPeriodChanged) await onPeriodChanged(p.id);
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });

    body.querySelectorAll("[data-delete-period]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const p = periodsList.find((x) => Number(x.id) === Number(btn.dataset.deletePeriod));
        if (!p) return;
        const cnt = Number(p.records_count || 0);
        const warn = cnt > 0
          ? `'${p.name}' dönemi ve içindeki ${cnt} öğrenci kaydı SİLİNECEK!\n\nDevam etmek istediğinize emin misiniz?`
          : `'${p.name}' dönemi silinsin mi?`;
        if (!confirm(warn)) return;
        const delDrive = p.drive_folder_url
          ? confirm("Google Drive'daki dönem klasörü de çöp kutusuna taşınsın mı?\n(Tamam = Drive klasörünü de çöpe at, İptal = Sadece uygulamadan sil)")
          : false;
        try {
          const res = await apiFetch(`/api/v1/periods/${p.id}`, {
            method: "DELETE",
            body: JSON.stringify({ delete_drive_folder: delDrive }),
          });
          toast(`🗑️ '${p.name}' dönemi silindi.`, "success");
          await refreshPeriods();
          curSelectedPeriodId = res.active_period_id || curActivePeriodId;
          if (onPeriodChanged) await onPeriodChanged(curSelectedPeriodId);
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });

    body.querySelector("#ba-mode")?.addEventListener("change", (e) => {
      const m = e.target.value;
      body.querySelector("#ba-old").style.display = m === "replace" ? "block" : "none";
      body.querySelector("#ba-new").style.display = m === "percent" ? "none" : "block";
      body.querySelector("#ba-pct").style.display = m === "percent" ? "block" : "none";
    });

    body.querySelector("#bulk-amount-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const mode = f.mode.value;
      if (!confirm("Seçili dönemdeki eşleşen öğrenci ücretleri toplu olarak güncellensin mi?")) return;
      try {
        const res = await apiFetch("/api/v1/records/bulk-update-amount", {
          method: "POST",
          body: JSON.stringify({
            period_id: targetPeriodObj?.id || curActivePeriodId,
            mode,
            old_amount: f.old_amount.value ? Number(f.old_amount.value) : null,
            new_amount: f.new_amount.value ? Number(f.new_amount.value) : null,
            percent: f.percent.value ? Number(f.percent.value) : null,
          }),
        });
        toast(`💰 ${res.updated_count} öğrencinin beklenen ücreti güncellendi!`, "success");
        onDataChanged();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#import-period-select")?.addEventListener("change", (e) => {
      const p = periodsList.find((x) => String(x.id) === String(e.target.value));
      const mInp = body.querySelector("#import-month-label");
      if (p?.month_label && mInp) mInp.value = p.month_label;
    });

    async function executeSmartImport(form, parsedOverride = null) {
      const btn = form.querySelector('button[type="submit"]');
      const chosenFile = form.file.files[0];
      if (!chosenFile && !parsedOverride) {
        toast("Lütfen önce bir e-MESEM (.xls) veya Excel (.xlsx) dosyası seçin.", "warning");
        return;
      }
      const chosenPeriodId = form.period_id ? Number(form.period_id.value) : (targetPeriodObj?.id || curActivePeriodId);
      const minWageNet = parseFloat(form.min_wage_net?.value || "22104.67") || 22104.67;
      const monthLabel = (form.month_label?.value || targetPeriodObj?.month_label || "Aralık").trim();
      btn.disabled = true;
      btn.textContent = "Hesaplanıyor, optimize ediliyor ve Drive'a yedekleniyor...";
      try {
        let res;
        let sourceBackupHtml = "";
        if (isCloudMode()) {
          const parsed = parsedOverride || (await parseUploadFileInBrowser(chosenFile, {
            importUsers: form.import_users.checked,
            minWageNet,
            monthLabel,
          }));
          res = await apiFetch("/api/v1/admin/import-rows", {
            method: "POST",
            body: JSON.stringify({
              period_id: chosenPeriodId,
              min_wage_net: minWageNet,
              records: parsed.records.map(({ _grade, _ut, _days, _rate_pct, _merged_rows, ...clean }) => clean),
              users: form.import_users.checked ? parsed.users : [],
              use_default_password: true,
              force_password_change: true,
              overwrite_status: form.overwrite_status.checked,
              auto_match_teachers: form.auto_match_teachers ? form.auto_match_teachers.checked : true,
              auto_create_businesses: form.auto_create_businesses ? form.auto_create_businesses.checked : true,
              carry_over_unpaid: form.carry_over_unpaid ? form.carry_over_unpaid.checked : false,
              notify_all: form.notify_all ? form.notify_all.checked : false,
            }),
          });
          if (res.school) {
            schoolSettings = res.school;
            onSchoolUpdated(res.school);
          }
          // Archive the uploaded source .xls/.xlsx file into Drive "5 - Yüklenen Veri Kaynakları"
          if (chosenFile) {
            try {
              const sfd = new FormData();
              sfd.append("file", chosenFile);
              if (chosenPeriodId) sfd.append("period_id", String(chosenPeriodId));
              const sRes = await apiFetch("/api/v1/drive/upload-source", { method: "POST", body: sfd });
              if (sRes.link) {
                sourceBackupHtml = `<div style="margin-top:6px;">☁️ Veri kaynağı Drive'daki <strong>5 - Yüklenen Veri Kaynakları</strong> klasörüne yedeklendi: <a href="${esc(sRes.link)}" target="_blank" rel="noopener" style="text-decoration:underline; font-weight:700;">${esc(sRes.filename)} ↗</a></div>`;
              }
            } catch (_) {}
          }
          const unmatchedHtml = res.unmatched_businesses?.length
            ? `<div style="margin-top:6px; color:#92400e;">⚠️ Önceki dönemde koordinatör öğretmeni bulunmayan <strong>${res.unmatched_businesses.length} yeni işletme</strong> var: ${esc(res.unmatched_businesses.slice(0, 6).join(", "))}${res.unmatched_businesses.length > 6 ? " ..." : ""}</div>`
            : "";
          const carryHtml = res.carried_over_count > 0
            ? `<div style="margin-top:6px;">🔄 <strong>${esc(res.carried_over_source)}</strong> döneminden ödenmeyen <strong>${res.carried_over_count} geriye dönük maaş</strong> bu döneme otomatik eklendi!</div>`
            : "";
          const mergeHtml = parsed.stats?.merged_count > 0
            ? `<div style="margin-top:4px;">🔗 Aynı işletmedeki <strong>${parsed.stats.merged_count}</strong> çift satır tek maaş olarak birleştirildi.</div>`
            : "";
          body.querySelector("#import-result").innerHTML = `
            <div style="background:var(--success-soft); color:#065f46; padding:12px; border-radius:10px; font-size:12.5px; line-height:1.5;">
              ✅ <strong>${esc(res.period_name || "")}</strong> aktarımı tamamlandı!
              <div style="margin-top:4px;">
                ✨ Yeni eklenen: <strong>${res.created_records}</strong> •
                ✏️ Güncellenen: <strong>${res.updated_records}</strong> •
                ✓ Değişmeden korunan: <strong>${res.unchanged_records || 0}</strong> •
                👨‍🏫 Otomatik eşleşen öğretmen: <strong>${res.auto_matched_teachers || 0}</strong> •
                👥 Yeni kullanıcı: <strong>${res.created_users}</strong>
                ${res.notified_count ? ` • 📢 Bildirilen: <strong>${res.notified_count}</strong>` : ""}
              </div>
              ${mergeHtml}${carryHtml}${sourceBackupHtml}${unmatchedHtml}
            </div>
          `;
        } else {
          const fd = new FormData();
          fd.append("file", chosenFile);
          fd.append("import_users", form.import_users.checked ? "true" : "false");
          fd.append("overwrite_status", form.overwrite_status.checked ? "true" : "false");
          res = await apiFetch("/api/v1/admin/import-excel", { method: "POST", body: fd });
          body.querySelector("#import-result").innerHTML = `
            <div style="background:var(--success-soft); color:#065f46; padding:12px; border-radius:10px; font-size:13px;">
              ✅ Aktarım tamamlandı! Yeni kayıt: <strong>${res.created_records}</strong>, Güncellenen: <strong>${res.updated_records}</strong>, Yeni kullanıcı: <strong>${res.created_users}</strong>.
            </div>
          `;
        }
        toast("✅ Liste hesaplandı ve döneme aktarıldı!", "success");
        await refreshPeriods();
        onDataChanged();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "📥 Hesapla, Yükle & Optimize Et";
      }
    }

    body.querySelector("#excel-import-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await executeSmartImport(e.target);
    });

    body.querySelector("#btn-preview-import")?.addEventListener("click", async () => {
      const form = body.querySelector("#excel-import-form");
      const chosenFile = form?.file?.files?.[0];
      if (!chosenFile) {
        toast("Önizlemek için önce bir e-MESEM (.xls) veya Excel (.xlsx) dosyası seçin.", "warning");
        return;
      }
      const minWageNet = parseFloat(form.min_wage_net?.value || "22104.67") || 22104.67;
      const monthLabel = (form.month_label?.value || targetPeriodObj?.month_label || "Aralık").trim();
      try {
        const parsed = await parseUploadFileInBrowser(chosenFile, {
          importUsers: form.import_users.checked,
          minWageNet,
          monthLabel,
        });
        const st = parsed.stats || {};
        const box = openModal(`
          <div class="card-header">
            <div>
              <div class="card-title">👁️ Liste Önizlemesi (${st.amount_source === "table" ? "e-MESEM Hazır Ücretler" : parsed.format === "emesem" ? "e-MESEM Otomatik Hesaplama" : "Excel"})</div>
              <div style="font-size:12px; color:var(--text-muted);">Ücret Kaynağı: <strong>${st.amount_source === "table" ? "Tablodan Hazır Alındı" : `Asgari Ücret (${formatTL(minWageNet)})`}</strong> • Ay: <strong>${esc(monthLabel)}</strong> • Ham Satır: <strong>${st.raw_rows}</strong> → Net Kayıt: <strong>${st.final_rows}</strong></div>
            </div>
            <button class="btn btn-ghost btn-sm" id="pi-close">✕</button>
          </div>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px,1fr)); gap:8px; margin-bottom:12px;">
            <div class="card" style="padding:10px; text-align:center;"><div style="font-size:11px; color:var(--text-muted); font-weight:700;">ÖĞRENCİ KAYDI</div><div style="font-size:20px; font-weight:800;">${st.final_rows}</div></div>
            <div class="card" style="padding:10px; text-align:center;"><div style="font-size:11px; color:var(--text-muted); font-weight:700;">TOPLAM ÜCRET</div><div style="font-size:17px; font-weight:800; color:var(--success);">${formatTL(st.total_amount)}</div></div>
            <div class="card" style="padding:10px; text-align:center;"><div style="font-size:11px; color:var(--text-muted); font-weight:700;">BİRLEŞTİRİLEN</div><div style="font-size:20px; font-weight:800; color:var(--primary);">${st.merged_count || 0}</div></div>
            <div class="card" style="padding:10px; text-align:center;"><div style="font-size:11px; color:var(--text-muted); font-weight:700;">0 GÜN / 0 TL</div><div style="font-size:20px; font-weight:800; color:var(--warning);">${st.zero_day_count || 0}</div></div>
          </div>
          ${
            st.merged_examples?.length
              ? `<div style="background:#eef2ff; border:1px solid #c7d2fe; color:#312e81; padding:8px 12px; border-radius:8px; font-size:12px; margin-bottom:10px;">
                  <strong>🔗 Aynı işletmede birleştirilen öğrenciler:</strong> ${esc(st.merged_examples.join(" • "))}
                </div>`
              : ""
          }
          <div class="table-wrap" style="max-height:360px; overflow-y:auto; border:1px solid var(--border); border-radius:10px;">
            <table class="data-table">
              <thead><tr><th>#</th><th>Öğrenci</th><th>İşletme</th>${parsed.format === "emesem" ? "<th>Sınıf / Oran</th><th>Gün</th>" : ""}<th>Ay</th><th style="text-align:right;">Hesaplanan Ücret</th></tr></thead>
              <tbody>
                ${parsed.records
                  .map(
                    (r, i) => `<tr>
                      <td>${i + 1}</td>
                      <td><strong>${esc(r.student_name)}</strong>${r._merged_rows > 1 ? ` <span class="badge badge-MATCH">🔗 ${r._merged_rows} satır birleşti</span>` : ""}</td>
                      <td style="font-size:12px;">${esc(r.business_name)}</td>
                      ${parsed.format === "emesem" ? `<td>${esc(r._grade)}. Sınıf${r._ut ? ` <strong>${esc(r._ut)}</strong>` : ""} (%${r._rate_pct})</td><td><strong>${r._days}</strong></td>` : ""}
                      <td>${esc(r.month)}</td>
                      <td style="text-align:right; font-weight:800;">${formatTL(r.expected_amount)}</td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
          <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">
            <button type="button" class="btn btn-outline" id="pi-cancel">Kapat</button>
            <button type="button" class="btn btn-success" id="pi-confirm">✅ Onayla ve Döneme Aktar</button>
          </div>
        `, { wide: true });
        box.querySelector("#pi-close").onclick = closeModal;
        box.querySelector("#pi-cancel").onclick = closeModal;
        box.querySelector("#pi-confirm").onclick = async () => {
          closeModal();
          await executeSmartImport(form, parsed);
        };
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#btn-carry-over-only")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const form = body.querySelector("#excel-import-form");
      const chosenPeriodId = form?.period_id ? Number(form.period_id.value) : (targetPeriodObj?.id || curActivePeriodId);
      if (!confirm("Önceki dönemdeki tüm onaylanmamış/yatmayan (Bekliyor / Eksik / Ret) geriye dönük maaşlar seçili döneme aktarılsın mı?")) return;
      btn.disabled = true;
      btn.textContent = "Aktarılıyor...";
      try {
        const res = await apiFetch(`/api/v1/periods/${chosenPeriodId}/carry-over`, { method: "POST", body: JSON.stringify({}) });
        if (res.carried_count > 0) {
          toast(`🔄 ${res.source_period_name} döneminden ${res.carried_count} geriye dönük maaş eklendi!`, "success");
          await refreshPeriods();
          onDataChanged();
        } else {
          toast(`Aktarılacak yeni ödenmemiş kayıt bulunamadı (${res.source_period_name || "önceki dönem"}).`, "info");
        }
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "🔄 Önceki Dönemden Yatmayanları Çek";
      }
    });

    body.querySelector("#btn-export-excel").addEventListener("click", async () => {
      const m = body.querySelector("#export-month").value;
      const pEl = body.querySelector("#export-period");
      const pid = pEl ? pEl.value : (targetPeriodObj?.id || "");
      try {
        if (isCloudMode()) {
          const qs = new URLSearchParams({ month: m });
          if (pid) qs.set("period_id", pid);
          const data = await apiFetch(`/api/v1/records/?${qs.toString()}`);
          const rows = [["İŞLETME ADI", "Öğrenci ADI", "MAAŞ AYI", "ÜCRET", "Koor.Öğretmen", "Durum", "Açıklama", "Belge Sayısı"]];
          for (const r of data.records || []) {
            const isApprOnly = Boolean(r.is_approval_only || (r.parent_approval_missing && Number(r.expected_amount || 0) <= 0));
            const amtCell = isApprOnly ? (r.parent_approval_missing ? "Veli Onayı Eksik" : "Usta Öğr. Onayı Eksik") : r.expected_amount;
            rows.push([r.business_name, r.student_name, r.month, amtCell, r.teacher_name, r.status, r.admin_note, r.active_file_count]);
          }
          const csv = "\uFEFF" + rows.map((row) => row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
          const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
          const u = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = u;
          a.download = `Dekont_Raporu_${user.school.code}.csv`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(u), 4000);
          toast("Excel uyumlu CSV raporu indirildi!", "success");
        } else {
          await downloadFileWithAuth(`/api/v1/admin/export-excel?month=${encodeURIComponent(m)}`, "Dekont_Raporu.xlsx");
          toast("Excel raporu indiriliyor...", "success");
        }
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#btn-sync-drive-sheet")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const m = body.querySelector("#export-month").value;
      const pEl = body.querySelector("#export-period");
      const pid = pEl ? Number(pEl.value) : (targetPeriodObj?.id || null);
      btn.disabled = true;
      btn.textContent = "☁️ Dönem Sonuç Tablosu güncelleniyor...";
      try {
        const res = await apiFetch("/api/v1/drive/sync-excel", {
          method: "POST",
          body: JSON.stringify({ month: m, period_id: pid }),
        });
        toast(`✅ ${res.sheet_title || "Sonuç Tablosu"} (${res.row_count} satır) Drive'da güncellendi!`, "success");
        const linkBox = body.querySelector("#drive-sheet-link-box");
        if (linkBox && res.url) {
          linkBox.innerHTML = `<a href="${esc(res.url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm" style="width:100%;">📊 ${esc(res.sheet_title || "Sonuç Tablosu")} — Google E-Tablolarda Aç ↗</a>`;
        }
        await refreshPeriods();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "☁️ Dönem Sonuç Tablosunu Drive'a Kaydet / Güncelle (E-Tablo)";
      }
    });

    body.querySelector("#broadcast-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = f.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const res = await apiFetch("/api/v1/notifications/broadcast", {
          method: "POST",
          body: JSON.stringify({
            title: f.title.value,
            message: f.message.value,
            target_role: f.target_role.value,
            month: f.month ? f.month.value : "ALL",
            period_id: targetPeriodObj?.id || curActivePeriodId,
          }),
        });
        toast(
          `📢 Duyuru ${res.sent_count} kullanıcıya iletildi${res.push_delivered ? ` (${res.push_delivered} telefona anlık sesli push gitti!)` : " (telefon bildirimini açan cihazlara anlık düşer)"}.`,
          "success"
        );
        f.reset();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
      }
    });

    body.querySelector("#btn-admin-test-push")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await subscribeDeviceToPush(apiFetch);
        const res = await apiFetch("/api/v1/push/test", { method: "POST" });
        if (res.delivered > 0) toast("📲 Test push bildirimi gönderildi! Ekranın üstünden bildirim gelmeli.", "success");
        else toast(`Abonelik açıldı fakat push teslim edilemedi: ${res.last_error || res.last_status}`, "warning");
      } catch (err) {
        toast(err.message, "warning");
      } finally {
        btn.disabled = false;
      }
    });

    body.querySelector("#btn-export-zip")?.addEventListener("click", async () => {
      const m = body.querySelector("#export-month").value;
      try {
        await downloadFileWithAuth(`/api/v1/admin/export-zip?month=${encodeURIComponent(m)}&only_approved=true`, "Onayli_Dekontlar.zip");
        toast("Onaylı dekont arşivi (ZIP) indiriliyor...", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#manual-record-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await apiFetch("/api/v1/records/", {
          method: "POST",
          body: JSON.stringify({
            period_id: targetPeriodObj?.id || curActivePeriodId,
            student_name: f.student_name.value,
            business_name: f.business_name.value,
            month: f.month.value,
            expected_amount: parseFloat(f.expected_amount.value || "0"),
            teacher_name: f.teacher_name.value,
            business_phone: f.business_phone.value,
          }),
        });
        toast("Yeni öğrenci kaydı seçili döneme eklendi!", "success");
        f.reset();
        await refreshPeriods();
        onDataChanged();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  function renderUsersTab(body) {
    const needle = userSearch.trim().toLowerCase();
    const filteredUsers = usersList.filter((u) => {
      if (userRoleFilter !== "ALL" && u.role !== userRoleFilter) return false;
      if (!needle) return true;
      return (
        (u.username || "").toLowerCase().includes(needle) ||
        (u.full_name || "").toLowerCase().includes(needle) ||
        (u.related_name || "").toLowerCase().includes(needle)
      );
    });
    const shareUrlBase = `${window.location.origin}${window.location.pathname}?school=${encodeURIComponent(user.school.code)}`;

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px;">
        <div class="card-header" style="flex-wrap:wrap; gap:8px;">
          <div>
            <div class="card-title">👥 Okul Kullanıcıları (${filteredUsers.length} / ${usersList.length})</div>
            <div style="font-size:12px; color:var(--text-muted);">Başlangıç şifresi <strong>123456</strong>'dır; kullanıcılar ilk girişte kendi şifrelerini belirler.</div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button class="btn btn-outline btn-sm" id="btn-auto-teachers">⚡ Listeden Öğretmen Üret</button>
            <button class="btn btn-outline btn-sm" id="btn-auto-biz">⚡ Listeden İşletme Üret</button>
            <button class="btn btn-warning btn-sm" id="btn-reset-all-pass" style="background:#fef3c7; color:#92400e; border:1px solid #fcd34d;">🔄 Tüm Şifreleri Sıfırla (123456)</button>
            <button class="btn btn-primary btn-sm" id="btn-add-user">➕ Yeni Kullanıcı</button>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 180px; gap:8px; margin-bottom:12px;">
          <input class="input" id="users-search" type="search" placeholder="🔍 Kullanıcı adı, öğretmen veya işletme ara..." value="${esc(userSearch)}" />
          <select class="select" id="users-role-filter">
            <option value="ALL" ${userRoleFilter === "ALL" ? "selected" : ""}>Tüm Yetkiler</option>
            <option value="OGRETMEN" ${userRoleFilter === "OGRETMEN" ? "selected" : ""}>👨‍🏫 Öğretmenler</option>
            <option value="ISLETME" ${userRoleFilter === "ISLETME" ? "selected" : ""}>🏢 İşletmeler</option>
            <option value="IDARE" ${userRoleFilter === "IDARE" ? "selected" : ""}>🏛️ İdare</option>
          </select>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Kullanıcı Adı</th>
                <th>Ad Soyad / İlişkili İsim</th>
                <th>Yetki</th>
                <th>Şifre Durumu</th>
                <th>Son Giriş</th>
                <th style="text-align:right;">İşlem</th>
              </tr>
            </thead>
            <tbody>
              ${filteredUsers
                .map(
                  (u) => `<tr>
                    <td><strong>${esc(u.username)}</strong></td>
                    <td>${esc(u.full_name)} ${u.related_name && u.related_name !== u.full_name ? `<div style="font-size:11.5px; color:var(--text-muted);">Eşleşme: ${esc(u.related_name)}</div>` : ""}</td>
                    <td><span class="badge badge-role">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
                    <td>${u.must_change_password ? `<span class="badge badge-BEKLIYOR">🔑 İlk Şifre: 123456</span>` : `<span class="badge badge-ONAYLANDI">✓ Şifre Belirlendi</span>`}</td>
                    <td style="font-size:12px; color:var(--text-muted);">${esc(formatDate(u.last_login) || "Hiç girmedi")}</td>
                    <td style="text-align:right; white-space:nowrap;">
                      <button class="btn btn-whatsapp btn-sm" data-wa-user="${u.id}" title="Giriş bilgilerini WhatsApp'tan gönder">📲 WP</button>
                      ${u.id !== user.id ? `<button class="btn btn-outline btn-sm" data-quick-reset="${u.id}" data-uname="${esc(u.username)}" title="Şifreyi 123456 yap ve ilk girişte şifre belirlemeye zorla">🔄 123456</button>` : ""}
                      <button class="btn btn-outline btn-sm" data-edit-user="${u.id}">✏️</button>
                      ${u.id !== user.id && u.role !== "SUPER_ADMIN" ? `<button class="btn btn-danger btn-sm" data-del-user="${u.id}">Sil</button>` : ""}
                    </td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    body.querySelector("#users-search")?.addEventListener("input", (e) => {
      userSearch = e.target.value;
      renderUsersTab(body);
      const inp = body.querySelector("#users-search");
      inp?.focus();
      inp?.setSelectionRange(inp.value.length, inp.value.length);
    });
    body.querySelector("#users-role-filter")?.addEventListener("change", (e) => {
      userRoleFilter = e.target.value;
      renderUsersTab(body);
    });

    body.querySelectorAll("[data-wa-user]").forEach((btn) => {
      btn.onclick = () => {
        const u = usersList.find((x) => String(x.id) === String(btn.dataset.waUser));
        if (!u) return;
        const msg = [
          `📢 *${user.school.name} — Dekont Takip Giriş Bilgileriniz*`,
          `👤 Ad: ${u.full_name}`,
          `🏫 Okul Kodu: *${user.school.code}*`,
          `🔑 Kullanıcı Adı: *${u.username}*`,
          u.must_change_password ? `🔒 İlk Giriş Şifresi: *123456* (İlk girişte kendi şifrenizi belirleyeceksiniz)` : `🔒 Şifre: Daha önce belirlediğiniz şifre (unuttuysanız idareye yazabilirsiniz)`,
          ``,
          `🔗 *Giriş Linki:*`,
          shareUrlBase,
          ``,
          `📲 *Telefona Kurmak İçin:*`,
          `• Android: Chrome'da aç → Sağ üst ⋮ → Uygulamayı Yükle`,
          `• iPhone: Safari'de aç → Alt Paylaş (⬆️) → Ana Ekrana Ekle`,
        ].join("\n");
        const cleanPhone = String(u.phone || "").replace(/\D/g, "");
        const waPhone = cleanPhone.length === 10 ? `90${cleanPhone}` : cleanPhone.startsWith("0") ? `9${cleanPhone}` : cleanPhone;
        const waHref = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(waHref, "_blank", "noopener");
      };
    });

    body.querySelector("#btn-reset-all-pass").onclick = async () => {
      if (!confirm("Kendi hesabınız hariç okuldaki TÜM kullanıcıların şifreleri 123456 olarak sıfırlansın ve ilk girişte yeni şifre belirlemeye zorlansın mı?")) return;
      try {
        const res = await apiFetch("/api/v1/admin/users/reset-all-passwords", {
          method: "POST",
          body: JSON.stringify({ password: "123456" }),
        });
        toast(`🔄 ${res.reset_count} kullanıcının şifresi 123456 olarak sıfırlandı!`, "success");
        await refreshUsers();
        draw();
      } catch (err) {
        toast(err.message, "error");
      }
    };

    body.querySelector("#btn-add-user").onclick = () => {
      const box = openModal(`
        <div class="card-header"><div class="card-title">➕ Yeni Kullanıcı Ekle</div><button class="btn btn-ghost btn-sm" id="cl-u">✕</button></div>
        <form id="new-user-form">
          <div class="form-group"><label class="form-label">Yetki Türü</label>
            <select class="select" name="role">
              <option value="OGRETMEN">Koordinatör Öğretmen</option>
              <option value="ISLETME">İşletme</option>
              <option value="IDARE">Okul İdaresi</option>
            </select>
          </div>
          <div class="form-group"><label class="form-label">Kullanıcı Adı (Vergi No / TC / Kısa ad)</label><input class="input" name="username" required /></div>
          <div class="form-group"><label class="form-label">Başlangıç Şifresi</label><input class="input" name="password" value="123456" required /></div>
          <div class="form-group"><label class="form-label">Ad Soyad / İlişkili İsim (Excel'deki Öğretmen veya İşletme adıyla birebir aynı)</label><input class="input" name="full_name" required /></div>
          <div class="form-group"><label class="form-label">Telefon (Opsiyonel)</label><input class="input" name="phone" /></div>
          <div style="margin-bottom:14px; font-size:13px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
              <input type="checkbox" name="must_change_password" checked />
              <span>İlk girişte kendi yeni şifresini belirlesin</span>
            </label>
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;">Kaydet</button>
        </form>
      `);
      box.querySelector("#cl-u").onclick = closeModal;
      box.querySelector("#new-user-form").onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          await apiFetch("/api/v1/admin/users", {
            method: "POST",
            body: JSON.stringify({
              role: f.role.value,
              username: f.username.value,
              password: f.password.value,
              full_name: f.full_name.value,
              related_name: f.full_name.value,
              phone: f.phone.value,
              must_change_password: f.must_change_password.checked,
            }),
          });
          toast("Kullanıcı oluşturuldu!", "success");
          closeModal();
          await refreshUsers();
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    };

    const runAutoGen = async (targetRole) => {
      try {
        const res = await apiFetch("/api/v1/admin/users/auto-generate", {
          method: "POST",
          body: JSON.stringify({ target_role: targetRole, default_password: "123456" }),
        });
        toast(`${res.created_count} yeni hesap (ilk şifre: 123456) oluşturuldu!`, "success");
        await refreshUsers();
        draw();
        if (res.created?.length) {
          const box = openModal(`
            <div class="card-header"><div class="card-title">✅ Oluşturulan Giriş Bilgileri (${res.created_count})</div><button class="btn btn-ghost btn-sm" id="cl-ag">✕</button></div>
            <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">Okul Kodu: <strong>${esc(user.school.code)}</strong> • İlk girişte kullanıcılar kendi şifrelerini belirleyecektir.</p>
            <div class="table-wrap" style="max-height:380px; overflow-y:auto;">
              <table class="data-table">
                <thead><tr><th>İsim</th><th>Kullanıcı Adı</th><th>İlk Şifre</th></tr></thead>
                <tbody>${res.created.map((c) => `<tr><td>${esc(c.name)}</td><td><code>${esc(c.username)}</code></td><td><code>${esc(c.password)}</code></td></tr>`).join("")}</tbody>
              </table>
            </div>
          `, { wide: true });
          box.querySelector("#cl-ag").onclick = closeModal;
        }
      } catch (err) {
        toast(err.message, "error");
      }
    };

    body.querySelector("#btn-auto-teachers").onclick = () => runAutoGen("OGRETMEN");
    body.querySelector("#btn-auto-biz").onclick = () => runAutoGen("ISLETME");

    body.querySelectorAll("[data-quick-reset]").forEach((btn) => {
      btn.onclick = async () => {
        const uid = btn.dataset.quickReset;
        const uname = btn.dataset.uname;
        if (!confirm(`'${uname}' kullanıcısının şifresi 123456 olarak sıfırlansın ve ilk girişte yeni şifre belirlemeye zorlansın mı?`)) return;
        try {
          await apiFetch(`/api/v1/admin/users/${uid}/reset-password`, {
            method: "POST",
            body: JSON.stringify({ password: "123456" }),
          });
          toast(`🔑 '${uname}' şifresi 123456 olarak sıfırlandı!`, "success");
          await refreshUsers();
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });

    body.querySelectorAll("[data-edit-user]").forEach((btn) => {
      btn.onclick = () => {
        const u = usersList.find((x) => String(x.id) === String(btn.dataset.editUser));
        if (!u) return;
        const box = openModal(`
          <div class="card-header"><div class="card-title">✏️ Kullanıcıyı Düzenle (${esc(u.username)})</div><button class="btn btn-ghost btn-sm" id="cl-p">✕</button></div>
          <form id="rp-form">
            <div class="form-group"><label class="form-label">Kullanıcı Adı</label><input class="input" name="username" value="${esc(u.username)}" required /></div>
            <div class="form-group"><label class="form-label">Ad Soyad</label><input class="input" name="full_name" value="${esc(u.full_name)}" required /></div>
            <div class="form-group"><label class="form-label">İlişkili İsim (Excel eşleşmesi)</label><input class="input" name="related_name" value="${esc(u.related_name || u.full_name)}" required /></div>
            ${
              u.role !== "SUPER_ADMIN"
                ? `<div class="form-group"><label class="form-label">Yetki</label>
                    <select class="select" name="role">
                      <option value="OGRETMEN" ${u.role === "OGRETMEN" ? "selected" : ""}>Koordinatör Öğretmen</option>
                      <option value="ISLETME" ${u.role === "ISLETME" ? "selected" : ""}>İşletme</option>
                      <option value="IDARE" ${u.role === "IDARE" ? "selected" : ""}>Okul İdaresi</option>
                    </select>
                  </div>`
                : ""
            }
            <div class="form-group"><label class="form-label">Telefon</label><input class="input" name="phone" value="${esc(u.phone || "")}" /></div>
            <div class="form-group"><label class="form-label">Yeni Şifre (Değiştirmek istemiyorsanız boş bırakın)</label><input class="input" name="password" placeholder="Örn: 123456" minlength="4" /></div>
            <div style="margin-bottom:14px; font-size:13px;">
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input type="checkbox" name="must_change_password" ${u.must_change_password ? "checked" : ""} />
                <span>Bir sonraki girişte yeni şifre belirlesin</span>
              </label>
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">💾 Değişiklikleri Kaydet</button>
          </form>
        `);
        box.querySelector("#cl-p").onclick = closeModal;
        box.querySelector("#rp-form").onsubmit = async (e) => {
          e.preventDefault();
          const f = e.target;
          const payload = {
            username: f.username.value.trim(),
            full_name: f.full_name.value.trim(),
            related_name: f.related_name.value.trim(),
            phone: f.phone.value.trim(),
            must_change_password: f.must_change_password.checked,
          };
          if (f.role) payload.role = f.role.value;
          if (f.password.value.trim()) payload.password = f.password.value.trim();
          try {
            await apiFetch(`/api/v1/admin/users/${u.id}`, {
              method: "PUT",
              body: JSON.stringify(payload),
            });
            toast("Kullanıcı bilgileri güncellendi!", "success");
            closeModal();
            await refreshUsers();
            draw();
          } catch (err) {
            toast(err.message, "error");
          }
        };
      };
    });

    body.querySelectorAll("[data-del-user]").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("Bu kullanıcı silinsin mi?")) return;
        try {
          await apiFetch(`/api/v1/admin/users/${btn.dataset.delUser}`, { method: "DELETE" });
          toast("Kullanıcı silindi", "success");
          await refreshUsers();
          draw();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });
  }

  function renderSettingsTab(body) {
    body.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><div class="card-title">⚙️ Okul Ayarları (${esc(schoolSettings.code)})</div></div>
          <form id="school-settings-form">
            <div class="form-group"><label class="form-label">Okul Adı</label><input class="input" name="name" value="${esc(schoolSettings.name)}" required /></div>
            <div class="form-group"><label class="form-label">İl / İlçe</label><input class="input" name="city" value="${esc(schoolSettings.city || "")}" /></div>
            <div class="form-group"><label class="form-label">Varsayılan Aktif Ay</label><input class="input" name="active_month" value="${esc(schoolSettings.active_month || "")}" placeholder="Örn: Aralık" /></div>
            <div class="form-group"><label class="form-label">💰 Varsayılan Net Asgari Ücret (TL)</label><input class="input" type="number" step="0.01" name="min_wage_net" value="${esc(schoolSettings.min_wage_net || 22104.67)}" /></div>
            <div class="form-group"><label class="form-label">🔗 Veli Onayı Rehber Linki</label><input class="input" name="parent_approval_url" value="${esc(schoolSettings.parent_approval_url || "https://meb.ai/UlTnVEY")}" placeholder="https://meb.ai/UlTnVEY" /></div>
            <div class="form-group"><label class="form-label">🔗 Usta Öğretici Onayı Rehber Linki</label><input class="input" name="business_approval_url" value="${esc(schoolSettings.business_approval_url || "https://meb.ai/UlTnVEY")}" placeholder="https://meb.ai/UlTnVEY" /></div>
            <div class="form-group"><label class="form-label">🔐 Yönetim & Dönem İşlem Şifresini Değiştir (PIN)</label><input class="input" type="password" inputmode="numeric" name="mgmt_pin" placeholder="Değiştirmek istemiyorsanız boş bırakın (Varsayılan: 1907)" minlength="4" /></div>
            <div class="form-group">
              <label class="form-label">WhatsApp Bilgilendirme Mesaj Şablonu</label>
              <textarea class="textarea" rows="3" name="whatsapp_template">${esc(schoolSettings.whatsapp_template || "")}</textarea>
              <span style="font-size:11.5px; color:var(--text-muted);">Değişkenler: {ogrenci}, {isletme}, {ay}, {ucret}, {not}</span>
            </div>
            <div class="form-group">
              <label class="form-label">Maaş Ödeme Gün Aralığı (Otomatik Kontrol — Takip Eden Ay)</label>
              <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                <input class="input" type="number" min="1" max="28" name="pay_day_start" value="${esc(schoolSettings.pay_day_start ?? 1)}" placeholder="Başlangıç (1)" />
                <input class="input" type="number" min="1" max="31" name="pay_day_end" value="${esc(schoolSettings.pay_day_end ?? 8)}" placeholder="Bitiş (8)" />
              </div>
              <span style="font-size:11.5px; color:var(--text-muted);">Örn: 1 - 8 → Kasım maaşı 1-8 Aralık arasında yattıysa dönem kontrolünden geçer.</span>
            </div>
            <div style="margin-bottom:12px;">
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:700;">
                <input type="checkbox" name="auto_approve_enabled" ${schoolSettings.auto_approve_enabled ? "checked" : ""} />
                <span>🤖 Yükleme Anında Otomatik Onay (4/4 geçen PDF dekontları anında Onaylandı yap)</span>
              </label>
            </div>
            <div style="margin-bottom:16px;">
              <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:700;">
                <input type="checkbox" name="submission_open" ${schoolSettings.submission_open ? "checked" : ""} />
                <span>Dekont Yükleme Sistemi AÇIK (Kapatılırsa öğretmen ve işletmeler yükleme yapamaz)</span>
              </label>
            </div>
            <button type="submit" class="btn btn-primary">💾 Ayarları Kaydet</button>
          </form>
        </div>

        <div class="card" style="text-align:center;">
          <div class="card-header"><div class="card-title">📱 Öğretmen & İşletme Hızlı Mobil Erişim (QR)</div></div>
          <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:14px;">
            Telefon kamerasından bu QR kodu okutarak doğrudan okulunuza bağlanın ve tarayıcıdan <strong>"Ana Ekrana Ekle"</strong> diyerek uygulama gibi kurun (Android'de WhatsApp Paylaş menüsüne otomatik eklenir).
          </p>
          <div id="qr-img-box" style="margin:12px auto; min-height:200px; display:flex; align-items:center; justify-content:center;">QR yükleniyor...</div>
          ${netInfo ? `<div style="background:var(--surface-alt); padding:10px; border-radius:8px; font-size:13px; word-break:break-all;"><code>${esc(netInfo.share_url)}</code></div>` : ""}
        </div>
      </div>
    `;

    body.querySelector("#school-settings-form").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const res = await apiFetch("/api/v1/admin/school", {
          method: "PUT",
          body: JSON.stringify({
            name: f.name.value,
            city: f.city.value,
            active_month: f.active_month.value,
            min_wage_net: parseFloat(f.min_wage_net?.value || "22104.67") || 22104.67,
            parent_approval_url: f.parent_approval_url?.value?.trim() || "https://meb.ai/UlTnVEY",
            business_approval_url: f.business_approval_url?.value?.trim() || "https://meb.ai/UlTnVEY",
            ...(f.mgmt_pin?.value?.trim() ? { mgmt_pin: f.mgmt_pin.value.trim() } : {}),
            whatsapp_template: f.whatsapp_template.value,
            submission_open: f.submission_open.checked,
            auto_approve_enabled: f.auto_approve_enabled.checked,
            pay_day_start: Number(f.pay_day_start.value || 1),
            pay_day_end: Number(f.pay_day_end.value || 8),
          }),
        });
        schoolSettings = res.school;
        onSchoolUpdated(res.school);
        toast("Okul ayarları kaydedildi!", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    };

    if (isCloudMode()) {
      const qrBox = body.querySelector("#qr-img-box");
      if (qrBox && netInfo?.share_url) {
        qrBox.innerHTML = `
          <div style="display:flex; flex-direction:column; gap:10px; align-items:center; width:100%;">
            <div style="font-size:48px;">📱</div>
            <p style="font-size:13px; color:var(--text-muted); max-width:340px;">
              Aşağıdaki linki öğretmenlere ve işletmelere WhatsApp'tan gönderebilirsiniz. Linki açınca okul kodunuz otomatik dolu gelir!
            </p>
            <button type="button" class="btn btn-primary" id="btn-copy-share-url">📋 Okul Giriş Linkini Kopyala</button>
          </div>
        `;
        qrBox.querySelector("#btn-copy-share-url")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(netInfo.share_url);
            toast("Okul giriş linki panoya kopyalandı!", "success");
          } catch (_) {
            toast(netInfo.share_url, "info");
          }
        });
      }
    } else {
      fetchAuthorizedBlobUrl("/api/v1/admin/network-qr")
        .then((url) => {
          const qrBox = body.querySelector("#qr-img-box");
          if (qrBox) qrBox.innerHTML = `<img src="${url}" alt="QR Kod" style="width:210px; height:210px; border-radius:10px; border:1px solid var(--border);" />`;
        })
        .catch(() => {});
    }
  }

  function renderSchoolsTab(body) {
    body.innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">🌐 Platformdaki Tüm Okullar (SaaS)</div></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Okul Kodu</th><th>Okul Adı</th><th>Şehir</th><th>Durum</th><th>Kayıt</th><th>Kullanıcı</th></tr></thead>
            <tbody>
              ${schoolsAll
                .map(
                  (s) => `<tr>
                    <td><code>${esc(s.code)}</code></td>
                    <td><strong>${esc(s.name)}</strong></td>
                    <td>${esc(s.city || "-")}</td>
                    <td>${s.submission_open ? `<span class="badge badge-ONAYLANDI">AÇIK</span>` : `<span class="badge badge-RET">KAPALI</span>`}</td>
                    <td>${s.records_count}</td>
                    <td>${s.users_count}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  await Promise.all([refreshSettings(), refreshPeriods()]);
  if (subTab === "assign") await refreshAssignments();
  if (subTab === "approvals") await refreshApprovals();
  if (subTab === "drive") await refreshDrive();
  if (subTab === "users") await refreshUsers();
  if (subTab === "schools") await refreshSchools();
  draw();
}
