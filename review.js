import {
  apiFetch,
  fetchAuthorizedBlobUrl,
  getRecordDetailCached,
  invalidateRecordCache,
  prefetchRecord,
} from "./api.js";
import { verifyPdfFileInBrowser } from "./pdf_verify_browser.js";
import { renderPdfIntoContainer } from "./pdf_canvas_viewer.js";
import {
  buildWhatsAppUrl,
  closeModal,
  esc,
  formatBytes,
  formatDate,
  formatTL,
  openModal,
  statusBadge,
  toast,
} from "./utils.js";

const QUICK_NOTES = [
  "Tutar eksik yatırılmış",
  "Öğrenci adı dekontta görünmüyor",
  "Yanlış ay dekontu",
  "Belge okunaksız / bulanık",
  "İkinci taksit dekontu eksik",
];

export function createReviewController({
  user,
  statusFilter,
  selectedMonth,
  selectedPeriodId,
  records,
  filters,
  onCountsUpdated,
  onRecordMutated,
  onFiltersChanged,
}) {
  let state = {
    statusFilter,
    selectedMonth: selectedMonth || "ALL",
    selectedTeacher: "ALL",
    searchQuery: "",
    records: records || [],
    selectedRecordId: null,
    detail: null,
    showRejectedTab: statusFilter === "RET",
    fileIndex: 0,
    zoom: 1,
    rotation: 0,
    busy: false,
    loadingDetail: false,
    mobileDetailOpen: false,
  };

  let rootEl = null;
  const isMobileViewport = () => window.innerWidth <= 960;

  function filteredRecords() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.records.filter((r) => {
      if (state.selectedTeacher !== "ALL" && r.teacher_name !== state.selectedTeacher) return false;
      if (!q) return true;
      return (
        (r.student_name || "").toLowerCase().includes(q) ||
        (r.business_name || "").toLowerCase().includes(q) ||
        (r.teacher_name || "").toLowerCase().includes(q) ||
        (r.admin_note || "").toLowerCase().includes(q)
      );
    });
  }

  function currentFiles() {
    if (!state.detail) return [];
    return state.showRejectedTab ? state.detail.rejected_files || [] : state.detail.active_files || [];
  }

  function mount(container) {
    rootEl = container;
    renderAll();
    const list = filteredRecords();
    if (list.length > 0 && !isMobileViewport()) {
      selectRecord(list[0].id);
    }
  }

  async function selectRecord(recordId, { forceRefresh = false } = {}) {
    state.selectedRecordId = recordId;
    state.mobileDetailOpen = true;
    state.loadingDetail = true;
    state.fileIndex = 0;
    state.zoom = 1;
    state.rotation = 0;
    rootEl?.querySelector(".review-workspace")?.classList.add("mobile-detail-open");
    if (isMobileViewport()) {
      document.body.classList.add("mobile-viewer-open");
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    renderQueueSelection();
    renderViewerPane();

    try {
      const detail = await getRecordDetailCached(recordId, forceRefresh);
      if (state.selectedRecordId !== recordId) return; // User clicked another student fast
      state.detail = detail;
      const activeLen = (detail.active_files || []).length;
      const rejLen = (detail.rejected_files || []).length;
      state.showRejectedTab = state.statusFilter === "RET" && rejLen > 0 ? true : activeLen === 0 && rejLen > 0;
      state.fileIndex = 0;
      state.loadingDetail = false;
      renderViewerPane();
      await loadCurrentFileIntoStage();

      // Prefetch the NEXT record in queue silently for 0ms transitions!
      const list = filteredRecords();
      const idx = list.findIndex((r) => r.id === recordId);
      if (idx >= 0 && idx + 1 < list.length) {
        prefetchRecord(list[idx + 1].id);
      }
    } catch (err) {
      state.loadingDetail = false;
      toast(err.message, "error");
      renderViewerPane();
    }
  }

  async function loadCurrentFileIntoStage() {
    const stage = rootEl?.querySelector("#doc-stage-content");
    if (!stage) return;
    const files = currentFiles();
    const file = files[state.fileIndex];
    if (!file) {
      stage.innerHTML = `<div class="empty-state"><div class="empty-icon">📂</div><div>Bu sekmede fiziksel belge bulunmuyor.</div></div>`;
      return;
    }

    stage.innerHTML = `<div class="empty-state">Belge yükleniyor...</div>`;
    try {
      const blobUrl = await fetchAuthorizedBlobUrl(`/api/v1/files/${file.id}/content`);
      // Verify user hasn't switched away
      const latestFiles = currentFiles();
      if (!latestFiles[state.fileIndex] || latestFiles[state.fileIndex].id !== file.id) return;

      if (file.is_pdf) {
        await renderPdfIntoContainer(stage, blobUrl, { fileName: file.original_name || "dekont.pdf" });
      } else {
        stage.innerHTML = `
          <div class="img-toolbar">
            <button type="button" id="btn-zoom-out" title="Uzaklaştır">➖</button>
            <button type="button" id="btn-zoom-reset" title="Sıfırla">${Math.round(state.zoom * 100)}%</button>
            <button type="button" id="btn-zoom-in" title="Yakınlaştır">➕</button>
            <button type="button" id="btn-rot-left" title="Sola 90° Döndür">↺</button>
            <button type="button" id="btn-rot-right" title="Sağa 90° Döndür">↻</button>
            <button type="button" id="btn-open-tab" title="Yeni Sekmede Aç">↗️</button>
          </div>
          <div class="img-canvas-wrap" id="img-canvas-wrap">
            <img id="viewer-img" src="${blobUrl}" alt="${esc(file.original_name)}" style="transform: scale(${state.zoom}) rotate(${state.rotation}deg);" />
          </div>
        `;

        const applyTransform = () => {
          const img = stage.querySelector("#viewer-img");
          const lbl = stage.querySelector("#btn-zoom-reset");
          if (img) img.style.transform = `scale(${state.zoom}) rotate(${state.rotation}deg)`;
          if (lbl) lbl.textContent = `${Math.round(state.zoom * 100)}%`;
        };

        stage.querySelector("#btn-zoom-in")?.addEventListener("click", () => {
          state.zoom = Math.min(4, +(state.zoom + 0.25).toFixed(2));
          applyTransform();
        });
        stage.querySelector("#btn-zoom-out")?.addEventListener("click", () => {
          state.zoom = Math.max(0.4, +(state.zoom - 0.25).toFixed(2));
          applyTransform();
        });
        stage.querySelector("#btn-zoom-reset")?.addEventListener("click", () => {
          state.zoom = 1;
          state.rotation = 0;
          applyTransform();
        });
        stage.querySelector("#btn-rot-left")?.addEventListener("click", () => {
          state.rotation = (state.rotation - 90) % 360;
          applyTransform();
        });
        stage.querySelector("#btn-rot-right")?.addEventListener("click", () => {
          state.rotation = (state.rotation + 90) % 360;
          applyTransform();
        });
        stage.querySelector("#btn-open-tab")?.addEventListener("click", () => {
          window.open(blobUrl, "_blank");
        });
        stage.querySelector("#img-canvas-wrap")?.addEventListener("wheel", (e) => {
          if (e.ctrlKey || true) {
            e.preventDefault();
            state.zoom = Math.max(0.4, Math.min(4, +(state.zoom + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)));
            applyTransform();
          }
        }, { passive: false });
      }
    } catch (err) {
      stage.innerHTML = `<div class="empty-state">Belge açılamadı: ${esc(err.message)}</div>`;
    }

    // Load small thumbnails asynchronously for strip
    rootEl?.querySelectorAll("img[data-thumb-id]").forEach(async (imgEl) => {
      try {
        const u = await fetchAuthorizedBlobUrl(`/api/v1/files/${imgEl.dataset.thumbId}/thumb`);
        imgEl.src = u;
      } catch (_) {}
    });
  }

  async function executeReviewAction(action, specificFileId = null) {
    if (!state.detail || state.busy) return;
    const rec = state.detail.record;
    const noteEl = rootEl?.querySelector("#admin-note-input");
    const note = noteEl ? noteEl.value.trim() : "";

    state.busy = true;
    renderViewerPane();

    // Capture next record in current queue BEFORE mutating list
    const listBefore = filteredRecords();
    const currentIdx = listBefore.findIndex((r) => r.id === rec.id);
    const nextCandidateId =
      currentIdx >= 0 && currentIdx + 1 < listBefore.length
        ? listBefore[currentIdx + 1].id
        : currentIdx > 0
        ? listBefore[currentIdx - 1].id
        : null;

    try {
      const res = await apiFetch(`/api/v1/files/review/${rec.id}`, {
        method: "POST",
        body: JSON.stringify({
          action,
          file_id: specificFileId,
          note,
          month: state.selectedMonth,
          period_id: selectedPeriodId,
        }),
      });

      invalidateRecordCache(rec.id);
      toast(res.message || "İşlem tamamlandı", "success");
      if (res.counts) onCountsUpdated(res.counts);

      // Update local list instantaneously without full reload!
      const updated = res.record;
      const staysInFilter =
        state.statusFilter === "ALL" || updated.status === state.statusFilter;

      if (staysInFilter) {
        state.records = state.records.map((r) => (r.id === updated.id ? updated : r));
        state.detail = {
          ...state.detail,
          record: updated,
          active_files: res.active_files,
          rejected_files: res.rejected_files,
        };
        const files = currentFiles();
        if (state.fileIndex >= files.length) state.fileIndex = Math.max(0, files.length - 1);
      } else {
        state.records = state.records.filter((r) => r.id !== updated.id);
        state.detail = null;
        state.selectedRecordId = null;
      }

      onRecordMutated(updated);
      state.busy = false;
      renderQueueList();

      // Auto-advance if record left current queue!
      if (!staysInFilter && nextCandidateId && state.records.some((r) => r.id === nextCandidateId)) {
        await selectRecord(nextCandidateId);
      } else if (!staysInFilter && filteredRecords().length > 0) {
        await selectRecord(filteredRecords()[0].id);
      } else if (staysInFilter) {
        renderViewerPane();
        await loadCurrentFileIntoStage();
      } else {
        renderViewerPane();
      }
    } catch (err) {
      state.busy = false;
      toast(err.message, "error");
      renderViewerPane();
    }
  }

  function openAdminUploadModal(rec) {
    const box = openModal(`
      <div class="card-header">
        <div class="card-title">📎 Dekont Ekle — ${esc(rec.student_name)}</div>
        <button class="btn btn-ghost btn-sm" id="close-upload-modal">✕</button>
      </div>
      <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:14px;">${esc(rec.business_name)} • ${esc(rec.month)} • ${formatTL(rec.expected_amount)}</p>
      <div class="dropzone" id="admin-dropzone">
        <div style="font-size:28px; margin-bottom:6px;">📄</div>
        <strong>PDF veya Resim dosyalarını seçin veya buraya sürükleyin</strong>
        <div style="font-size:12px; color:var(--text-muted); margin-top:4px;">Birden fazla dekont seçebilirsiniz (Maks. 15 MB)</div>
        <input type="file" id="admin-file-input" accept=".pdf,image/*" multiple style="display:none;" />
      </div>
      <div id="admin-selected-files" style="margin-top:10px; font-size:12.5px;"></div>
      <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
        <button class="btn btn-outline" id="cancel-upload-modal">Vazgeç</button>
        <button class="btn btn-primary" id="submit-admin-upload" disabled>Yükle</button>
      </div>
    `);

    let chosenFiles = [];
    const input = box.querySelector("#admin-file-input");
    const drop = box.querySelector("#admin-dropzone");
    const listDiv = box.querySelector("#admin-selected-files");
    const submitBtn = box.querySelector("#submit-admin-upload");

    const setFiles = (fileList) => {
      chosenFiles = Array.from(fileList || []);
      submitBtn.disabled = chosenFiles.length === 0;
      listDiv.innerHTML = chosenFiles
        .map((f) => `<div>• ${esc(f.name)} (${formatBytes(f.size)})</div>`)
        .join("");
    };

    drop.addEventListener("click", () => input.click());
    input.addEventListener("change", () => setFiles(input.files));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragover"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("dragover");
      setFiles(e.dataTransfer.files);
    });

    box.querySelector("#close-upload-modal").onclick = closeModal;
    box.querySelector("#cancel-upload-modal").onclick = closeModal;
    submitBtn.onclick = async () => {
      submitBtn.disabled = true;
      submitBtn.textContent = "Yükleniyor...";
      try {
        const fd = new FormData();
        const verifications = [];
        for (const f of chosenFiles) {
          fd.append("files", f);
          if ((f.type || "").includes("pdf") || (f.name || "").toLowerCase().endsWith(".pdf")) {
            const v = await verifyPdfFileInBrowser(f, {
              studentName: rec.student_name,
              businessName: rec.business_name,
              monthStr: rec.month,
              expectedAmount: rec.expected_amount,
              payDayStart: user?.school?.pay_day_start || 1,
              payDayEnd: user?.school?.pay_day_end || 8,
            });
            verifications.push(v);
          } else {
            verifications.push(null);
          }
        }
        fd.append("verifications", JSON.stringify(verifications));
        const res = await apiFetch(`/api/v1/files/upload/${rec.id}`, { method: "POST", body: fd });
        invalidateRecordCache(rec.id);
        toast(`${res.uploaded_count} belge başarıyla yüklendi`, "success");
        closeModal();
        onFiltersChanged({ month: state.selectedMonth });
      } catch (err) {
        toast(err.message, "error");
        submitBtn.disabled = false;
        submitBtn.textContent = "Yükle";
      }
    };
  }

  function renderAll() {
    if (!rootEl) return;
    const monthOpts = [`<option value="ALL">Tüm Aylar</option>`]
      .concat((filters.months || []).map((m) => `<option value="${esc(m)}" ${m === state.selectedMonth ? "selected" : ""}>${esc(m)}</option>`))
      .join("");
    const teacherOpts = [`<option value="ALL">Tüm Öğretmenler</option>`]
      .concat((filters.teachers || []).map((t) => `<option value="${esc(t)}" ${t === state.selectedTeacher ? "selected" : ""}>${esc(t)}</option>`))
      .join("");

    rootEl.innerHTML = `
      <div class="review-workspace ${state.mobileDetailOpen ? "mobile-detail-open" : ""}">
        <div class="queue-pane">
          <div class="queue-filters">
            <div class="queue-count-row">
              <strong id="queue-count-label">0 kayıt</strong>
              <span style="font-size:11.5px; color:var(--text-muted);">İncelemek için bir öğrenciye dokunun</span>
            </div>
            <input class="input" id="queue-search" type="search" placeholder="🔍 Öğrenci, işletme, öğretmen ara..." value="${esc(state.searchQuery)}" />
            <div class="queue-filter-row">
              <select class="select" id="queue-month">${monthOpts}</select>
              <select class="select" id="queue-teacher">${teacherOpts}</select>
            </div>
          </div>
          <div class="queue-list" id="queue-list"></div>
        </div>
        <div class="viewer-pane" id="viewer-pane"></div>
      </div>
    `;

    rootEl.querySelector("#queue-search").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderQueueList();
    });
    rootEl.querySelector("#queue-month").addEventListener("change", (e) => {
      state.selectedMonth = e.target.value;
      onFiltersChanged({ month: state.selectedMonth });
    });
    rootEl.querySelector("#queue-teacher").addEventListener("change", (e) => {
      state.selectedTeacher = e.target.value;
      renderQueueList();
    });

    renderQueueList();
    renderViewerPane();
  }

  function renderQueueList() {
    const listEl = rootEl?.querySelector("#queue-list");
    if (!listEl) return;
    const list = filteredRecords();
    const countLbl = rootEl?.querySelector("#queue-count-label");
    if (countLbl) countLbl.textContent = `${list.length} kayıt`;
    if (list.length === 0) {
      listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">🎉</div><div>Bu listede kayıt yok.</div></div>`;
      return;
    }

    listEl.innerHTML = list
      .map((r) => {
        const isApprOnly = Boolean(r.is_approval_only || (r.parent_approval_missing && Number(r.expected_amount || 0) <= 0));
        const sel = r.id === state.selectedRecordId ? "selected" : "";
        const stCls = `st-${r.status || "BEKLIYOR"}`;
        const signal = r.auto_ready
          ? `<span class="badge badge-MATCH" title="4/4 Otomatik Kontrol Geçti (Alıcı, Gönderici, Tutar, Dönem)">🤖 4/4</span>`
          : r.amount_signal === "MATCH"
          ? `<span class="badge badge-MATCH" title="PDF tutarı beklenen ücretle eşleşti">✓ Tutar</span>`
          : r.amount_signal === "MISMATCH"
          ? `<span class="badge badge-MISMATCH" title="PDF tutarı farklı görünüyor">⚠ Tutar</span>`
          : "";
        return `
          <div class="queue-item ${stCls} ${sel}" data-rec-id="${r.id}">
            <div class="queue-item-top">
              <div class="queue-student">
                ${esc(r.student_name)}
                ${r.parent_approval_missing ? `<span class="approval-alert-pill sm">- Veli onayı eksik !</span>` : ""}
                ${r.business_approval_missing ? `<span class="approval-alert-pill sm biz">- Usta öğretici onayı eksik !</span>` : ""}
              </div>
              ${
                isApprOnly
                  ? `<span class="approval-alert-pill sm ${r.parent_approval_missing ? "" : "biz"}">${r.parent_approval_missing ? "Veli onayı eksik !" : "Usta öğr. onayı eksik !"}</span>`
                  : `<span class="queue-amount">${formatTL(r.expected_amount)}</span>`
              }
            </div>
            <div class="queue-biz">🏢 ${esc(r.business_name)}</div>
            <div class="queue-meta">
              <span>📅 ${esc(r.month)} • 👨‍🏫 ${esc(r.teacher_name || "-")}</span>
              <span style="display:flex; gap:5px; align-items:center;">
                ${signal}
                <span class="queue-file-pill">📎 ${r.active_file_count}${r.rejected_file_count ? `/${r.rejected_file_count}✕` : ""}</span>
              </span>
            </div>
            ${r.admin_note ? `<div class="queue-note-preview">💬 ${esc(r.admin_note)}</div>` : ""}
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-rec-id]").forEach((el) => {
      el.addEventListener("click", () => selectRecord(Number(el.dataset.recId)));
    });
  }

  function renderQueueSelection() {
    rootEl?.querySelectorAll(".queue-item").forEach((el) => {
      el.classList.toggle("selected", Number(el.dataset.recId) === state.selectedRecordId);
    });
  }

  function renderViewerPane() {
    const pane = rootEl?.querySelector("#viewer-pane");
    if (!pane) return;

    if (!state.selectedRecordId) {
      pane.innerHTML = `
        <div class="empty-state" style="margin:auto;">
          <div class="empty-icon">👈</div>
          <h3 style="margin-bottom:6px; color:var(--text);">İncelemek için soldan bir öğrenci seçin</h3>
          <p>Ok tuşları (↑/↓) ile öğrenciler arasında, (←/→) ile belgeler arasında ışık hızında gezebilirsiniz.</p>
        </div>
      `;
      return;
    }

    if (state.loadingDetail && !state.detail) {
      pane.innerHTML = `<div class="empty-state" style="margin:auto;">Kayıt detayları getiriliyor...</div>`;
      return;
    }

    const rec = state.detail.record;
    const activeFiles = state.detail.active_files || [];
    const rejectedFiles = state.detail.rejected_files || [];
    const files = currentFiles();
    const curFile = files[state.fileIndex] || null;
    const waUrl = buildWhatsAppUrl(rec, rec.admin_note, user?.school?.whatsapp_template);

    const matchBadge = curFile
      ? curFile.verification?.all_passed
        ? `<span class="badge badge-MATCH">🤖 4/4 Otomatik Doğrulandı</span>`
        : curFile.amount_match === "MATCH"
        ? `<span class="badge badge-MATCH">✅ ${esc(curFile.extracted_summary)}</span>`
        : curFile.amount_match === "MISMATCH"
        ? `<span class="badge badge-MISMATCH">⚠️ ${esc(curFile.extracted_summary)}</span>`
        : curFile.extracted_summary
        ? `<span style="color:var(--text-muted);">ℹ️ ${esc(curFile.extracted_summary)}</span>`
        : ""
      : "";

    const verChecks = curFile?.verification?.checks || null;
    const verifyStripHtml =
      curFile && curFile.is_pdf
        ? verChecks && Object.keys(verChecks).length > 0
          ? `<div class="verify-strip">
              <strong style="color:var(--text-muted); font-size:11.5px;">🤖 4'lü PDF Kontrol:</strong>
              ${["alici", "gonderici", "tutar", "donem"]
                .map((k) => {
                  const item = verChecks[k];
                  if (!item) return "";
                  return `<span class="verify-chip ${item.ok ? "ok" : "fail"}" title="${esc(item.detail)}">
                    ${item.ok ? "✅" : "❌"} ${esc(item.label)}
                  </span>`;
                })
                .join("")}
              ${
                curFile.verification?.reasons?.length
                  ? `<span style="color:var(--danger); font-size:11.5px; margin-left:4px;">${esc(curFile.verification.reasons.join(" • "))}</span>`
                  : `<span style="color:var(--success); font-size:11.5px; margin-left:4px;">Tüm kontroller geçti — otomatik onaya uygun</span>`
              }
            </div>`
          : `<div class="verify-strip"><span class="verify-chip neutral">ℹ️ Taranmış / metinsiz PDF — manuel kontrol önerilir</span></div>`
        : "";

    const listNow = filteredRecords();
    const curRecIdx = listNow.findIndex((r) => r.id === rec.id);

    pane.innerHTML = `
      <div class="mobile-review-bar">
        <button type="button" class="btn btn-outline btn-sm" id="btn-mobile-back">← Listeye Dön</button>
        <div style="display:flex; gap:6px; align-items:center;">
          <button type="button" class="btn btn-outline btn-sm" id="btn-mobile-prev" ${curRecIdx <= 0 ? "disabled" : ""}>◀ Önceki</button>
          <span style="font-size:12px; color:var(--text-muted); font-weight:700;">${curRecIdx >= 0 ? curRecIdx + 1 : 1}/${Math.max(1, listNow.length)}</span>
          <button type="button" class="btn btn-outline btn-sm" id="btn-mobile-next" ${curRecIdx < 0 || curRecIdx >= listNow.length - 1 ? "disabled" : ""}>Sonraki ▶</button>
        </div>
      </div>
      <div class="viewer-header">
        <div class="viewer-student-info">
          <h2>
            ${esc(rec.student_name)}
            ${statusBadge(rec.status)}
            ${rec.parent_approval_missing ? `<span class="approval-alert-pill sm">- Veli onayı eksik !</span>` : ""}
            ${rec.business_approval_missing ? `<span class="approval-alert-pill sm biz">- Usta öğretici onayı eksik !</span>` : ""}
          </h2>
          <div class="viewer-sub">
            🏢 <strong>${esc(rec.business_name)}</strong> • 📅 ${esc(rec.month)} • ${
              rec.is_approval_only || (rec.parent_approval_missing && Number(rec.expected_amount || 0) <= 0)
                ? `<span class="approval-alert-pill sm ${rec.parent_approval_missing ? "" : "biz"}">${rec.parent_approval_missing ? "⚠️ Veli onayı eksik !" : "🛠️ Usta öğretici onayı eksik !"}</span>`
                : `💰 <strong>${formatTL(rec.expected_amount)}</strong>`
            } • 👨‍🏫 ${esc(rec.teacher_name || "-")}
          </div>
        </div>
        <div class="viewer-tabs">
          <button type="button" class="file-tab-btn ${!state.showRejectedTab ? "active" : ""}" id="tab-active-files">
            📁 Aktif Belgeler (${activeFiles.length})
          </button>
          <button type="button" class="file-tab-btn ${state.showRejectedTab ? "active-danger" : ""}" id="tab-rejected-files">
            🗑️ Ret Arşivi (${rejectedFiles.length})
          </button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-admin-upload" title="Bu öğrenciye dekont yükle">📎 Ekle</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-edit-rec" title="Öğrenci ücret / ay / öğretmen bilgisini düzenle">✏️ Düzenle</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-del-rec" style="color:var(--danger); border-color:#fecaca;" title="Öğrenci kaydını sil">🗑️</button>
          <a href="${esc(waUrl)}" target="_blank" rel="noopener" class="btn btn-whatsapp btn-sm" title="WhatsApp ile bilgilendir">💬 WhatsApp</a>
        </div>
      </div>

      ${
        curFile
          ? `<div class="viewer-insight-bar">
              <div>
                <strong>📄 ${esc(curFile.original_name)}</strong>
                <span style="color:var(--text-muted);">(${state.fileIndex + 1} / ${files.length}) • ${formatBytes(curFile.file_size)} • Yükleyen: ${esc(curFile.uploaded_by_name)} • ${esc(formatDate(curFile.created_at))}</span>
              </div>
              <div style="display:flex; align-items:center; gap:8px;">
                ${matchBadge}
                ${
                  curFile.storage_backend === "gdrive" && curFile.drive_web_link
                    ? `<a href="${esc(curFile.drive_web_link)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm" title="Google Drive'da Aç">☁️ Drive</a>`
                    : ""
                }
                <button type="button" class="btn btn-outline btn-sm" id="btn-open-external" title="Dosyayı yeni sekmede aç">↗️ Aç</button>
                <button type="button" class="btn btn-outline btn-sm" id="btn-delete-current" style="color:var(--danger); border-color:#fecaca;" title="Yanlış yüklenen bu dosyayı kalıcı olarak sil">✕ Sil</button>
              </div>
            </div>${verifyStripHtml}`
          : ""
      }

      <div class="viewer-stage">
        ${
          files.length > 1
            ? `<button type="button" class="viewer-nav-arrow prev" id="btn-prev-file" ${state.fileIndex === 0 ? "disabled" : ""} title="Önceki Belge (←)">‹</button>`
            : ""
        }
        <div id="doc-stage-content" style="flex:1; min-width:0; height:100%; position:relative; display:flex; align-items:center; justify-content:center;"></div>
        ${
          files.length > 1
            ? `<button type="button" class="viewer-nav-arrow next" id="btn-next-file" ${state.fileIndex >= files.length - 1 ? "disabled" : ""} title="Sonraki Belge (→)">›</button>`
            : ""
        }
      </div>

      ${
        files.length > 1
          ? `<div class="thumb-strip">
              ${files
                .map(
                  (f, i) => `
                  <button type="button" class="thumb-pill ${i === state.fileIndex ? "active" : ""}" data-file-idx="${i}">
                    ${f.is_pdf ? "📄" : `<img data-thumb-id="${f.id}" alt="" />`}
                    <span>Belge ${i + 1}${f.file_status === "MISSING" ? " [EKSİK]" : f.file_status === "APPROVED" ? " [ONAY]" : ""}</span>
                  </button>`
                )
                .join("")}
            </div>`
          : ""
      }

      <div class="action-dock">
        <div class="quick-notes">
          <span style="font-size:11.5px; font-weight:700; color:var(--text-muted);">Hızlı Not:</span>
          ${QUICK_NOTES.map((n) => `<button type="button" class="note-chip" data-quick-note="${esc(n)}">${esc(n)}</button>`).join("")}
        </div>
        <div class="action-row">
          <input class="input" id="admin-note-input" placeholder="İdare notu yazın (Eksik / Ret sebebi)..." value="${esc(rec.admin_note || "")}" />
          ${
            state.showRejectedTab
              ? `<button type="button" class="btn btn-teal" id="act-restore" ${state.busy || !curFile ? "disabled" : ""}>♻️ Bu Dosyayı Geri Kazan</button>`
              : `
                <button type="button" class="btn btn-danger" id="act-reject-one" ${state.busy || !curFile ? "disabled" : ""} title="Kısayol: R">🗑️ Bu Dosyayı Ret Et</button>
                <button type="button" class="btn btn-warning" id="act-missing" ${state.busy ? "disabled" : ""} title="Kısayol: E">⚠️ Eksik Bildir</button>
                ${
                  rec.status === "ONAYLANDI" || rec.status === "EKSIK"
                    ? `<button type="button" class="btn btn-outline" id="act-revert" ${state.busy ? "disabled" : ""}>↩️ Kontrole Al</button>`
                    : ""
                }
                <button type="button" class="btn btn-success" id="act-approve" ${state.busy ? "disabled" : ""} title="Kısayol: A">✅ Tümünü Onayla</button>
              `
          }
        </div>
        <div class="kbd-hint">
          <span>⌨️ Kısayollar: <strong>←/→</strong> Belge değiştir • <strong>↑/↓</strong> Öğrenci değiştir • <strong>A</strong> Onayla • <strong>E</strong> Eksik • <strong>R</strong> Tek Dosya Ret</span>
          <span>${state.detail.logs?.length ? `Son işlem: ${esc(state.detail.logs[0].actor_name)} (${esc(formatDate(state.detail.logs[0].created_at))})` : ""}</span>
        </div>
      </div>
    `;

    // Wire events
    pane.querySelector("#btn-mobile-back")?.addEventListener("click", () => {
      state.mobileDetailOpen = false;
      rootEl?.querySelector(".review-workspace")?.classList.remove("mobile-detail-open");
      document.body.classList.remove("mobile-viewer-open");
    });
    pane.querySelector("#btn-mobile-prev")?.addEventListener("click", () => stepRecord(-1));
    pane.querySelector("#btn-mobile-next")?.addEventListener("click", () => stepRecord(1));
    pane.querySelector("#tab-active-files")?.addEventListener("click", () => {
      state.showRejectedTab = false;
      state.fileIndex = 0;
      state.zoom = 1;
      state.rotation = 0;
      renderViewerPane();
      loadCurrentFileIntoStage();
    });
    pane.querySelector("#tab-rejected-files")?.addEventListener("click", () => {
      state.showRejectedTab = true;
      state.fileIndex = 0;
      state.zoom = 1;
      state.rotation = 0;
      renderViewerPane();
      loadCurrentFileIntoStage();
    });
    pane.querySelector("#btn-admin-upload")?.addEventListener("click", () => openAdminUploadModal(rec));
    pane.querySelector("#btn-edit-rec")?.addEventListener("click", () => {
      const box = openModal(`
        <div class="card-header">
          <div class="card-title">✏️ Öğrenci Kaydını Düzenle</div>
          <button class="btn btn-ghost btn-sm" id="er-close">✕</button>
        </div>
        <form id="er-form">
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
            <div class="form-group"><label class="form-label">Öğrenci Adı Soyadı</label><input class="input" name="student_name" value="${esc(rec.student_name)}" required /></div>
            <div class="form-group"><label class="form-label">İşletme Adı</label><input class="input" name="business_name" value="${esc(rec.business_name)}" required /></div>
            <div class="form-group"><label class="form-label">Maaş Ayı</label><input class="input" name="month" value="${esc(rec.month)}" required /></div>
            <div class="form-group"><label class="form-label">Beklenen Ücret (TL)</label><input class="input" name="expected_amount" type="number" step="0.01" value="${esc(rec.expected_amount)}" required /></div>
            <div class="form-group"><label class="form-label">Koordinatör Öğretmen</label><input class="input" name="teacher_name" value="${esc(rec.teacher_name || "")}" /></div>
            <div class="form-group"><label class="form-label">İşletme Telefon</label><input class="input" name="business_phone" value="${esc(rec.business_phone || "")}" /></div>
          </div>
          <div class="form-group"><label class="form-label">İdare Notu</label><input class="input" name="admin_note" value="${esc(rec.admin_note || "")}" /></div>
          <div style="display:flex; gap:16px; flex-wrap:wrap; margin-bottom:14px; font-size:13px;">
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:#b91c1c; font-weight:700;">
              <input type="checkbox" name="parent_approval_missing" ${rec.parent_approval_missing ? "checked" : ""} />
              <span>⚠️ Veli Onayı Eksik</span>
            </label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:#9a3412; font-weight:700;">
              <input type="checkbox" name="business_approval_missing" ${rec.business_approval_missing ? "checked" : ""} />
              <span>🛠️ Usta Öğretici Onayı Eksik</span>
            </label>
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;">💾 Kaydı Güncelle</button>
        </form>
      `);
      box.querySelector("#er-close").onclick = closeModal;
      box.querySelector("#er-form").onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          await apiFetch(`/api/v1/records/${rec.id}`, {
            method: "PUT",
            body: JSON.stringify({
              student_name: f.student_name.value.trim(),
              business_name: f.business_name.value.trim(),
              month: f.month.value.trim(),
              expected_amount: parseFloat(f.expected_amount.value || "0"),
              teacher_name: f.teacher_name.value.trim(),
              business_phone: f.business_phone.value.trim(),
              admin_note: f.admin_note.value.trim(),
              parent_approval_missing: f.parent_approval_missing.checked,
              business_approval_missing: f.business_approval_missing.checked,
            }),
          });
          invalidateRecordCache(rec.id);
          toast("✅ Öğrenci kaydı güncellendi!", "success");
          closeModal();
          onFiltersChanged({ month: state.selectedMonth });
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });
    pane.querySelector("#btn-del-rec")?.addEventListener("click", async () => {
      if (!confirm(`'${rec.student_name}' (${rec.month}) kaydını ve varsa yüklü dekontlarını kalıcı olarak silmek istediğinize emin misiniz?`)) return;
      try {
        const res = await apiFetch(`/api/v1/records/${rec.id}`, { method: "DELETE" });
        invalidateRecordCache(rec.id);
        toast("🗑️ Öğrenci kaydı silindi.", "success");
        if (res.counts) onCountsUpdated(res.counts);
        onFiltersChanged({ month: state.selectedMonth });
      } catch (err) {
        toast(err.message, "error");
      }
    });
    pane.querySelector("#btn-open-external")?.addEventListener("click", async () => {
      if (!curFile) return;
      try {
        const u = await fetchAuthorizedBlobUrl(`/api/v1/files/${curFile.id}/content`);
        window.open(u, "_blank");
      } catch (err) {
        toast(err.message, "error");
      }
    });
    pane.querySelector("#btn-delete-current")?.addEventListener("click", async () => {
      if (!curFile || state.busy) return;
      if (!confirm(`'${curFile.original_name}' dosyasını kalıcı olarak (Drive'dan da) silmek istediğinize emin misiniz?`)) return;
      state.busy = true;
      renderViewerPane();
      try {
        const res = await apiFetch(`/api/v1/files/${curFile.id}`, { method: "DELETE" });
        invalidateRecordCache(rec.id);
        toast("🗑️ Dosya kalıcı olarak silindi.", "success");
        if (res.counts) onCountsUpdated(res.counts);
        state.busy = false;
        onFiltersChanged({ month: state.selectedMonth });
      } catch (err) {
        state.busy = false;
        toast(err.message, "error");
        renderViewerPane();
      }
    });

    pane.querySelector("#btn-prev-file")?.addEventListener("click", () => stepFile(-1));
    pane.querySelector("#btn-next-file")?.addEventListener("click", () => stepFile(1));
    pane.querySelectorAll("[data-file-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fileIndex = Number(btn.dataset.fileIdx);
        state.zoom = 1;
        state.rotation = 0;
        renderViewerPane();
        loadCurrentFileIntoStage();
      });
    });

    pane.querySelectorAll("[data-quick-note]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const inp = pane.querySelector("#admin-note-input");
        if (inp) {
          inp.value = inp.value.trim() ? `${inp.value.trim()} • ${chip.dataset.quickNote}` : chip.dataset.quickNote;
          inp.focus();
        }
      });
    });

    pane.querySelector("#act-approve")?.addEventListener("click", () => executeReviewAction("approve_all"));
    pane.querySelector("#act-missing")?.addEventListener("click", () => executeReviewAction("mark_missing"));
    pane.querySelector("#act-reject-one")?.addEventListener("click", () => curFile && executeReviewAction("reject_file", curFile.id));
    pane.querySelector("#act-restore")?.addEventListener("click", () => curFile && executeReviewAction("restore_file", curFile.id));
    pane.querySelector("#act-revert")?.addEventListener("click", () => executeReviewAction("revert_review"));
  }

  function stepFile(delta) {
    const files = currentFiles();
    const next = state.fileIndex + delta;
    if (next >= 0 && next < files.length) {
      state.fileIndex = next;
      state.zoom = 1;
      state.rotation = 0;
      renderViewerPane();
      loadCurrentFileIntoStage();
    }
  }

  function stepRecord(delta) {
    const list = filteredRecords();
    if (!list.length) return;
    const idx = list.findIndex((r) => r.id === state.selectedRecordId);
    const nextIdx = Math.max(0, Math.min(list.length - 1, (idx < 0 ? 0 : idx) + delta));
    if (list[nextIdx] && list[nextIdx].id !== state.selectedRecordId) {
      selectRecord(list[nextIdx].id);
      const el = rootEl?.querySelector(`.queue-item[data-rec-id="${list[nextIdx].id}"]`);
      el?.scrollIntoView({ block: "nearest" });
    }
  }

  function handleKeydown(e) {
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (!state.detail) return;

    if (e.key === "ArrowLeft") { e.preventDefault(); stepFile(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); stepFile(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); stepRecord(-1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); stepRecord(1); }
    else if (!state.showRejectedTab && (e.key === "a" || e.key === "A")) {
      e.preventDefault();
      executeReviewAction("approve_all");
    } else if (!state.showRejectedTab && (e.key === "e" || e.key === "E")) {
      e.preventDefault();
      executeReviewAction("mark_missing");
    } else if (!state.showRejectedTab && (e.key === "r" || e.key === "R")) {
      const f = currentFiles()[state.fileIndex];
      if (f) { e.preventDefault(); executeReviewAction("reject_file", f.id); }
    }
  }

  return { mount, handleKeydown };
}
