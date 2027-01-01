import { apiFetch } from "./api.js";
import { esc, formatDate, formatTL, toast } from "./utils.js";

export async function renderDashboard(container, { selectedMonth, selectedPeriodId, selectedPeriod, months, onNavigateStatus, onOpenManagement, onAutoVerify, onMonthChange }) {
  container.innerHTML = `<div class="page-scroll"><div class="empty-state">Yükleniyor...</div></div>`;
  try {
    const params = new URLSearchParams();
    if (selectedMonth && selectedMonth !== "ALL") params.set("month", selectedMonth);
    if (selectedPeriodId) params.set("period_id", String(selectedPeriodId));
    const qs = params.toString() ? `?${params.toString()}` : "";
    const data = await apiFetch(`/api/v1/records/dashboard${qs}`);
    const c = data.counts || {};

    const monthOpts = [`<option value="ALL">Tüm Maaş Ayları</option>`]
      .concat((months || []).map((m) => `<option value="${esc(m)}" ${m === selectedMonth ? "selected" : ""}>${esc(m)}</option>`))
      .join("");

    const periodBadge = selectedPeriod
      ? `<span class="badge ${selectedPeriod.is_active ? "badge-ONAYLANDI" : "badge-BEKLIYOR"}" style="margin-left:8px; vertical-align:middle;">📂 ${esc(selectedPeriod.name)}${selectedPeriod.is_active ? " (Aktif)" : " (Arşiv)"}</span>`
      : selectedPeriodId === "ALL"
      ? `<span class="badge badge-role" style="margin-left:8px; vertical-align:middle;">🗂️ Tüm Dönemler</span>`
      : "";

    container.innerHTML = `
      <div class="page-scroll">
        <div class="dash-top-row">
          <div>
            <h2 style="font-size:20px; font-weight:800;">Genel Durum Özeti ${periodBadge}</h2>
            <p style="font-size:12.5px; color:var(--text-muted);">Kartlara dokunarak doğrudan ilgili listeye geçebilirsiniz.</p>
          </div>
          <select id="dash-month-select" class="select" style="width:175px;">${monthOpts}</select>
        </div>

        <div class="quick-action-bar">
          <button type="button" class="btn btn-primary btn-sm" data-jump="KONTROL">🔎 Kontroldekileri İncele (${c.KONTROL || 0})</button>
          <button type="button" class="btn btn-outline btn-sm" id="dash-auto-verify">🤖 Otomatik Kontrol</button>
          <button type="button" class="btn btn-outline btn-sm" data-mgmt="excel">📅 Dönem & Excel</button>
          <button type="button" class="btn btn-outline btn-sm" data-mgmt="assign">👨‍🏫 İşletme & Öğretmen</button>
          <button type="button" class="btn btn-outline btn-sm" data-mgmt="approvals">⚠️ Veli / Usta Onayı</button>
          <button type="button" class="btn btn-outline btn-sm" data-mgmt="users">👥 Kullanıcılar</button>
          <button type="button" class="btn btn-outline btn-sm" data-mgmt="drive">☁️ Drive & Tablo</button>
        </div>

        <div class="kpi-grid">
          <div class="kpi-card kpi-accent-info" data-jump="KONTROL">
            <div class="kpi-label">🔎 Kontrol Bekleyen</div>
            <div class="kpi-value" style="color:var(--info);">${c.KONTROL || 0}</div>
            <div class="kpi-sub">İdare onayı bekliyor</div>
          </div>
          <div class="kpi-card kpi-accent-warn" data-jump="EKSIK">
            <div class="kpi-label">⚠️ Eksik Evrak</div>
            <div class="kpi-value" style="color:var(--warning);">${c.EKSIK || 0}</div>
            <div class="kpi-sub">Tamamlayıcı bekleniyor</div>
          </div>
          <div class="kpi-card kpi-accent-muted" data-jump="BEKLIYOR">
            <div class="kpi-label">⏳ Yüklenmeyen</div>
            <div class="kpi-value" style="color:#475569;">${c.BEKLIYOR || 0}</div>
            <div class="kpi-sub">Dekont henüz yok</div>
          </div>
          <div class="kpi-card kpi-accent-ok" data-jump="ONAYLANDI">
            <div class="kpi-label">✅ Onaylanan</div>
            <div class="kpi-value" style="color:var(--success);">${c.ONAYLANDI || 0}</div>
            <div class="kpi-sub">%${data.completion_rate} (${data.total} kayıt)</div>
          </div>
          <div class="kpi-card kpi-accent-danger" data-jump="RET">
            <div class="kpi-label">❌ Ret Edilen</div>
            <div class="kpi-value" style="color:var(--danger);">${c.RET || 0}</div>
            <div class="kpi-sub">Tekrar yükleme bekler</div>
          </div>
          <div class="kpi-card kpi-accent-primary" data-jump="ONAYLANDI">
            <div class="kpi-label">💰 Onaylanan Tutar</div>
            <div class="kpi-value" style="font-size:19px; color:var(--text);">${formatTL(data.approved_amount)}</div>
            <div class="kpi-sub">Toplam: ${formatTL(data.total_amount)}</div>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <div class="card-title">👨‍🏫 Koordinatör Öğretmen İlerlemesi</div>
            </div>
            ${
              data.teacher_stats.length === 0
                ? `<div class="empty-state">Henüz kayıt bulunmuyor. Yönetim bölümünden Excel yükleyebilirsiniz.</div>`
                : data.teacher_stats
                    .map((t) => {
                      const pct = t.total ? Math.round((t.approved / t.total) * 100) : 0;
                      return `
                        <div class="progress-row">
                          <div class="progress-head">
                            <span>${esc(t.teacher)}</span>
                            <span style="color:var(--text-muted); font-size:12px;">
                              ✅ ${t.approved}/${t.total} (%${pct})
                              ${t.review ? ` • 🔎 ${t.review}` : ""}
                              ${t.missing ? ` • ⚠️ ${t.missing}` : ""}
                            </span>
                          </div>
                          <div class="progress-track">
                            <div class="progress-fill" style="width:${pct}%"></div>
                          </div>
                        </div>
                      `;
                    })
                    .join("")
            }
          </div>

          <div class="card">
            <div class="card-header">
              <div class="card-title">🏢 En Çok Bekleyen İşletmeler</div>
            </div>
            ${
              data.top_pending_businesses.length === 0
                ? `<div class="empty-state" style="padding:24px;">🎉 Tüm işletmelerin dekontları tamamlanmış!</div>`
                : `<div class="table-wrap"><table class="data-table">
                    <thead><tr><th>İşletme</th><th style="text-align:right;">Bekleyen / Eksik</th></tr></thead>
                    <tbody>
                      ${data.top_pending_businesses
                        .map(
                          (b) => `<tr>
                            <td><strong>${esc(b.business)}</strong></td>
                            <td style="text-align:right;"><span class="badge badge-EKSIK">${b.pending_count} öğrenci</span></td>
                          </tr>`
                        )
                        .join("")}
                    </tbody>
                  </table></div>`
            }
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">🕒 Son Hareketler (Denetim Kaydı)</div>
          </div>
          ${
            data.recent_logs.length === 0
              ? `<p style="color:var(--text-muted);">Henüz işlem geçmişi yok.</p>`
              : `<div class="table-wrap"><table class="data-table">
                  <thead><tr><th>Tarih</th><th>Kullanıcı</th><th>İşlem</th><th>Detay</th></tr></thead>
                  <tbody>
                    ${data.recent_logs
                      .map(
                        (l) => `<tr>
                          <td style="white-space:nowrap; color:var(--text-muted);">${esc(formatDate(l.created_at))}</td>
                          <td><strong>${esc(l.actor_name)}</strong> <span class="badge badge-role">${esc(l.actor_role)}</span></td>
                          <td><code>${esc(l.action)}</code></td>
                          <td>${esc(l.detail)}</td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table></div>`
          }
        </div>
      </div>
    `;

    container.querySelectorAll("[data-jump]").forEach((el) => {
      el.addEventListener("click", () => onNavigateStatus(el.dataset.jump));
    });
    container.querySelectorAll("[data-mgmt]").forEach((el) => {
      el.addEventListener("click", () => onOpenManagement && onOpenManagement(el.dataset.mgmt));
    });
    container.querySelector("#dash-auto-verify")?.addEventListener("click", () => {
      if (onAutoVerify) onAutoVerify();
    });
    container.querySelector("#dash-month-select")?.addEventListener("change", (e) => {
      onMonthChange(e.target.value);
    });
  } catch (err) {
    toast(err.message, "error");
    container.innerHTML = `<div class="page-scroll"><div class="empty-state">Özet yüklenemedi: ${esc(err.message)}</div></div>`;
  }
}
