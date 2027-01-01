import { apiFetch, getLastSchoolCode, setLastSchoolCode, setToken } from "./api.js";
import { esc, toast } from "./utils.js";

export async function renderLogin(container, { onLoginSuccess }) {
  const urlParams = new URLSearchParams(window.location.search);
  const querySchool = (urlParams.get("school") || "").trim().toUpperCase();

  let schools = [];
  try {
    const res = await apiFetch("/api/v1/auth/schools/public");
    schools = res.schools || [];
  } catch (_) {}

  const defaultCode = querySchool || getLastSchoolCode() || schools[0]?.code || "ORNEK-MESEM";
  const hasDemo = schools.some((s) => s.code === "ORNEK-MESEM");

  let activeTab = "login";

  function draw() {
    container.innerHTML = `
      <div class="login-shell">
        <div class="login-hero">
          <div class="brand-row">
            <img src="./icon.svg" alt="Dekont Takip Pro" />
            <div>
              <div class="brand-title">Dekont Takip Pro</div>
              <div class="brand-sub">Yeni Nesil MESEM Dekont & Onay Platformu</div>
            </div>
          </div>

          <div class="hero-content">
            <h1>Yüzlerce dekontu dakikalar içinde onaylayın.</h1>
            <p>
              İdare, koordinatör öğretmen ve işletmeler tek bir yüksek hızlı platformda buluşur.
              Sıfır bekleme, otomatik PDF tutar kontrolü, tek tıkla Excel aktarımı ve çoklu okul desteği.
            </p>
            <div class="hero-features">
              <div class="hero-feat">
                <strong>⚡ Anında Önizleme</strong>
                <span>Arka plan ön-yükleme ile öğrenciler arası 0 ms geçiş</span>
              </div>
              <div class="hero-feat">
                <strong>🎯 Nokta Atışı Ret & Geri Al</strong>
                <span>Tek belgeyi reddedin, diğer eksik belgeler güvende kalsın</span>
              </div>
              <div class="hero-feat">
                <strong>📱 Mobil + WhatsApp Paylaş</strong>
                <span>Telefona uygulama gibi kurulur, doğrudan dekont yüklenir</span>
              </div>
              <div class="hero-feat">
                <strong>🏫 Çoklu Okul (SaaS)</strong>
                <span>Her okul kendi koduyla izole veritabanında çalışır</span>
              </div>
            </div>
          </div>

          <div class="brand-sub">v2.0 • Bilgisayar, Android ve iOS Uyumlu</div>
        </div>

        <div class="login-panel">
          <div class="login-card">
            <div style="text-align:center; margin-bottom:18px;">
              <img src="./icon.svg" alt="" style="width:48px; height:48px; margin-bottom:8px;" />
              <h2 style="font-size:21px; font-weight:800;">Dekont Takip Pro</h2>
              <p style="font-size:12.5px; color:var(--text-muted);">İdare • Öğretmen • İşletme Girişi</p>
            </div>

            <div class="tabs-pill">
              <button type="button" class="${activeTab === "login" ? "active" : ""}" data-tab="login">Giriş Yap</button>
              <button type="button" class="${activeTab === "register" ? "active" : ""}" data-tab="register">Yeni Okul Kaydı</button>
            </div>

            ${activeTab === "login" ? renderLoginForm(schools, defaultCode, hasDemo) : renderRegisterForm()}
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        draw();
      });
    });

    if (activeTab === "login") {
      const form = container.querySelector("#login-form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        const school_code = form.school_code.value.trim().toUpperCase();
        const username = form.username.value.trim();
        const password = form.password.value;
        btn.disabled = true;
        btn.textContent = "Giriş yapılıyor...";
        try {
          const data = await apiFetch("/api/v1/auth/login", {
            method: "POST",
            body: JSON.stringify({ school_code, username, password }),
          });
          setToken(data.access_token);
          setLastSchoolCode(school_code);
          toast(`Hoş geldiniz, ${data.user.full_name}`, "success");
          onLoginSuccess(data.user);
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "Sisteme Giriş Yap";
        }
      });

      container.querySelectorAll("[data-demo-user]").forEach((chip) => {
        chip.addEventListener("click", () => {
          form.school_code.value = "ORNEK-MESEM";
          form.username.value = chip.dataset.demoUser;
          form.password.value = chip.dataset.demoPass;
          form.requestSubmit();
        });
      });
    } else {
      const form = container.querySelector("#register-school-form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Okul oluşturuluyor...";
        try {
          const payload = {
            school_code: form.school_code.value.trim().toUpperCase(),
            school_name: form.school_name.value.trim(),
            city: form.city.value.trim(),
            admin_full_name: form.admin_full_name.value.trim(),
            admin_username: form.admin_username.value.trim(),
            admin_password: form.admin_password.value,
          };
          const data = await apiFetch("/api/v1/auth/register-school", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          setToken(data.access_token);
          setLastSchoolCode(payload.school_code);
          toast(`'${payload.school_name}' başarıyla kuruldu!`, "success");
          onLoginSuccess(data.user);
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "Okulu Oluştur ve Başla";
        }
      });
    }
  }

  draw();
}

function renderLoginForm(schools, defaultCode, hasDemo) {
  const options = schools
    .map((s) => `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}</option>`)
    .join("");
  return `
    <form id="login-form">
      <div class="form-group">
        <label class="form-label">Okul Kodu</label>
        <input class="input" name="school_code" list="school-code-list" value="${esc(defaultCode)}" placeholder="Örn: ACARLAR-MESEM" required />
        <datalist id="school-code-list">${options}</datalist>
      </div>
      <div class="form-group">
        <label class="form-label">Kullanıcı Adı (veya Vergi No / TC)</label>
        <input class="input" name="username" placeholder="Örn: idare, ekin, vergino" autocomplete="username" required />
      </div>
      <div class="form-group">
        <label class="form-label">Şifre</label>
        <input class="input" type="password" inputmode="numeric" name="password" placeholder="••••••" autocomplete="current-password" required />
      </div>
      <button type="submit" class="btn btn-primary btn-lg" style="width:100%; margin-top:6px;">Sisteme Giriş Yap</button>
    </form>

    ${hasDemo ? `
      <div class="demo-box">
        <div class="demo-box-title">⚡ Tek Tıkla Demo Deneyimi (ORNEK-MESEM)</div>
        <div class="demo-chips">
          <button type="button" class="demo-chip" data-demo-user="idare" data-demo-pass="1234">🏛️ İdare Paneli</button>
          <button type="button" class="demo-chip" data-demo-user="ahmet.hoca" data-demo-pass="1234">👨‍🏫 Öğretmen</button>
          <button type="button" class="demo-chip" data-demo-user="egeteknik" data-demo-pass="1234">🏢 İşletme</button>
          <button type="button" class="demo-chip" data-demo-user="superadmin" data-demo-pass="super123">🌐 Süper Admin</button>
        </div>
      </div>
    ` : ""}
  `;
}

function renderRegisterForm() {
  return `
    <form id="register-school-form">
      <div class="form-group">
        <label class="form-label">Okul Kodu (Benzersiz, boşluksuz)</label>
        <input class="input" name="school_code" placeholder="Örn: ACARLAR-MESEM" required />
      </div>
      <div class="form-group">
        <label class="form-label">Okul Adı</label>
        <input class="input" name="school_name" placeholder="Örn: Acarlar Mesleki Eğitim Merkezi" required />
      </div>
      <div class="form-group">
        <label class="form-label">İl / İlçe</label>
        <input class="input" name="city" placeholder="Örn: Aydın / İncirliova" />
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
        <div class="form-group">
          <label class="form-label">Yönetici Adı Soyadı</label>
          <input class="input" name="admin_full_name" placeholder="Okul İdaresi" required />
        </div>
        <div class="form-group">
          <label class="form-label">Yönetici Kullanıcı Adı</label>
          <input class="input" name="admin_username" placeholder="idare" required />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Yönetici Şifresi</label>
        <input class="input" type="password" name="admin_password" placeholder="En az 4 karakter" required />
      </div>
      <button type="submit" class="btn btn-primary btn-lg" style="width:100%;">Okulu Oluştur ve Başla</button>
    </form>
  `;
}
