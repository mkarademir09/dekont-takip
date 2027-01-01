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
  getPushSubscriptionState,
  openModal,
  playNotificationChime,
  ROLE_LABELS,
  showLocalNotificationViaSW,
  statusBadge,
  subscribeDeviceToPush,
  toast,
} from "./utils.js";

const TR_MONTHS_PORTAL = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

export async function renderPortal(container, { user, initialSharedFiles = [], onSharedConsumed, onChangePassword, onLogout }) {
  function formatLateWindowLabel(monthLabel) {
    const clean = String(monthLabel || "").trim();
    if (!clean) return "sonraki ay maaşları";
    const norm = clean.replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i").toLowerCase().replace(/\u0307/g, "");
    const idx = TR_MONTHS_PORTAL.findIndex((m) => norm.includes(m.replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i").toLowerCase().replace(/\u0307/g, "")));
    if (idx < 0) return `${clean} maaşları`;
    const nextMonth = TR_MONTHS_PORTAL[(idx + 1) % 12];
    const pStart = Number(user.school?.pay_day_start || 1);
    const pEnd = Number(user.school?.pay_day_end || 6);
    return `${clean} maaşları (${pStart}-${pEnd} ${nextMonth})`;
  }
  let state = {
    statusFilter: "ACTIONABLE", // ACTIONABLE (Bekliyor+Eksik+Ret), ALL, KONTROL, ONAYLANDI
    periodId: null, // defaults to active period; ISLETME is locked to active period only
    activePeriodId: null,
    periods: [],
    periodReadOnly: false,
    month: "ALL",
    business: "ALL",
    q: "",
    records: [],
    counts: {},
    filters: { months: [], businesses: [] },
    submissionOpen: user.school?.submission_open ?? true,
    sharedFiles: [...initialSharedFiles],
    notifications: [],
    unreadCount: 0,
    lastNotifId: 0,
    pushState: { supported: false, permission: "default", subscribed: false },
    installBannerDismissed: localStorage.getItem("dekont_install_dismissed") === "1",
    loading: true,
  };

  function isStandalonePwa() {
    return window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
  }

  function isIosDevice() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
  }

  async function refreshPushState() {
    state.pushState = await getPushSubscriptionState();
    // If permission is already granted, silently ensure subscription is synced with server for this user!
    if (state.pushState.supported && state.pushState.permission === "granted") {
      try {
        await subscribeDeviceToPush(apiFetch);
        state.pushState.subscribed = true;
      } catch (_) {}
    }
  }

  async function handleEnablePush({ sendTest = true } = {}) {
    try {
      await subscribeDeviceToPush(apiFetch);
      state.pushState = { supported: true, permission: "granted", subscribed: true };
      toast("🔔 Telefon bildirimleri açıldı!", "success");
      if (sendTest) {
        const tRes = await apiFetch("/api/v1/push/test", { method: "POST" });
        if (tRes.delivered > 0) {
          toast("📲 Test bildirimi telefonunuza gönderildi!", "success");
        }
      }
      draw();
    } catch (err) {
      toast(err.message, "warning");
    }
  }

  async function refreshNotifications({ notifySystem = false } = {}) {
    try {
      const res = await apiFetch("/api/v1/notifications");
      const list = res.notifications || [];
      const newestId = list[0]?.id || 0;
      if (notifySystem && state.lastNotifId > 0 && newestId > state.lastNotifId) {
        const fresh = list.filter((n) => n.id > state.lastNotifId && !n.is_read);
        if (fresh.length) playNotificationChime();
        for (const n of fresh.slice(0, 3)) {
          toast(`${n.title}: ${n.message}`, n.kind === "danger" ? "error" : n.kind === "warning" ? "warning" : "success");
          showLocalNotificationViaSW(n.title, n.message);
        }
      }
      if (newestId > state.lastNotifId) state.lastNotifId = newestId;
      state.notifications = list;
      state.unreadCount = res.unread_count || 0;
      const badge = container.querySelector("#portal-notif-badge");
      if (badge) {
        badge.textContent = state.unreadCount;
        badge.style.display = state.unreadCount > 0 ? "inline-flex" : "none";
      }
    } catch (_) {}
  }

  const pollTimer = setInterval(() => {
    if (!document.body.contains(container)) { clearInterval(pollTimer); return; }
    refreshNotifications({ notifySystem: true });
  }, 45000);

  function openNotificationsModal() {
    const ps = state.pushState;
    const box = openModal(`
      <div class="card-header">
        <div class="card-title">🔔 Bildirimler (${state.unreadCount} yeni)</div>
        <button class="btn btn-ghost btn-sm" id="nm-close">✕</button>
      </div>
      <div style="display:flex; gap:8px; justify-content:space-between; align-items:center; flex-wrap:wrap; margin-bottom:12px;">
        ${
          ps.subscribed
            ? `<div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                 <span style="font-size:12px; color:var(--success); font-weight:700;">🟢 Telefon bildirimleri aktif (kapalıyken bile gelir)</span>
                 <button class="btn btn-outline btn-sm" id="nm-test-push">📲 Test Bildirimi Gönder</button>
               </div>`
            : `<button class="btn btn-primary btn-sm" id="nm-enable-sys">🔔 Telefon Bildirimlerini Aç (Sesli / Üst Bar)</button>`
        }
        ${state.unreadCount > 0 ? `<button class="btn btn-outline btn-sm" id="nm-read-all">✓ Tümünü Okundu İşaretle</button>` : ""}
      </div>
      <div style="display:flex; flex-direction:column; gap:8px; max-height:420px; overflow-y:auto;">
        ${
          state.notifications.length === 0
            ? `<div class="empty-state" style="padding:24px;">Henüz bildirim bulunmuyor.</div>`
            : state.notifications
                .map(
                  (n) => `
                  <div style="padding:10px 12px; border-radius:10px; border:1px solid var(--border); background:${n.is_read ? "var(--surface)" : "var(--primary-soft)"};">
                    <div style="display:flex; justify-content:space-between; gap:8px; align-items:center;">
                      <strong style="font-size:13px;">${esc(n.title)}</strong>
                      <span style="font-size:11px; color:var(--text-muted);">${esc(formatDate(n.created_at))}</span>
                    </div>
                    <div style="font-size:12.5px; color:#334155; margin-top:4px;">${esc(n.message)}</div>
                  </div>`
                )
                .join("")
        }
      </div>
    `);
    box.querySelector("#nm-close").onclick = closeModal;
    box.querySelector("#nm-enable-sys")?.addEventListener("click", async () => {
      await handleEnablePush({ sendTest: true });
      closeModal();
      openNotificationsModal();
    });
    box.querySelector("#nm-test-push")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Gönderiliyor...";
      try {
        const res = await apiFetch("/api/v1/push/test", { method: "POST" });
        if (res.delivered > 0) toast("📲 Test bildirimi gönderildi! Telefonunuzun üst barına bakın.", "success");
        else toast(`Bildirim gönderilemedi (${res.last_error || "cihaz aboneliği yenileniyor"})`, "warning");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "📲 Test Bildirimi Gönder";
      }
    });
    box.querySelector("#nm-read-all")?.addEventListener("click", async () => {
      try {
        await apiFetch("/api/v1/notifications/read-all", { method: "POST" });
        await refreshNotifications();
        closeModal();
        toast("Tüm bildirimler okundu işaretlendi.", "info");
      } catch (_) {}
    });
  }

  function openApprovalInfoModal(rec, kind) {
    const isBiz = kind === "business";
    const rawUrl = (isBiz ? user.school?.business_approval_url : user.school?.parent_approval_url) || "https://meb.ai/UlTnVEY";
    const safeHref = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const displayUrl = rawUrl.replace(/^https?:\/\//i, "");
    const emesemHref = "https://e-mesem.meb.gov.tr";
    const title = isBiz ? "🛠️ Usta Öğretici Onayı Eksik!" : "⚠️ Veli Onayı Eksik!";

    const stepsHtml = isBiz
      ? `
        <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:14px;">
          <div style="display:flex; gap:10px; align-items:flex-start; background:#f8fafc; border:1px solid #e2e8f0; padding:11px 13px; border-radius:10px;">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:999px; background:var(--primary); color:#fff; font-weight:800; font-size:12px; flex-shrink:0;">1</span>
            <div style="font-size:13.5px; line-height:1.55; color:#1e293b;">
              Önce <a href="${esc(safeHref)}" target="_blank" rel="noopener" style="color:var(--primary); font-weight:800; text-decoration:underline;">${esc(displayUrl)}</a> bağlantısındaki rehber videoyu izleyerek onay adımlarını inceleyin.
            </div>
          </div>
          <div style="display:flex; gap:10px; align-items:flex-start; background:#f8fafc; border:1px solid #e2e8f0; padding:11px 13px; border-radius:10px;">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:999px; background:var(--success); color:#fff; font-weight:800; font-size:12px; flex-shrink:0;">2</span>
            <div style="font-size:13.5px; line-height:1.55; color:#1e293b;">
              Ardından <a href="${emesemHref}" target="_blank" rel="noopener" style="color:#047857; font-weight:800; text-decoration:underline;">e-mesem.meb.gov.tr</a> sitesine giriş yapılarak <strong>usta öğretici / işletme</strong> onay işleminin tamamlanmasını sağlayın.
            </div>
          </div>
        </div>
        <div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:12px 14px; border-radius:10px; font-size:13px; line-height:1.6;">
          <strong>⚠️ Önemli Uyarı:</strong> Usta öğretici / işletme onayı verilmemesi halinde devlet katkısı kapsamındaki meslek dallarında <strong>devlet katkısı ödenmez</strong> ve sistem yapılan <strong>sözleşmeyi iptal edebilir</strong>. Lütfen onay işleminin en kısa sürede yapılmasını sağlayın!
        </div>
      `
      : `
        <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:14px;">
          <div style="display:flex; gap:10px; align-items:flex-start; background:#f8fafc; border:1px solid #e2e8f0; padding:11px 13px; border-radius:10px;">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:999px; background:var(--primary); color:#fff; font-weight:800; font-size:12px; flex-shrink:0;">1</span>
            <div style="font-size:13.5px; line-height:1.55; color:#1e293b;">
              Öğrencinin veya velisinin <a href="${esc(safeHref)}" target="_blank" rel="noopener" style="color:var(--primary); font-weight:800; text-decoration:underline;">${esc(displayUrl)}</a> bağlantısındaki rehberi <strong>izleyerek</strong> onay işlemini öğrenmesini sağlayın.
            </div>
          </div>
          <div style="display:flex; gap:10px; align-items:flex-start; background:#f8fafc; border:1px solid #e2e8f0; padding:11px 13px; border-radius:10px;">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:999px; background:var(--success); color:#fff; font-weight:800; font-size:12px; flex-shrink:0;">2</span>
            <div style="font-size:13.5px; line-height:1.55; color:#1e293b;">
              Ardından <a href="${emesemHref}" target="_blank" rel="noopener" style="color:#047857; font-weight:800; text-decoration:underline;">e-mesem.meb.gov.tr</a> sitesine giriş yapılarak <strong>veli onayının tamamlanmasını sağlayın.</strong>
            </div>
          </div>
        </div>
        <div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; padding:11px 14px; border-radius:10px; font-size:13px; line-height:1.6; margin-bottom:12px;">
          <strong>👤 Onaylama Kim Tarafından Yapılır?</strong>
          <ul style="margin:5px 0 0 18px; padding:0;">
            <li><strong>18 yaşından küçük öğrencilerde:</strong> Onay işlemi <strong>öğrenci velisi</strong> tarafından yapılır.</li>
            <li><strong>18 yaşından büyük öğrencilerde:</strong> Onay işlemi <strong>öğrencinin kendisi</strong> tarafından yapılır.</li>
          </ul>
        </div>
        <div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:12px 14px; border-radius:10px; font-size:13px; line-height:1.6;">
          <strong>⚠️ Önemli Uyarı:</strong> Veli onayı verilmemesi halinde devlet katkısı kapsamındaki meslek dallarında <strong>devlet katkısı ödenmez</strong> ve sistem yapılan <strong>sözleşmeyi iptal edebilir</strong>. Lütfen öğrencinize/velisine ileterek onay işleminin yapılmasını sağlayın!
        </div>
      `;

    const waForwardMsg = isBiz
      ? `⚠️ *Usta Öğretici Onayı Eksik* — ${rec.student_name} (${rec.business_name})\n\n1️⃣ Rehber video: ${safeHref}\n2️⃣ Onay adresi: ${emesemHref}\n\nUsta öğretici onayı verilmemesi halinde devlet katkısı ödenmez ve sözleşme iptal edilebilir. Lütfen en kısa sürede tamamlayınız.`
      : `⚠️ *MESEM Veli Onayı Eksik* — ${rec.student_name} (${rec.business_name})\n\n1️⃣ Nasıl yapılır rehberini izleyin:\n${safeHref}\n\n2️⃣ Ardından e-MESEM'den onay işlemini tamamlayın:\n${emesemHref}\n\n👤 *Önemli:* 18 yaşından küçüklerde *öğrenci velisi*, 18 yaşından büyüklerde *öğrencinin kendisi* onay yapacaktır.\n\n⚠️ Veli onayı verilmemesi halinde devlet katkısı ödenmez ve sözleşme iptal edilebilir.`;

    const box = openModal(`
      <div class="card-header">
        <div>
          <div class="card-title" style="color:#b91c1c;">${title}</div>
          <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">👤 <strong>${esc(rec.student_name)}</strong> • 🏢 ${esc(rec.business_name)}</div>
        </div>
        <button class="btn btn-ghost btn-sm" id="am-close">✕</button>
      </div>
      ${stepsHtml}
      <div style="display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; margin-top:16px;">
        <a href="https://wa.me/?text=${encodeURIComponent(waForwardMsg)}" target="_blank" rel="noopener" class="btn btn-whatsapp">📤 WhatsApp'tan İlet</a>
        <a href="${esc(safeHref)}" target="_blank" rel="noopener" class="btn btn-primary">🎬 Rehberi İzle ↗</a>
        <a href="${emesemHref}" target="_blank" rel="noopener" class="btn btn-success">🌐 e-MESEM ↗</a>
        <button type="button" class="btn btn-outline" id="am-ok">Kapat</button>
      </div>
    `);
    box.querySelector("#am-close").onclick = closeModal;
    box.querySelector("#am-ok").onclick = closeModal;
  }

  async function openTeacherBusinessesModal() {
    const box = openModal(`<div class="empty-state">İşletmeleriniz yükleniyor...</div>`, { wide: true });
    let bizList = [];
    let searchQ = "";
    const shareLink = `${window.location.origin}${window.location.pathname}?school=${encodeURIComponent(user.school?.code || "")}`;

    async function fetchList() {
      const res = await apiFetch("/api/v1/teacher/businesses");
      bizList = res.businesses || [];
    }

    function renderList() {
      const needle = searchQ.trim().toLowerCase();
      const filtered = needle
        ? bizList.filter((u) => (u.full_name || "").toLowerCase().includes(needle) || (u.username || "").toLowerCase().includes(needle))
        : bizList;

      box.innerHTML = `
        <div class="card-header">
          <div>
            <div class="card-title">🔑 İşletmelerimin Giriş Bilgileri & Şifreleri (${bizList.length})</div>
            <div style="font-size:12px; color:var(--text-muted);">Yalnızca kendi sorumlu olduğunuz işletmelerin kullanıcı adını ve şifresini güncelleyebilirsiniz.</div>
          </div>
          <button class="btn btn-ghost btn-sm" id="tb-close">✕</button>
        </div>
        <div style="margin-bottom:10px;">
          <input class="input" id="tb-search" type="search" placeholder="🔍 İşletme adı veya kullanıcı adı ara..." value="${esc(searchQ)}" />
        </div>
        ${
          filtered.length === 0
            ? `<div class="empty-state" style="padding:24px;">Eşleşen işletme bulunamadı.</div>`
            : `<div class="table-wrap" style="max-height:430px; overflow-y:auto;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>İşletme Adı</th>
                      <th>Kullanıcı Adı</th>
                      <th>Şifre Durumu</th>
                      <th style="text-align:right;">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filtered
                      .map(
                        (u) => `<tr>
                          <td><strong>🏢 ${esc(u.full_name)}</strong></td>
                          <td><code>${esc(u.username)}</code></td>
                          <td>${u.must_change_password ? `<span class="badge badge-EKSIK">123456 (İlk giriş)</span>` : `<span class="badge badge-ONAYLANDI">Özel şifre</span>`}</td>
                          <td style="text-align:right; white-space:nowrap;">
                            <button type="button" class="btn btn-outline btn-sm" data-tb-edit="${u.id}">✏️ Düzenle</button>
                            <button type="button" class="btn btn-outline btn-sm" data-tb-reset="${u.id}" title="Şifreyi 123456 yap">🔄 123456</button>
                            <button type="button" class="btn btn-whatsapp btn-sm" data-tb-wa="${u.id}" title="Giriş bilgilerini WhatsApp ile paylaş">💬</button>
                          </td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      `;

      box.querySelector("#tb-close").onclick = closeModal;
      box.querySelector("#tb-search")?.addEventListener("input", (e) => {
        searchQ = e.target.value;
        renderList();
        const inp = box.querySelector("#tb-search");
        inp?.focus();
        inp?.setSelectionRange(inp.value.length, inp.value.length);
      });

      box.querySelectorAll("[data-tb-reset]").forEach((btn) => {
        btn.onclick = async () => {
          const u = bizList.find((x) => Number(x.id) === Number(btn.dataset.tbReset));
          if (!u) return;
          if (!confirm(`'${u.full_name}' işletmesinin şifresi 123456 olarak sıfırlansın mı?`)) return;
          try {
            await apiFetch(`/api/v1/teacher/businesses/${u.id}`, {
              method: "PUT",
              body: JSON.stringify({ password: "123456", must_change_password: true }),
            });
            toast(`🔑 ${u.full_name} şifresi 123456 olarak sıfırlandı!`, "success");
            await fetchList();
            renderList();
          } catch (err) {
            toast(err.message, "error");
          }
        };
      });

      box.querySelectorAll("[data-tb-wa]").forEach((btn) => {
        btn.onclick = () => {
          const u = bizList.find((x) => Number(x.id) === Number(btn.dataset.tbWa));
          if (!u) return;
          const msg = [
            `📲 *Dekont Yükleme Giriş Linki:*`,
            shareLink,
            ``,
            `📢 *${user.school?.name || "Dekont Takip"} — Giriş Bilgileriniz*`,
            `🏢 İşletme: ${u.full_name}`,
            `🏫 Okul Kodu: *${user.school?.code || ""}*`,
            `🔑 Kullanıcı Adı: *${u.username}*`,
            u.must_change_password ? `🔒 İlk Giriş Şifresi: *123456*` : `🔒 Şifre: Daha önce belirlediğiniz şifre`,
          ].join("\n");
          const cleanPhone = String(u.phone || "").replace(/\D/g, "");
          const waPhone = cleanPhone.length === 10 ? `90${cleanPhone}` : cleanPhone.startsWith("0") ? `9${cleanPhone}` : cleanPhone;
          window.open(waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
        };
      });

      box.querySelectorAll("[data-tb-edit]").forEach((btn) => {
        btn.onclick = () => {
          const u = bizList.find((x) => Number(x.id) === Number(btn.dataset.tbEdit));
          if (!u) return;
          box.innerHTML = `
            <div class="card-header">
              <div>
                <div class="card-title">✏️ İşletme Giriş Bilgilerini Güncelle</div>
                <div style="font-size:12px; color:var(--text-muted);">🏢 ${esc(u.full_name)}</div>
              </div>
              <button class="btn btn-ghost btn-sm" id="tbe-back">← Listeye Dön</button>
            </div>
            <form id="tbe-form">
              <div class="form-group">
                <label class="form-label">Kullanıcı Adı</label>
                <input class="input" name="username" value="${esc(u.username)}" required minlength="2" />
              </div>
              <div class="form-group">
                <label class="form-label">Yeni Şifre (Değiştirmek istemiyorsanız boş bırakın)</label>
                <input class="input" name="password" placeholder="Örn: 123456" minlength="4" />
              </div>
              <label style="display:flex; align-items:center; gap:8px; font-size:13px; margin-bottom:14px; cursor:pointer;">
                <input type="checkbox" name="must_change_password" ${u.must_change_password ? "checked" : ""} />
                <span>Bir sonraki girişte kendi yeni şifresini belirlesin</span>
              </label>
              <div style="display:flex; gap:8px; justify-content:flex-end;">
                <button type="button" class="btn btn-outline" id="tbe-cancel">Vazgeç</button>
                <button type="submit" class="btn btn-primary">💾 Kaydet</button>
              </div>
            </form>
          `;
          box.querySelector("#tbe-back").onclick = renderList;
          box.querySelector("#tbe-cancel").onclick = renderList;
          box.querySelector("#tbe-form").onsubmit = async (e) => {
            e.preventDefault();
            const f = e.target;
            const payload = {
              username: f.username.value.trim(),
              must_change_password: f.must_change_password.checked,
            };
            if (f.password.value.trim()) payload.password = f.password.value.trim();
            try {
              await apiFetch(`/api/v1/teacher/businesses/${u.id}`, {
                method: "PUT",
                body: JSON.stringify(payload),
              });
              toast(`✅ ${u.full_name} giriş bilgileri güncellendi!`, "success");
              await fetchList();
              renderList();
            } catch (err) {
              toast(err.message, "error");
            }
          };
        };
      });
    }

    try {
      await fetchList();
      renderList();
    } catch (err) {
      toast(err.message, "error");
      closeModal();
    }
  }

  function openShareListModal() {
    const list = visibleRecords();
    if (list.length === 0) {
      toast("Paylaşılacak listede öğrenci bulunmuyor.", "warning");
      return;
    }
    const filterNames = {
      ACTIONABLE: "Yükleme Bekleyen / Eksik / Ret",
      KONTROL: "İdare Kontrolünde",
      ONAYLANDI: "Onaylananlar",
      ALL: "Tüm Liste",
    };
    const stIcons = { BEKLIYOR: "⏳ Bekliyor", KONTROL: "🔎 Kontrolde", EKSIK: "⚠️ Eksik", ONAYLANDI: "✅ Onaylı", RET: "❌ Ret" };
    const grouped = new Map();
    for (const r of list) {
      const k = r.business_name || "İşletme";
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k).push(r);
    }

    const shareLink = `${window.location.origin}${window.location.pathname}?school=${encodeURIComponent(user.school?.code || "")}`;
    const lines = [
      `📲 *Dekont Yükleme Giriş Linki:*`,
      `${shareLink}`,
      `🏫 Okul Kodu: *${user.school?.code || ""}*`,
      `────────────────────`,
      `📋 *${user.school?.name || "DEKONT TAKİP"} — DEKONT LİSTESİ*`,
      `👤 ${user.full_name}`,
      `📂 ${filterNames[state.statusFilter] || state.statusFilter}${state.month !== "ALL" ? ` (${state.month})` : ""} — *${list.length} öğrenci*`,
      `────────────────────`,
    ];
    let idx = 1;
    for (const [biz, items] of grouped.entries()) {
      lines.push(`\n🏢 *${biz}*`);
      for (const r of items) {
        const notePart = r.admin_note ? ` — Not: ${r.admin_note}` : "";
        const isApprOnly = Boolean(r.is_approval_only || (r.parent_approval_missing && Number(r.expected_amount || 0) <= 0));
        const amtText = isApprOnly
          ? (r.parent_approval_missing ? "⚠️ Veli onayı eksik" : "🛠️ Usta öğretici onayı eksik")
          : formatTL(r.expected_amount);
        lines.push(`  ${idx++}. ${r.student_name} (${r.month}) | ${amtText} | ${stIcons[r.status] || r.status}${notePart}`);
      }
    }
    const fullText = lines.join("\n");

    const box = openModal(`
      <div class="card-header">
        <div class="card-title">📤 Listeyi Paylaş (${list.length} öğrenci)</div>
        <button class="btn btn-ghost btn-sm" id="sl-close">✕</button>
      </div>
      <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">Aşağıdaki liste gruplarda paylaşmaya uygun tablo formatında hazırlandı. İsterseniz metni düzenleyip doğrudan paylaşabilirsiniz.</p>
      <textarea id="sl-textarea" class="textarea" rows="13" style="font-family:monospace; font-size:12px;">${esc(fullText)}</textarea>
      <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:14px; flex-wrap:wrap;">
        <button type="button" class="btn btn-outline" id="sl-copy">📋 Metni Kopyala</button>
        <button type="button" class="btn btn-whatsapp" id="sl-wa">📤 Paylaş</button>
      </div>
    `, { wide: true });

    box.querySelector("#sl-close").onclick = closeModal;
    box.querySelector("#sl-copy").onclick = async () => {
      const txt = box.querySelector("#sl-textarea").value;
      try {
        await navigator.clipboard.writeText(txt);
        toast("Liste panoya kopyalandı! WhatsApp grubuna yapıştırabilirsiniz.", "success");
      } catch (_) {
        box.querySelector("#sl-textarea").select();
        document.execCommand("copy");
        toast("Liste kopyalandı!", "success");
      }
    };
    box.querySelector("#sl-wa").onclick = async () => {
      const txt = box.querySelector("#sl-textarea").value;
      if (navigator.share) {
        try {
          await navigator.share({ title: "Dekont Listesi", text: txt });
          return;
        } catch (_) {}
      }
      window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, "_blank", "noopener");
    };
  }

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
      if (state.periodId && user.role !== "ISLETME") params.set("period_id", String(state.periodId));
      if (state.month !== "ALL") params.set("month", state.month);
      if (state.business !== "ALL") params.set("business", state.business);
      const data = await apiFetch(`/api/v1/records/?${params.toString()}`);
      state.records = data.records || [];
      state.counts = data.counts || {};
      state.filters = data.filters || { months: [], businesses: [] };
      state.submissionOpen = data.submission_open;
      state.periodReadOnly = Boolean(data.period_read_only);
      if (Array.isArray(data.periods)) {
        state.periods = data.periods;
        state.activePeriodId = data.active_period_id || data.periods.find((p) => p.is_active)?.id || null;
        if (state.periodId === null) state.periodId = data.selected_period_id || state.activePeriodId;
      }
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
      if (res.late_payment_notice) {
        const notice = res.late_payment_notice;
        const winLabel = notice.period_label_with_window || formatLateWindowLabel(notice.period_month);
        const box = openModal(`
          <div class="card-header">
            <div class="card-title" style="color:#b45309;">⏰ Geç Ödeme Bilgilendirmesi</div>
            <button class="btn btn-ghost btn-sm" id="lp-close">✕</button>
          </div>
          <div style="background:#fffbeb; border:1px solid #fcd34d; color:#92400e; padding:14px 16px; border-radius:12px; font-size:14px; line-height:1.65; margin-bottom:14px;">
            <strong>✅ Dekontunuz başarıyla kaydedildi.</strong><br/><br/>
            Geç ödeme gerçekleştirdiğiniz için <strong>${esc(notice.record_month)}</strong> dönemi kapanmıştır.
            Yüklediğiniz dekont sistemde kayıt altına alınmıştır ve <strong>${esc(winLabel)} ile işleme alınacaktır.</strong>
          </div>
          <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:14px;">
            👤 <strong>${esc(rec.student_name)}</strong> • 🏢 ${esc(rec.business_name)}
          </div>
          <div style="display:flex; justify-content:flex-end;">
            <button type="button" class="btn btn-primary" id="lp-ok">Anladım / Tamam</button>
          </div>
        `);
        box.querySelector("#lp-close").onclick = closeModal;
        box.querySelector("#lp-ok").onclick = closeModal;
      } else if (res.auto_approved) {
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
                      <div>
                        <strong>📄 ${esc(f.original_name)}</strong>
                        <span style="font-size:12px; color:var(--text-muted); margin-left:6px;">${formatBytes(f.file_size)} • ${esc(formatDate(f.created_at))}</span>
                      </div>
                      ${
                        f.file_status === "ACTIVE" && rec.status !== "ONAYLANDI" && !state.periodReadOnly
                          ? `<button type="button" class="btn btn-danger btn-sm" data-del-file="${f.id}">🗑️ Yanlış Yükledim (Sil)</button>`
                          : `<span class="badge badge-${f.file_status === "APPROVED" ? "ONAYLANDI" : "EKSIK"}">${f.file_status === "APPROVED" ? "Onaylandı (Kilitli)" : f.file_status}</span>`
                      }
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

      box.querySelectorAll("[data-del-file]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("Bu yanlış yüklenen dekontu silmek istediğinize emin misiniz? (Drive'dan da kaldırılır.)")) return;
          btn.disabled = true;
          btn.textContent = "Siliniyor...";
          try {
            await apiFetch(`/api/v1/files/${btn.dataset.delFile}`, { method: "DELETE" });
            invalidateRecordCache(rec.id);
            toast("🗑️ Yanlış yüklenen dekont silindi.", "success");
            closeModal();
            await loadData();
          } catch (err) {
            toast(err.message, "error");
            btn.disabled = false;
            btn.textContent = "🗑️ Yanlış Yükledim (Sil)";
          }
        });
      });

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

    const monthOpts = [`<option value="ALL">Tüm Maaş Ayları</option>`]
      .concat((state.filters.months || []).map((m) => `<option value="${esc(m)}" ${m === state.month ? "selected" : ""}>${esc(m)}</option>`))
      .join("");
    const bizOpts = [`<option value="ALL">Tüm İşletmeler</option>`]
      .concat((state.filters.businesses || []).map((b) => `<option value="${esc(b)}" ${b === state.business ? "selected" : ""}>${esc(b)}</option>`))
      .join("");
    const periodOpts = (state.periods || [])
      .map((p) => `<option value="${p.id}" ${String(state.periodId) === String(p.id) ? "selected" : ""}>📂 ${esc(p.name)}${p.is_active ? " (Aktif)" : " (Arşiv)"}</option>`)
      .join("");
    const activePeriodObj = (state.periods || []).find((p) => p.is_active) || state.periods?.[0] || null;
    const selectedPeriodObj = (state.periods || []).find((p) => String(p.id) === String(state.periodId)) || activePeriodObj;
    const showInstallBanner = !isStandalonePwa() && !state.installBannerDismissed && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");

    container.innerHTML = `
      <div class="portal-shell">
        <header class="portal-header">
          <div class="portal-header-top">
            <div class="portal-brand">
              <img src="./icon.svg" alt="" class="portal-logo" />
              <div class="portal-school-name">${esc(user.school?.name || "Dekont Takip Pro")}</div>
            </div>
            <div class="portal-actions">
              <button class="btn btn-outline btn-sm portal-notif-btn" id="portal-notifs" title="Bildirimler">
                <span>🔔</span><span class="portal-btn-label"> Bildirimler</span>
                <span id="portal-notif-badge" class="portal-notif-badge" style="display:${state.unreadCount > 0 ? "inline-flex" : "none"};">${state.unreadCount}</span>
              </button>
              <button class="btn btn-outline btn-sm portal-icon-btn" id="portal-password" title="Şifre Değiştir">🔑</button>
              <button class="btn btn-outline btn-sm portal-icon-btn" id="portal-refresh" title="Yenile">🔄</button>
              <button class="btn btn-danger btn-sm" id="portal-logout">Çıkış</button>
            </div>
          </div>
          <div class="portal-identity-bar">
            <div class="portal-identity-name">${user.role === "ISLETME" ? "🏢" : "👨‍🏫"} ${esc(user.full_name)}</div>
            <div class="portal-identity-meta">
              <span class="portal-role-pill">${esc(ROLE_LABELS[user.role] || user.role)}</span>
              ${selectedPeriodObj ? `<span class="portal-role-pill" style="background:rgba(16,185,129,0.22); color:#ecfdf5; border-color:rgba(16,185,129,0.38);">📂 ${esc(selectedPeriodObj.name)}</span>` : ""}
              ${selectedPeriodObj?.late_collection_mode ? `<span class="portal-role-pill" style="background:rgba(245,158,11,0.24); color:#fef3c7; border-color:rgba(245,158,11,0.45);">🕒 Geç Ödeme Modu</span>` : ""}
            </div>
          </div>
        </header>

        <main class="portal-body">
          ${
            state.periodReadOnly
              ? `<div class="closed-banner" style="background:#eff6ff; border-color:#93c5fd; color:#1e3a8a;">📦 <strong>Arşiv Dönemi (${esc(selectedPeriodObj?.name || "")}):</strong> Geçmiş dönem dekontlarını görüntüleyebilirsiniz. Yeni yükleme için aktif dönemi seçin.</div>`
              : !state.submissionOpen
              ? `<div class="closed-banner">🔒 Dekont toplama dönemi okul idaresi tarafından şu an kapatılmıştır. Mevcut durumlarınızı görüntüleyebilirsiniz.</div>`
              : selectedPeriodObj?.late_collection_mode
              ? `<div class="closed-banner" style="background:#fffbeb; border-color:#fcd34d; color:#92400e;">🕒 <strong>Geç Ödeme Dönemi Aktif:</strong> Normal dönem kapanmıştır. Şu an yükleyeceğiniz dekontlar kayıt altına alınacak ve <strong>${esc(formatLateWindowLabel(selectedPeriodObj.month_label))} ile işleme alınacaktır.</strong></div>`
              : ""
          }

          ${
            showInstallBanner
              ? `<div class="install-guide-banner">
                  <div style="font-size:12.5px; line-height:1.4; flex:1; min-width:200px;">
                    <strong>📲 Uygulamayı Telefonunuza Kurun</strong><br/>
                    ${
                      isIosDevice()
                        ? `<span>iPhone'da <strong>Safari</strong>'den açıp alttaki <strong>Paylaş (⬆️) → Ana Ekrana Ekle</strong> deyin; uygulama gibi çalışsın ve bildirimler gelsin.</span>`
                        : `<span>Ana ekrana ekleyerek uygulama gibi açabilir, WhatsApp'tan doğrudan dekont paylaşabilirsiniz.</span>`
                    }
                  </div>
                  <div style="display:flex; gap:6px; align-items:center;">
                    ${!isIosDevice() && window.__deferredInstallPrompt ? `<button type="button" class="btn btn-primary btn-sm" id="portal-install-pwa">📲 Kur</button>` : ""}
                    <button type="button" class="btn btn-ghost btn-sm" id="portal-dismiss-install" title="Gizle">✕</button>
                  </div>
                </div>`
              : ""
          }

          ${
            state.pushState.supported && !state.pushState.subscribed && state.pushState.permission !== "denied"
              ? `<div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; background:linear-gradient(135deg,#eef2ff,#e0f2fe); border:1px solid #c7d2fe; border-radius:12px; padding:10px 14px; margin-bottom:12px;">
                  <div style="font-size:12.5px; color:#1e3a8a; line-height:1.35;">
                    <strong>🔔 Telefon Bildirimlerini Açın</strong> — Yeni liste, duyuru ve dekont onayları uygulama kapalıyken bile telefonunuzun üst ekranına sesli düşsün.
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" id="portal-enable-push-banner">🔔 Bildirimleri Aç</button>
                </div>`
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
            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap:10px; align-items:center;">
              <input class="input" id="portal-search" type="search" placeholder="🔍 Öğrenci veya işletme ara..." value="${esc(state.q)}" />
              ${user.role !== "ISLETME" && state.periods.length > 0 ? `<select class="select" id="portal-period" title="Dönem / Geçmiş Arşiv">${periodOpts}</select>` : ""}
              <select class="select" id="portal-month">${monthOpts}</select>
              ${user.role !== "ISLETME" ? `<select class="select" id="portal-biz">${bizOpts}</select>` : ""}
              ${user.role === "OGRETMEN" ? `<button type="button" class="btn btn-outline" id="portal-biz-passwords">🔑 İşletme Şifreleri</button>` : ""}
              ${user.role !== "ISLETME" ? `<button type="button" class="btn btn-whatsapp" id="portal-share-list">📤 Listeyi Paylaş</button>` : ""}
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
                      const isApprOnly = Boolean(r.is_approval_only || (r.parent_approval_missing && Number(r.expected_amount || 0) <= 0));
                      const primaryApprKind = r.parent_approval_missing ? "parent" : "business";
                      const cls =
                        isApprOnly
                          ? "rejected"
                          : r.status === "EKSIK"
                          ? "needs-action"
                          : r.status === "RET"
                          ? "rejected"
                          : r.status === "ONAYLANDI"
                          ? "approved"
                          : "";
                      const canUpload = !isApprOnly && state.submissionOpen && r.status !== "ONAYLANDI";
                      return `
                        <div class="student-card ${cls}" data-card-id="${r.id}">
                          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                            <div>
                              <div style="font-size:15.5px; font-weight:800; display:flex; align-items:center; flex-wrap:wrap; gap:6px;">
                                <span>${esc(r.student_name)}</span>
                                ${r.parent_approval_missing ? `<button type="button" class="approval-alert-pill" data-approval-rec="${r.id}" data-approval-kind="parent" title="Detay ve onay linki için tıklayın">- Veli onayı eksik !</button>` : ""}
                                ${r.business_approval_missing ? `<button type="button" class="approval-alert-pill biz" data-approval-rec="${r.id}" data-approval-kind="business" title="Detay ve onay linki için tıklayın">- Usta öğretici onayı eksik !</button>` : ""}
                              </div>
                              <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">🏢 ${esc(r.business_name)}</div>
                            </div>
                            ${isApprOnly ? `<span class="badge badge-RET">Onay Eksik</span>` : statusBadge(r.status)}
                          </div>

                          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:13px; background:var(--surface-alt); padding:8px 10px; border-radius:8px;">
                            <span>📅 <strong>${esc(r.month)}</strong></span>
                            ${
                              isApprOnly
                                ? `<button type="button" class="approval-alert-pill ${primaryApprKind === "business" ? "biz" : ""}" data-approval-rec="${r.id}" data-approval-kind="${primaryApprKind}" title="Detay ve onay linki için tıklayın">${r.parent_approval_missing ? "⚠️ Veli onayı eksik !" : "🛠️ Usta öğretici onayı eksik !"}</button>`
                                : `<span>💰 <strong>${formatTL(r.expected_amount)}</strong></span>`
                            }
                            <span>${isApprOnly ? "🚫 Maaş hesaplanmadı" : `📎 ${r.active_file_count} belge`}</span>
                          </div>

                          ${r.is_late_upload ? `<div style="background:#fffbeb; border:1px solid #fde68a; color:#92400e; border-radius:8px; padding:7px 10px; font-size:12px; font-weight:600;">🕒 Geç ödeme kaydı: <strong>${esc(formatLateWindowLabel(selectedPeriodObj?.month_label))}</strong> ile işleme alınacaktır.</div>` : ""}
                          ${r.admin_note ? `<div class="card-note-box">💬 İdare Notu: ${esc(r.admin_note)}</div>` : ""}

                          <div style="display:flex; gap:8px; margin-top:auto; flex-wrap:wrap;">
                            ${
                              r.active_file_count > 0 || r.rejected_file_count > 0
                                ? `<button type="button" class="btn btn-outline btn-sm" data-view-rec="${r.id}">👁️ Belgeler (${r.active_file_count})</button>`
                                : ""
                            }
                            ${
                              isApprOnly
                                ? `<button type="button" class="btn btn-outline btn-sm" style="flex:1; border-color:#fca5a5; color:#b91c1c; font-weight:700;" data-approval-rec="${r.id}" data-approval-kind="${primaryApprKind}">⚠️ ${r.parent_approval_missing ? "Veli Onayı Eksik — Detay & Link" : "Usta Öğr. Onayı Eksik — Detay & Link"}</button>`
                                : canUpload && state.sharedFiles.length > 0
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

    container.querySelector("#portal-notifs")?.addEventListener("click", openNotificationsModal);
    container.querySelector("#portal-enable-push-banner")?.addEventListener("click", () => handleEnablePush({ sendTest: true }));
    container.querySelector("#portal-install-pwa")?.addEventListener("click", async () => {
      const promptEvt = window.__deferredInstallPrompt;
      if (!promptEvt) return;
      promptEvt.prompt();
      await promptEvt.userChoice.catch(() => {});
      window.__deferredInstallPrompt = null;
      state.installBannerDismissed = true;
      draw();
    });
    container.querySelector("#portal-dismiss-install")?.addEventListener("click", () => {
      localStorage.setItem("dekont_install_dismissed", "1");
      state.installBannerDismissed = true;
      draw();
    });
    container.querySelector("#portal-period")?.addEventListener("change", (e) => {
      state.periodId = Number(e.target.value);
      state.month = "ALL";
      loadData();
    });
    container.querySelector("#portal-biz-passwords")?.addEventListener("click", openTeacherBusinessesModal);
    container.querySelector("#portal-share-list")?.addEventListener("click", openShareListModal);
    container.querySelector("#portal-password")?.addEventListener("click", () => { if (onChangePassword) onChangePassword(); });
    container.querySelector("#portal-refresh")?.addEventListener("click", () => { loadData(); refreshNotifications(); });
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

    container.querySelectorAll("[data-approval-rec]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const rec = state.records.find((r) => r.id === Number(btn.dataset.approvalRec));
        if (rec) openApprovalInfoModal(rec, btn.dataset.approvalKind);
      });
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

  await Promise.all([loadData(), refreshNotifications(), refreshPushState()]);
  draw();
}
