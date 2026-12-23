import { apiFetch, fetchAuthorizedBlobUrl, getRecordDetailCached, invalidateRecordCache } from "./api.js";
import { verifyPdfFileInBrowser } from "./pdf_verify_browser.js";
import { renderPdfIntoContainer } from "./pdf_canvas_viewer.js";
import {
  closeModal,
  consumeSharedFilesFromCache,
  esc,
  formatBytes,
  formatDate,
  formatTL,
  openModal,
  ROLE_LABELS,
  statusBadge,
  toast,
} from "./utils.js";

export async function renderPortal(container, { user, initialSharedFiles = [], onSharedConsumed, onLogout }) {
  let state = {
    statusFilter: "ACTIONABLE", // ACTIONABLE (Bekliyor+Eksik+Ret), ALL, KONTROL, ONAYLANDI
    month: "ALL",
    business: "ALL",
    q: "",
    records: [],
    counts: {},
    filters: { months: [], businesses: [] },
    submissionOpen: user.school?.submission_open ?? true,
    sharedFiles: [...initialSharedFiles],
    loading: true,
  };

  if (state.sharedFiles.length === 0) {
    const shared = await consumeSharedFilesFromCache();
    if (shared.length > 0) {
      state.sharedFiles = shared;
      toast(`${shared.length} paylaşılan dekont yüklendi! Aşağıdan öğrenci seçin.`, "success");
    }
  }

  async function loadData() {
    state.loading = true;
    draw();
    try {
      const params = new URLSearchParams();
      if (state.statusFilter !== "ALL") params.set("status", state.statusFilter);
      if (state.month !== "ALL") params.set("month", state.month);
      if (state.business !== "ALL") params.set("business", state.business);
      const data = await apiFetch(`/api/v1/records/?${params.toString()}`);
      state.records = data.records || [];
      state.counts = data.counts || {};
      state.filters = data.filters || { months: [], businesses: [] };
      state.submissionOpen = data.submission_open;
    } catch (err) {
      toast(err.message, "error");
    } finally {
      state.loading = false;
      draw();
    }
  }

  async function uploadFilesForRecord(rec, filesArray) {
    if (!filesArray || filesArray.length === 0) return;
    try {
      const fd = new FormData();
      const verifications = [];
      toast(`${rec.student_name} için dekont analiz ediliyor ve yükleniyor...`, "info");
      for (const f of filesArray) {
        fd.append("files", f);
        if ((f.type || "").includes("pdf") || (f.name || "").toLowerCase().endsWith(".pdf")) {
          const v = await verifyPdfFileInBrowser(f, {
            studentName: rec.student_name,
            businessName: rec.business_name,
            monthStr: rec.month,
            expectedAmount: rec.expected_amount,
            payDayStart: user.school?.pay_day_start || 1,
            payDayEnd: user.school?.pay_day_end || 8,
          });
          verifications.push(v);
        } else {
          verifications.push(null);
        }
      }
      fd.append("verifications", JSON.stringify(verifications));
      const res = await apiFetch(`/api/v1/files/upload/${rec.id}`, { method: "POST", body: fd });
      invalidateRecordCache(rec.id);
      state.sharedFiles = [];
      if (onSharedConsumed) onSharedConsumed();
      if (res.auto_approved) {
        toast(`⚡ ${rec.student_name}: 4/4 otomatik doğrulandı ve ANINDA ONAYLANDI!`, "success");
      } else {
        toast(`✅ ${rec.student_name} için ${res.uploaded_count} belge başarıyla yüklendi!`, "success");
      }
      await loadData();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function openPreviewModal(rec) {
    const box = openModal(`<div class="empty-state">Belgeler yükleniyor...</div>`, { wide: true });
    try {
      const detail = await getRecordDetailCached(rec.id, true);
      const active = detail.active_files || [];
      const rejected = detail.rejected_files || [];
      box.innerHTML = `
        <div class="card-header">
          <div>
            <div class="card-title">${esc(rec.student_name)} — ${statusBadge(rec.status)}</div>
            <div style="font-size:12.5px; color:var(--text-muted);">${esc(rec.business_name)} • ${esc(rec.month)} • ${formatTL(rec.expected_amount)}</div>
          </div>
          <button class="btn btn-ghost btn-sm" id="close-prev">✕</button>
        </div>
        ${rec.admin_note ? `<div class="card-note-box" style="margin-bottom:14px;">💬 İdare Notu: ${esc(rec.admin_note)}</div>` : ""}
        <div id="portal-files-wrap" style="display:flex; flex-direction:column; gap:14px;">
          ${
            active.length === 0
              ? `<div class="empty-state" style="padding:20px;">Aktif belge yok.</div>`
              : active
                  .map(
                    (f) => `
                  <div class="card" style="padding:12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:6px;">
                      <strong>📄 ${esc(f.original_name)}</strong>
                      <span style="font-size:12px; color:var(--text-muted);">${formatBytes(f.file_size)} • ${esc(formatDate(f.created_at))}</span>
                    </div>
                    <div class="portal-file-slot" data-file-id="${f.id}" data-is-pdf="${f.is_pdf ? "1" : "0"}" style="min-height:240px; display:flex; align-items:center; justify-content:center; background:#f1f5f9; border-radius:8px; overflow:hidden;">
                      Önizleme yükleniyor...
                    </div>
                  </div>`
                  )
                  .join("")
          }
          ${
            rejected.length
              ? `<div style="font-size:12.5px; color:var(--danger); font-weight:700;">❌ Reddedilen Belgeler (${rejected.length}): ${rejected.map((r) => esc(r.original_name)).join(", ")}</div>`
              : ""
          }
        </div>
      `;
      box.querySelector("#close-prev").onclick = closeModal;

      box.querySelectorAll(".portal-file-slot").forEach(async (slot) => {
        try {
          const url = await fetchAuthorizedBlobUrl(`/api/v1/files/${slot.dataset.fileId}/content`);
          if (slot.dataset.isPdf === "1") {
            await renderPdfIntoContainer(slot, url, { fileName: `dekont_${slot.dataset.fileId}.pdf`, compact: true });
          } else {
            slot.innerHTML = `<img src="${url}" style="max-width:100%; max-height:460px; object-fit:contain;" />`;
          }
        } catch (err) {
          slot.textContent = "Önizleme açılamadı.";
        }
      });
    } catch (err) {
      toast(err.message, "error");
      closeModal();
    }
  }

  function visibleRecords() {
    const needle = state.q.trim().toLowerCase();
    if (!needle) return state.records;
    return state.records.filter(
      (r) =>
        (r.student_name || "").toLowerCase().includes(needle) ||
        (r.business_name || "").toLowerCase().includes(needle) ||
        (r.admin_note || "").toLowerCase().includes(needle)
    );
  }

  function draw() {
    const c = state.counts || {};
    const actionableCount = (c.BEKLIYOR || 0) + (c.EKSIK || 0) + (c.RET || 0);
    const list = visibleRecords();

    const monthOpts = [`<option value="ALL">Tüm Aylar</option>`]
      .concat((state.filters.months || []).map((m) => `<option value="${esc(m)}" ${m === state.month ? "selected" : ""}>${esc(m)}</option>`))
      .join("");
    const bizOpts = [`<option value="ALL">Tüm İşletmeler</option>`]
      .concat((state.filters.businesses || []).map((b) => `<option value="${esc(b)}" ${b === state.business ? "selected" : ""}>${esc(b)}</option>`))
      .join("");

    container.innerHTML = `
      <div class="portal-shell">
        <header class="portal-header">
          <div style="display:flex; align-items:center; gap:12px;">
            <img src="./icon.svg" alt="" style="width:36px; height:36px; border-radius:8px;" />
            <div>
              <div style="font-weight:800; font-size:15px;">${esc(user.school?.name || "Dekont Takip Pro")}</div>
              <div style="font-size:12px; color:#94a3b8;">${esc(user.full_name)} • ${esc(ROLE_LABELS[user.role] || user.role)}</div>
            </div>
          </div>
          <div style="display:flex; gap:8px;">
            <button class="btn btn-outline btn-sm" id="portal-refresh" style="background:rgba(255,255,255,0.1); color:#fff; border-color:rgba(255,255,255,0.2);">🔄 Yenile</button>
            <button class="btn btn-danger btn-sm" id="portal-logout">Çıkış</button>
          </div>
        </header>

        <main class="portal-body">
          ${
            !state.submissionOpen
              ? `<div class="closed-banner">🔒 Dekont toplama dönemi okul idaresi tarafından şu an kapatılmıştır. Mevcut durumlarınızı görüntüleyebilirsiniz.</div>`
              : ""
          }

          ${
            state.sharedFiles.length > 0
              ? `<div class="shared-banner">
                  <div>
                    <div style="font-weight:800; font-size:15px;">📲 Paylaşılan Dekont Gönderime Hazır!</div>
                    <div style="font-size:12.5px; opacity:0.92;">${state.sharedFiles.map((f) => esc(f.name)).join(", ")} — Aşağıdaki öğrenci kartından <strong>"Paylaşılanı Gönder"</strong> butonuna dokunun.</div>
                  </div>
                  <button class="btn btn-sm" id="clear-shared" style="background:rgba(255,255,255,0.2); color:#fff;">İptal</button>
                </div>`
              : ""
          }

          <div class="kpi-grid" style="margin-bottom:16px;">
            <div class="kpi-card" data-pstatus="ACTIONABLE" style="${state.statusFilter === "ACTIONABLE" ? "border-color:var(--primary);" : ""}">
              <div class="kpi-label">⚡ Yükleme Bekleyen</div>
              <div class="kpi-value" style="color:var(--warning);">${actionableCount}</div>
              <div class="kpi-sub">Bekliyor, Eksik ve Ret</div>
            </div>
            <div class="kpi-card" data-pstatus="KONTROL" style="${state.statusFilter === "KONTROL" ? "border-color:var(--primary);" : ""}">
              <div class="kpi-label">🔎 İdare Kontrolünde</div>
              <div class="kpi-value" style="color:var(--info);">${c.KONTROL || 0}</div>
              <div class="kpi-sub">Onay bekleniyor</div>
            </div>
            <div class="kpi-card" data-pstatus="ONAYLANDI" style="${state.statusFilter === "ONAYLANDI" ? "border-color:var(--primary);" : ""}">
              <div class="kpi-label">✅ Onaylanan</div>
              <div class="kpi-value" style="color:var(--success);">${c.ONAYLANDI || 0}</div>
              <div class="kpi-sub">İşlemi tamamlanan</div>
            </div>
            <div class="kpi-card" data-pstatus="ALL" style="${state.statusFilter === "ALL" ? "border-color:var(--primary);" : ""}">
              <div class="kpi-label">📋 Tüm Öğrenciler</div>
              <div class="kpi-value">${c.ALL || 0}</div>
              <div class="kpi-sub">Toplam kayıt</div>
            </div>
          </div>

          <div class="card" style="padding:14px; margin-bottom:16px;">
            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:10px;">
              <input class="input" id="portal-search" type="search" placeholder="🔍 Öğrenci veya işletme ara..." value="${esc(state.q)}" />
              <select class="select" id="portal-month">${monthOpts}</select>
              ${user.role !== "ISLETME" ? `<select class="select" id="portal-biz">${bizOpts}</select>` : ""}
            </div>
          </div>

          ${
            state.loading
              ? `<div class="empty-state">Liste yükleniyor...</div>`
              : list.length === 0
              ? `<div class="card empty-state"><div class="empty-icon">🎉</div><h3>Bu kategoride bekleyen kayıt yok!</h3></div>`
              : `<div class="portal-grid">
                  ${list
                    .map((r) => {
                      const cls =
                        r.status === "EKSIK"
                          ? "needs-action"
                          : r.status === "RET"
                          ? "rejected"
                          : r.status === "ONAYLANDI"
                          ? "approved"
                          : "";
                      const canUpload = state.submissionOpen && r.status !== "ONAYLANDI";
                      return `
                        <div class="student-card ${cls}" data-card-id="${r.id}">
                          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                            <div>
                              <div style="font-size:15.5px; font-weight:800;">${esc(r.student_name)}</div>
                              <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">🏢 ${esc(r.business_name)}</div>
                            </div>
                            ${statusBadge(r.status)}
                          </div>

                          <div style="display:flex; justify-content:space-between; font-size:13px; background:var(--surface-alt); padding:8px 10px; border-radius:8px;">
                            <span>📅 <strong>${esc(r.month)}</strong></span>
                            <span>💰 <strong>${formatTL(r.expected_amount)}</strong></span>
                            <span>📎 ${r.active_file_count} belge</span>
                          </div>

                          ${r.admin_note ? `<div class="card-note-box">💬 İdare Notu: ${esc(r.admin_note)}</div>` : ""}

                          <div style="display:flex; gap:8px; margin-top:auto; flex-wrap:wrap;">
                            ${
                              r.active_file_count > 0 || r.rejected_file_count > 0
                                ? `<button type="button" class="btn btn-outline btn-sm" data-view-rec="${r.id}">👁️ Belgeler (${r.active_file_count})</button>`
                                : ""
                            }
                            ${
                              canUpload && state.sharedFiles.length > 0
                                ? `<button type="button" class="btn btn-success btn-sm" style="flex:1;" data-send-shared="${r.id}">🚀 Paylaşılanı Gönder</button>`
                                : canUpload
                                ? `<label class="btn btn-primary btn-sm" style="flex:1; cursor:pointer;">
                                     📤 Dekont Yükle (PDF / Foto)
                                     <input type="file" accept=".pdf,image/*" multiple data-upload-rec="${r.id}" style="display:none;" />
                                   </label>`
                                : `<span style="font-size:12px; color:var(--text-muted); align-self:center;">${r.status === "ONAYLANDI" ? "Onay tamamlandı" : "Yükleme kapalı"}</span>`
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join("")}
                </div>`
          }
        </main>
      </div>
    `;

    container.querySelector("#portal-refresh")?.addEventListener("click", loadData);
    container.querySelector("#portal-logout")?.addEventListener("click", onLogout);
    container.querySelector("#clear-shared")?.addEventListener("click", () => {
      state.sharedFiles = [];
      draw();
    });

    container.querySelectorAll("[data-pstatus]").forEach((el) => {
      el.addEventListener("click", () => {
        state.statusFilter = el.dataset.pstatus;
        loadData();
      });
    });

    container.querySelector("#portal-search")?.addEventListener("input", (e) => {
      state.q = e.target.value;
      draw();
      const inp = container.querySelector("#portal-search");
      inp?.focus();
      inp?.setSelectionRange(inp.value.length, inp.value.length);
    });
    container.querySelector("#portal-month")?.addEventListener("change", (e) => {
      state.month = e.target.value;
      loadData();
    });
    container.querySelector("#portal-biz")?.addEventListener("change", (e) => {
      state.business = e.target.value;
      loadData();
    });

    container.querySelectorAll("[data-view-rec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = state.records.find((r) => r.id === Number(btn.dataset.viewRec));
        if (rec) openPreviewModal(rec);
      });
    });

    container.querySelectorAll("[data-upload-rec]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const rec = state.records.find((r) => r.id === Number(inp.dataset.uploadRec));
        if (rec && inp.files?.length) uploadFilesForRecord(rec, Array.from(inp.files));
      });
    });

    container.querySelectorAll("[data-send-shared]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = state.records.find((r) => r.id === Number(btn.dataset.sendShared));
        if (rec) uploadFilesForRecord(rec, state.sharedFiles);
      });
    });
  }

  await loadData();
}
