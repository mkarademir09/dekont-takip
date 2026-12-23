// Cross-platform HD PDF.js Canvas Viewer (works on Android, iOS, and Desktop — zero iframe bugs!)

async function loadPdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  const prefix = window.DEKONT_STATIC_PREFIX || "/static/";
  const pdfJsPath = prefix === "./" ? "./pdf.min.js" : `${prefix}pdf.min.js`;
  const workerPath = prefix === "./" ? "./pdf.worker.min.js" : `${prefix}pdf.worker.min.js`;

  await new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${pdfJsPath}"]`);
    if (existing) {
      if (window.pdfjsLib) return resolve();
      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", reject, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = pdfJsPath;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });

  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = workerPath;
  }
  return window.pdfjsLib;
}

export async function renderPdfIntoContainer(containerEl, blobUrl, { fileName = "dekont.pdf", compact = false } = {}) {
  containerEl.innerHTML = `<div class="empty-state" style="padding:32px;">📄 PDF sayfaları çiziliyor...</div>`;

  try {
    const pdfjsLib = await loadPdfJs();
    const resp = await fetch(blobUrl);
    const buf = await resp.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;

    let zoom = 1.0;
    let rotation = 0;
    const totalPages = Math.min(pdf.numPages, 12);

    containerEl.innerHTML = `
      <div style="width:100%; height:100%; display:flex; flex-direction:column; min-height:0; background:#cbd5e1;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; background:#0f172a; color:#fff; flex-wrap:wrap; flex-shrink:0;">
          <span style="font-size:12px; font-weight:700; color:#cbd5e1;">📄 ${pdf.numPages} Sayfa</span>
          <div style="display:flex; align-items:center; gap:4px;">
            <button type="button" class="pdf-tb-btn" data-act="zout" style="color:#fff; padding:4px 8px; border-radius:6px; background:rgba(255,255,255,0.12); font-weight:700;">➖</button>
            <button type="button" class="pdf-tb-btn" data-act="reset" style="color:#fff; padding:4px 8px; border-radius:6px; background:rgba(255,255,255,0.12); font-size:12px; font-weight:700;">100%</button>
            <button type="button" class="pdf-tb-btn" data-act="zin" style="color:#fff; padding:4px 8px; border-radius:6px; background:rgba(255,255,255,0.12); font-weight:700;">➕</button>
            <button type="button" class="pdf-tb-btn" data-act="rotl" style="color:#fff; padding:4px 8px; border-radius:6px; background:rgba(255,255,255,0.12); font-weight:700;">↺</button>
            <button type="button" class="pdf-tb-btn" data-act="rotr" style="color:#fff; padding:4px 8px; border-radius:6px; background:rgba(255,255,255,0.12); font-weight:700;">↻</button>
            <a href="${blobUrl}" download="${fileName.replace(/"/g, "")}" style="color:#fff; text-decoration:none; padding:4px 9px; border-radius:6px; background:#4f46e5; font-size:12px; font-weight:700;">⬇️ İndir</a>
          </div>
        </div>
        <div class="pdf-pages-scroll" style="flex:1; min-height:0; overflow:auto; padding:12px; display:flex; flex-direction:column; align-items:center; gap:12px; -webkit-overflow-scrolling:touch;"></div>
      </div>
    `;

    const scrollEl = containerEl.querySelector(".pdf-pages-scroll");
    const resetBtn = containerEl.querySelector('[data-act="reset"]');
    let renderId = 0;

    async function drawPages() {
      const myId = ++renderId;
      if (resetBtn) resetBtn.textContent = `${Math.round(zoom * 100)}%`;
      scrollEl.innerHTML = "";

      const availW = Math.max(260, (scrollEl.clientWidth || window.innerWidth - 32) - 24);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      for (let p = 1; p <= totalPages; p++) {
        if (myId !== renderId) return;
        const page = await pdf.getPage(p);
        const baseVp = page.getViewport({ scale: 1, rotation });
        const fitScale = Math.min(2.2, availW / baseVp.width);
        const cssScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: cssScale * dpr, rotation });

        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        canvas.style.background = "#ffffff";
        canvas.style.borderRadius = "6px";
        canvas.style.boxShadow = "0 4px 16px rgba(15,23,42,0.18)";
        canvas.style.display = "block";
        scrollEl.appendChild(canvas);

        const ctx = canvas.getContext("2d", { alpha: false });
        await page.render({ canvasContext: ctx, viewport }).promise;
      }

      if (pdf.numPages > totalPages && myId === renderId) {
        const note = document.createElement("div");
        note.style.cssText = "font-size:12px; color:#334155; padding:6px;";
        note.textContent = `İlk ${totalPages} sayfa gösteriliyor (Toplam ${pdf.numPages} sayfa — tümü için İndir'e dokunun).`;
        scrollEl.appendChild(note);
      }
    }

    containerEl.querySelectorAll(".pdf-tb-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "zin") zoom = Math.min(3.0, +(zoom + 0.25).toFixed(2));
        else if (act === "zout") zoom = Math.max(0.5, +(zoom - 0.25).toFixed(2));
        else if (act === "reset") { zoom = 1.0; rotation = 0; }
        else if (act === "rotl") rotation = (rotation + 270) % 360;
        else if (act === "rotr") rotation = (rotation + 90) % 360;
        drawPages();
      });
    });

    if (compact) {
      scrollEl.style.maxHeight = "520px";
    }
    await drawPages();
  } catch (err) {
    containerEl.innerHTML = `
      <div class="empty-state" style="padding:24px;">
        <div style="margin-bottom:10px;">PDF önizlenemedi: ${String(err?.message || err)}</div>
        <a href="${blobUrl}" download="${fileName.replace(/"/g, "")}" class="btn btn-primary btn-sm">⬇️ PDF Dosyasını İndir / Aç</a>
      </div>
    `;
  }
}
