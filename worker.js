// Dekont Takip Pro v2.0 — Cloudflare Workers + D1 + Multi-School Google Drive API v3
// Zero npm dependencies (100% native Web Crypto + Fetch + D1).

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const OAUTH_SCOPES = "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";

const enc = new TextEncoder();
const dec = new TextDecoder();

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Expose-Headers": "Content-Disposition",
    "Vary": "Origin",
  };
}

function jsonResp(data, status = 200, request = null, env = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...(request ? corsHeaders(request, env) : {}),
    },
  });
}

function b64uEncode(bytes) {
  let str = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) str += String.fromCharCode(arr[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64uDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexEncode(bytes) {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = hexEncode(saltBytes);
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return `pbkdf2_sha256$${salt}$${hexEncode(bits)}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, salt, expected] = stored.split("$");
    if (scheme !== "pbkdf2_sha256") return false;
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
      key,
      256
    );
    return hexEncode(bits) === expected;
  } catch {
    return false;
  }
}

async function signJwt(payload, secret, expSeconds = 60 * 60 * 24 * 7) {
  const header = b64uEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const now = Math.floor(Date.now() / 1000);
  const body = b64uEncode(enc.encode(JSON.stringify({ ...payload, iat: now, exp: now + expSeconds })));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64uEncode(sig)}`;
}

async function verifyJwt(token, secret) {
  const parts = (token || "").split(".");
  if (parts.length !== 3) throw new Error("Geçersiz oturum");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("HMAC", key, b64uDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error("Geçersiz imza");
  const payload = JSON.parse(dec.decode(b64uDecode(parts[1])));
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) throw new Error("Oturum süresi doldu");
  return payload;
}

async function aesKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptToken(plain, secret) {
  if (!plain) return "";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await aesKey(secret);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(plain));
  return `${b64uEncode(iv)}.${b64uEncode(ct)}`;
}

async function decryptToken(cipher, secret) {
  if (!cipher) return "";
  try {
    const [ivB64, ctB64] = cipher.split(".");
    const k = await aesKey(secret);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64uDecode(ivB64) }, k, b64uDecode(ctB64));
    return dec.decode(pt);
  } catch {
    return "";
  }
}

function concatBytes(...arrays) {
  let len = 0;
  for (const a of arrays) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const k = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, dataBytes));
}

async function hkdfExpand(prk, info, length) {
  const block = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return block.slice(0, length);
}

let _cachedVapid = null;
async function getOrCreateVapid(env) {
  if (_cachedVapid) return _cachedVapid;
  const rowPub = await env.DB.prepare("SELECT v FROM app_settings WHERE k='vapid_public_b64u'").first();
  const rowPriv = await env.DB.prepare("SELECT v FROM app_settings WHERE k='vapid_private_jwk'").first();
  if (rowPub?.v && rowPriv?.v) {
    const privateJwk = JSON.parse(rowPriv.v);
    const privateKey = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    _cachedVapid = { publicKey: rowPub.v, privateKey };
    return _cachedVapid;
  }
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubB64u = b64uEncode(pubRaw);
  const privJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO app_settings (k, v) VALUES ('vapid_public_b64u', ?)").bind(pubB64u),
    env.DB.prepare("INSERT OR REPLACE INTO app_settings (k, v) VALUES ('vapid_private_jwk', ?)").bind(JSON.stringify(privJwk)),
  ]);
  _cachedVapid = { publicKey: pubB64u, privateKey: kp.privateKey };
  return _cachedVapid;
}

async function encryptWebPushPayload(p256dhB64u, authB64u, payloadObj) {
  const userPubRaw = b64uDecode(p256dhB64u);
  const userAuth = b64uDecode(authB64u);
  const uaPubKey = await crypto.subtle.importKey("raw", userPubRaw, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const asKp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", asKp.publicKey));
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaPubKey }, asKp.privateKey, 256));

  const prkKey = await hmacSha256(userAuth, ecdhSecret);
  const keyInfo = concatBytes(enc.encode("WebPush: info\0"), userPubRaw, asPubRaw);
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpand(prk, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(prk, enc.encode("Content-Encoding: nonce\0"), 12);

  const plaintext = concatBytes(enc.encode(JSON.stringify(payloadObj)), new Uint8Array([2]));
  const aesKeyObj = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKeyObj, plaintext));

  return concatBytes(salt, new Uint8Array([0, 0, 16, 0, 65]), asPubRaw, ciphertext);
}

async function signVapidJwt(vapid, endpoint) {
  const aud = new URL(endpoint).origin;
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = b64uEncode(enc.encode(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: "mailto:bilisim.ogretmeni.09@gmail.com",
  })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, vapid.privateKey, enc.encode(`${header}.${payload}`)));
  return `${header}.${payload}.${b64uEncode(sig)}`;
}

async function sendWebPushToUsers(env, schoolId, userIds, payloadObj) {
  const uniqIds = [...new Set((userIds || []).map(Number).filter(Boolean))];
  if (!uniqIds.length) return { total_devices: 0, delivered: 0, failed: 0 };
  const allSubs = (await env.DB.prepare("SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE school_id=?").bind(schoolId).all()).results || [];
  const idSet = new Set(uniqIds);
  const subs = allSubs.filter((s) => idSet.has(Number(s.user_id)));
  if (!subs.length) return { total_devices: 0, delivered: 0, failed: 0 };

  const vapid = await getOrCreateVapid(env);
  let delivered = 0, failed = 0, lastStatus = 0, lastError = "";
  const expiredIds = [];

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        const jwt = await signVapidJwt(vapid, sub.endpoint);
        const body = await encryptWebPushPayload(sub.p256dh, sub.auth, payloadObj);
        const r = await fetch(sub.endpoint, {
          method: "POST",
          headers: {
            Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            TTL: "86400",
            Urgency: "high",
          },
          body,
        });
        lastStatus = r.status;
        if (r.status >= 200 && r.status < 300) {
          delivered++;
        } else {
          failed++;
          lastError = await r.text().catch(() => `HTTP ${r.status}`);
          if (r.status === 404 || r.status === 410) expiredIds.push(sub.id);
        }
      } catch (e) {
        failed++;
        lastError = e?.message || "Push gönderim hatası";
      }
    })
  );

  if (expiredIds.length) {
    try {
      await env.DB.batch(expiredIds.map((id) => env.DB.prepare("DELETE FROM push_subscriptions WHERE id=?").bind(id)));
    } catch {}
  }
  return { total_devices: subs.length, delivered, failed, last_status: lastStatus, last_error: lastError };
}

function getSecret(env) {
  return env.JWT_SECRET || "dekont-takip-pro-default-change-me";
}

function serializeSchool(s) {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    city: s.city || "",
    submission_open: Boolean(s.submission_open),
    active_month: s.active_month || "",
    auto_approve_enabled: Boolean(s.auto_approve_enabled),
    pay_day_start: Number(s.pay_day_start || 1),
    pay_day_end: Number(s.pay_day_end || 8),
    drive_connected: Boolean(s.drive_connected),
    drive_email: s.drive_email || "",
    whatsapp_template: s.whatsapp_template || "",
    min_wage_net: Number(s.min_wage_net || 22104.67),
    parent_approval_url: s.parent_approval_url || "https://meb.ai/UlTnVEY",
    business_approval_url: s.business_approval_url || "https://meb.ai/UlTnVEY",
  };
}

function serializeUser(u, s) {
  return {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    related_name: u.related_name,
    role: u.role,
    phone: u.phone || "",
    must_change_password: Boolean(u.must_change_password),
    school: serializeSchool(s),
    ads: { enabled: false, show_for_roles: ["OGRETMEN", "ISLETME"] },
    app_version: "2.1.0-cloud",
  };
}

function parseJsonSafe(str) {
  if (!str) return null;
  try { return JSON.parse(str); } catch { return null; }
}

function serializeFile(f) {
  return {
    id: f.id,
    record_id: f.record_id,
    original_name: f.original_name,
    mime_type: f.mime_type,
    is_pdf: (f.mime_type || "").toLowerCase().includes("pdf"),
    file_size: f.file_size || 0,
    file_status: f.file_status,
    reject_reason: f.reject_reason || "",
    uploaded_by_name: f.uploaded_by_name || "",
    uploaded_by_role: f.uploaded_by_role || "",
    detected_amount: f.detected_amount,
    amount_match: f.amount_match || "UNKNOWN",
    extracted_summary: f.extracted_summary || "",
    verification: parseJsonSafe(f.verification_json),
    storage_backend: f.storage_backend || "gdrive",
    drive_web_link: f.drive_web_link || "",
    has_thumb: false,
    created_at: f.created_at,
  };
}

function buildCleanFilename(student, month, amount, business, ext, tag = "") {
  const clean = (s) => String(s || "").replace(/[\\/:*?"<>|]/g, "").trim();
  const base = `${clean(student)} - ${clean(month)} - ${Number(amount || 0).toFixed(2)} - ${clean(business).slice(0, 70)}`;
  return `${tag ? `${base} ${tag}` : base}${ext}`;
}

function slugUsername(name) {
  const tr = { ı: "i", İ: "i", ğ: "g", Ğ: "g", ü: "u", Ü: "u", ş: "s", Ş: "s", ö: "o", Ö: "o", ç: "c", Ç: "c" };
  const s = String(name || "").replace(/[ıİğĞüÜşŞöÖçÇ]/g, (ch) => tr[ch] || ch).toLowerCase();
  const parts = s.match(/[a-z0-9]+/g) || [];
  if (!parts.length) return `user${Math.floor(1000 + Math.random() * 8999)}`;
  return (parts.length === 1 ? parts[0] : `${parts[0]}.${parts[1]}`).slice(0, 28);
}

// ============ GOOGLE DRIVE API v3 HELPERS ============
async function getValidDriveToken(env, school) {
  if (!school.drive_connected || !school.drive_refresh_token) {
    throw new Error("Bu okulun Google Drive bağlantısı aktif değil. Lütfen Yönetim → Google Drive sekmesinden bağlayın.");
  }
  const secret = getSecret(env);
  if (school.drive_access_token && school.drive_token_expiry) {
    const expMs = Date.parse(school.drive_token_expiry);
    if (!isNaN(expMs) && expMs > Date.now() + 90_000) {
      const cached = await decryptToken(school.drive_access_token, secret);
      if (cached) return cached;
    }
  }
  const refreshToken = await decryptToken(school.drive_refresh_token, secret);
  if (!refreshToken) throw new Error("Drive oturumu okunamadı, lütfen Drive'ı yeniden bağlayın.");

  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID || "",
      client_secret: env.GOOGLE_CLIENT_SECRET || "",
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!resp.ok) throw new Error(`Google Drive token yenilenemedi (${resp.status})`);
  const data = await resp.json();
  const encAccess = await encryptToken(data.access_token, secret);
  const expIso = new Date(Date.now() + Number(data.expires_in || 3500) * 1000).toISOString();
  await env.DB.prepare("UPDATE schools SET drive_access_token=?, drive_token_expiry=? WHERE id=?")
    .bind(encAccess, expIso, school.id)
    .run();
  return data.access_token;
}

async function findOrCreateFolder(token, name, parentId = null) {
  const safeName = name.replace(/'/g, "\\'");
  let q = `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and trashed=false`;
  if (parentId) q += ` and '${parentId}' in parents`;
  const listR = await fetch(`${DRIVE_API}/files?${new URLSearchParams({ q, fields: "files(id,name)" })}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (listR.ok) {
    const listD = await listR.json();
    if (listD.files?.length) return listD.files[0].id;
  }
  const meta = { name, mimeType: "application/vnd.google-apps.folder" };
  if (parentId) meta.parents = [parentId];
  const createR = await fetch(`${DRIVE_API}/files?fields=id`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(meta),
  });
  if (!createR.ok) throw new Error(`Drive klasörü oluşturulamadı (${name})`);
  return (await createR.json()).id;
}

async function ensureSchoolFolders(env, school) {
  const token = await getValidDriveToken(env, school);
  const rootId = school.drive_root_folder_id || (await findOrCreateFolder(token, `Dekont Takip Pro - ${school.code}`));
  const pendingId = school.drive_pending_folder_id || (await findOrCreateFolder(token, "1 - Kontrol Edilenler", rootId));
  const approvedId = school.drive_approved_folder_id || (await findOrCreateFolder(token, "2 - Onaylananlar", rootId));
  const missingId = school.drive_missing_folder_id || (await findOrCreateFolder(token, "3 - Eksikler", rootId));
  const rejectedId = school.drive_rejected_folder_id || (await findOrCreateFolder(token, "4 - Ret Edilenler", rootId));

  await env.DB.prepare(
    `UPDATE schools SET drive_root_folder_id=?, drive_pending_folder_id=?, drive_approved_folder_id=?, drive_missing_folder_id=?, drive_rejected_folder_id=? WHERE id=?`
  ).bind(rootId, pendingId, approvedId, missingId, rejectedId, school.id).run();

  return { schoolRoot: rootId, root: rootId, pending: pendingId, approved: approvedId, missing: missingId, rejected: rejectedId, sources: rootId };
}

const TR_MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const TR_MONTHS_UPPER = ["OCAK", "ŞUBAT", "MART", "NİSAN", "MAYIS", "HAZİRAN", "TEMMUZ", "AĞUSTOS", "EYLÜL", "EKİM", "KASIM", "ARALIK"];

function buildDefaultPeriodName(year, monthNum) {
  const idx = Math.max(1, Math.min(12, Number(monthNum) || 1)) - 1;
  const mm = String(idx + 1).padStart(2, "0");
  return `${Number(year) || new Date().getFullYear()}-${mm}-${TR_MONTHS_UPPER[idx]} DEKONTLARI`;
}

function shortPeriodLabel(periodName) {
  return String(periodName || "")
    .replace(/\s+DEKONTLARI$/i, "")
    .trim();
}

function guessMonthNumFromLabel(label) {
  const norm = trNormKey(label);
  for (let i = 0; i < TR_MONTHS.length; i++) {
    if (norm.includes(trNormKey(TR_MONTHS[i]))) return i + 1;
  }
  return new Date().getMonth() + 1;
}

function formatLateMonthWithWindow(monthLabel, school) {
  const clean = String(monthLabel || "").trim() || "sonraki ay";
  const mNum = guessMonthNumFromLabel(clean);
  const nextMonth = TR_MONTHS[mNum % 12];
  const pStart = Number(school?.pay_day_start || 1);
  const pEnd = Number(school?.pay_day_end || 6);
  const normClean = trNormKey(clean);
  const hasKnownMonth = TR_MONTHS.some((m) => normClean.includes(trNormKey(m)));
  if (!hasKnownMonth) return `${clean} maaşları`;
  return `${clean} maaşları (${pStart}-${pEnd} ${nextMonth})`;
}

function serializePeriod(p, countsMap = null) {
  const fUrl = (id) => (id ? `https://drive.google.com/drive/folders/${id}` : "");
  return {
    id: p.id,
    school_id: p.school_id,
    name: p.name,
    year: Number(p.year || 2026),
    month_num: Number(p.month_num || 1),
    month_label: p.month_label || "",
    is_active: Boolean(p.is_active),
    is_archived: Boolean(p.is_archived),
    late_collection_mode: Boolean(p.late_collection_mode),
    records_count: countsMap ? Number(countsMap.get(p.id) || 0) : undefined,
    drive_folder_id: p.drive_folder_id || "",
    drive_folder_url: fUrl(p.drive_folder_id),
    sheet_url: p.drive_sheet_file_id ? `https://docs.google.com/spreadsheets/d/${p.drive_sheet_file_id}/edit` : "",
    folders: {
      root: { id: p.drive_folder_id || "", url: fUrl(p.drive_folder_id) },
      pending: { id: p.drive_pending_folder_id || "", url: fUrl(p.drive_pending_folder_id) },
      approved: { id: p.drive_approved_folder_id || "", url: fUrl(p.drive_approved_folder_id) },
      missing: { id: p.drive_missing_folder_id || "", url: fUrl(p.drive_missing_folder_id) },
      rejected: { id: p.drive_rejected_folder_id || "", url: fUrl(p.drive_rejected_folder_id) },
      sources: { id: p.drive_sources_folder_id || "", url: fUrl(p.drive_sources_folder_id) },
    },
    created_at: p.created_at,
  };
}

async function ensureSchoolPeriods(env, school) {
  let periods = (await env.DB.prepare("SELECT * FROM periods WHERE school_id=? ORDER BY is_active DESC, id DESC").bind(school.id).all()).results || [];
  if (periods.length === 0) {
    let monthLabel = (school.active_month || "").trim();
    if (!monthLabel) {
      const topM = await env.DB.prepare("SELECT month, COUNT(*) as c FROM receipt_records WHERE school_id=? GROUP BY month ORDER BY c DESC LIMIT 1").bind(school.id).first();
      monthLabel = (topM?.month || TR_MONTHS[new Date().getMonth()]).trim();
    }
    const mNum = guessMonthNumFromLabel(monthLabel);
    const nowYear = new Date().getFullYear();
    const yr = mNum > (new Date().getMonth() + 1) ? nowYear - 1 : nowYear;
    const pName = buildDefaultPeriodName(yr, mNum);
    const ins = await env.DB.prepare(
      `INSERT INTO periods (school_id, name, year, month_num, month_label, is_active, is_archived, drive_folder_id, drive_pending_folder_id, drive_approved_folder_id, drive_missing_folder_id, drive_rejected_folder_id, drive_sources_folder_id, drive_sheet_file_id)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, '', ?)`
    ).bind(
      school.id, pName, yr, mNum, monthLabel,
      school.drive_root_folder_id || "",
      school.drive_pending_folder_id || "",
      school.drive_approved_folder_id || "",
      school.drive_missing_folder_id || "",
      school.drive_rejected_folder_id || "",
      school.drive_sheet_file_id || ""
    ).run();
    const pid = ins.meta.last_row_id;
    await env.DB.prepare("UPDATE receipt_records SET period_id=? WHERE school_id=? AND period_id IS NULL").bind(pid, school.id).run();
    periods = (await env.DB.prepare("SELECT * FROM periods WHERE school_id=? ORDER BY is_active DESC, id DESC").bind(school.id).all()).results || [];
  } else {
    const activeP = periods.find((p) => p.is_active) || periods[0];
    if (activeP) {
      await env.DB.prepare("UPDATE receipt_records SET period_id=? WHERE school_id=? AND period_id IS NULL").bind(activeP.id, school.id).run();
    }
  }
  const activePeriod = periods.find((p) => p.is_active) || periods[0];
  return { periods, activePeriod };
}

async function isDriveFolderAlive(token, folderId) {
  if (!folderId) return false;
  try {
    const r = await fetch(`${DRIVE_API}/files/${folderId}?fields=id,trashed`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return false;
    const d = await r.json();
    return Boolean(d?.id) && !d.trashed;
  } catch {
    return false;
  }
}

async function ensurePeriodFolders(env, school, period) {
  const token = await getValidDriveToken(env, school);
  const schoolRootAlive = await isDriveFolderAlive(token, school.drive_root_folder_id);
  const schoolRootId = schoolRootAlive
    ? school.drive_root_folder_id
    : (await findOrCreateFolder(token, `Dekont Takip Pro - ${school.code}`));
  if (schoolRootId !== school.drive_root_folder_id) {
    await env.DB.prepare("UPDATE schools SET drive_root_folder_id=? WHERE id=?").bind(schoolRootId, school.id).run();
    school.drive_root_folder_id = schoolRootId;
  }

  // If user manually deleted/trashed the period folder in Drive, detect & recreate cleanly!
  const periodFolderAlive = await isDriveFolderAlive(token, period.drive_folder_id);
  if (!periodFolderAlive) {
    period.drive_folder_id = "";
    period.drive_pending_folder_id = "";
    period.drive_approved_folder_id = "";
    period.drive_missing_folder_id = "";
    period.drive_rejected_folder_id = "";
    period.drive_sources_folder_id = "";
  }

  const periodFolderId = period.drive_folder_id || (await findOrCreateFolder(token, period.name, schoolRootId));
  const pendingId = (period.drive_pending_folder_id && await isDriveFolderAlive(token, period.drive_pending_folder_id))
    ? period.drive_pending_folder_id
    : (await findOrCreateFolder(token, "1 - Kontrol Edilenler", periodFolderId));
  const approvedId = (period.drive_approved_folder_id && await isDriveFolderAlive(token, period.drive_approved_folder_id))
    ? period.drive_approved_folder_id
    : (await findOrCreateFolder(token, "2 - Onaylananlar", periodFolderId));
  const missingId = (period.drive_missing_folder_id && await isDriveFolderAlive(token, period.drive_missing_folder_id))
    ? period.drive_missing_folder_id
    : (await findOrCreateFolder(token, "3 - Eksikler", periodFolderId));
  const rejectedId = (period.drive_rejected_folder_id && await isDriveFolderAlive(token, period.drive_rejected_folder_id))
    ? period.drive_rejected_folder_id
    : (await findOrCreateFolder(token, "4 - Ret Edilenler", periodFolderId));
  const sourcesId = (period.drive_sources_folder_id && await isDriveFolderAlive(token, period.drive_sources_folder_id))
    ? period.drive_sources_folder_id
    : (await findOrCreateFolder(token, "5 - Yüklenen Veri Kaynakları", periodFolderId));

  await env.DB.prepare(
    `UPDATE periods SET drive_folder_id=?, drive_pending_folder_id=?, drive_approved_folder_id=?, drive_missing_folder_id=?, drive_rejected_folder_id=?, drive_sources_folder_id=? WHERE id=?`
  ).bind(periodFolderId, pendingId, approvedId, missingId, rejectedId, sourcesId, period.id).run();

  period.drive_folder_id = periodFolderId;
  period.drive_pending_folder_id = pendingId;
  period.drive_approved_folder_id = approvedId;
  period.drive_missing_folder_id = missingId;
  period.drive_rejected_folder_id = rejectedId;
  period.drive_sources_folder_id = sourcesId;

  return { schoolRoot: schoolRootId, root: periodFolderId, pending: pendingId, approved: approvedId, missing: missingId, rejected: rejectedId, sources: sourcesId };
}

async function resolveFoldersForRecord(env, school, rec) {
  if (rec?.period_id) {
    const p = await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(rec.period_id, school.id).first();
    if (p) return await ensurePeriodFolders(env, school, p);
  }
  const { activePeriod } = await ensureSchoolPeriods(env, school);
  if (activePeriod) return await ensurePeriodFolders(env, school, activePeriod);
  return await ensureSchoolFolders(env, school);
}

async function carryOverUnpaidFromPreviousPeriod(env, schoolId, targetPeriodId, sourcePeriodId = null) {
  const allPeriods = (await env.DB.prepare("SELECT * FROM periods WHERE school_id=? ORDER BY id DESC").bind(schoolId).all()).results || [];
  const targetPeriod = allPeriods.find((p) => Number(p.id) === Number(targetPeriodId)) || null;

  // Strictly carry over ONLY the immediately preceding 1 month (e.g. Ocak -> only Aralık; Şubat -> only Ocak; 2+ months old are closed/expired!)
  let allowedPrevMonth = "";
  let prevNum = 0;
  let prevYear = 0;
  if (targetPeriod && Number(targetPeriod.month_num) >= 1 && Number(targetPeriod.month_num) <= 12) {
    prevNum = Number(targetPeriod.month_num) === 1 ? 12 : Number(targetPeriod.month_num) - 1;
    prevYear = Number(targetPeriod.month_num) === 1 ? Number(targetPeriod.year) - 1 : Number(targetPeriod.year);
    allowedPrevMonth = TR_MONTHS[prevNum - 1];
  }

  let srcPeriod = null;
  if (sourcePeriodId && /^\d+$/.test(String(sourcePeriodId))) {
    srcPeriod = allPeriods.find((p) => Number(p.id) === Number(sourcePeriodId) && Number(p.id) !== Number(targetPeriodId)) || null;
  } else {
    if (prevNum > 0) {
      srcPeriod = allPeriods.find((p) => Number(p.id) !== Number(targetPeriodId) && Number(p.year) === prevYear && Number(p.month_num) === prevNum) || null;
    }
    if (!srcPeriod) {
      srcPeriod = allPeriods.find((p) => Number(p.id) < Number(targetPeriodId)) || allPeriods.find((p) => Number(p.id) !== Number(targetPeriodId)) || null;
    }
  }
  if (!srcPeriod) {
    return { carried_count: 0, source_period_name: "", skipped_existing: 0, skipped_expired_older: 0, allowed_prev_month: allowedPrevMonth };
  }
  if (!allowedPrevMonth && srcPeriod.month_label) {
    allowedPrevMonth = String(srcPeriod.month_label).trim();
  }
  const allowedPrevKey = trNormKey(allowedPrevMonth);

  // Pull ONLY unpaid/unapproved real payroll records from the immediately preceding 1 month (skip approval-only placeholders & closed 2+ months old records)
  const unpaidAll = (await env.DB.prepare(
    "SELECT * FROM receipt_records WHERE school_id=? AND period_id=? AND status IN ('BEKLIYOR','EKSIK','RET') AND COALESCE(is_approval_only, 0)=0 ORDER BY business_name ASC, student_name ASC"
  ).bind(schoolId, srcPeriod.id).all()).results || [];

  let skippedExpiredOlder = 0;
  const unpaid = unpaidAll.filter((r) => {
    if (!allowedPrevKey) return true;
    if (trNormKey(r.month) === allowedPrevKey) return true;
    skippedExpiredOlder++;
    return false;
  });

  const existingInTarget = (await env.DB.prepare(
    "SELECT business_name, student_name, month FROM receipt_records WHERE school_id=? AND period_id=?"
  ).bind(schoolId, targetPeriodId).all()).results || [];
  const existSet = new Set(existingInTarget.map((r) => `${trNormKey(r.business_name)}|${trNormKey(r.student_name)}|${trNormKey(r.month)}`));

  const stmts = [];
  let skippedExisting = 0;
  for (const r of unpaid) {
    const key = `${trNormKey(r.business_name)}|${trNormKey(r.student_name)}|${trNormKey(r.month)}`;
    if (existSet.has(key)) {
      skippedExisting++;
      continue;
    }
    existSet.add(key);
    const note = "";
    stmts.push(
      env.DB.prepare(
        "INSERT INTO receipt_records (school_id, period_id, business_name, student_name, month, expected_amount, teacher_name, business_phone, teacher_phone, status, admin_note, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BEKLIYOR', ?, ?)"
      ).bind(
        schoolId,
        targetPeriodId,
        r.business_name,
        r.student_name,
        r.month,
        Number(r.expected_amount || 0),
        r.teacher_name || "",
        r.business_phone || "",
        r.teacher_phone || "",
        note,
        r.external_id || `${r.student_name} - ${r.month} - ${Number(r.expected_amount || 0).toFixed(2)} - ${r.business_name}`
      )
    );
  }
  for (let i = 0; i < stmts.length; i += 50) {
    await env.DB.batch(stmts.slice(i, i + 50));
  }
  return {
    carried_count: stmts.length,
    source_period_name: srcPeriod.name,
    source_period_id: srcPeriod.id,
    allowed_prev_month: allowedPrevMonth,
    skipped_existing: skippedExisting,
    skipped_expired_older: skippedExpiredOlder,
  };
}

function resolveEffectivePeriodId(rawParam, user, periods, activePeriod) {
  // Businesses (ISLETME) are STRICTLY restricted to the active period only!
  if (user.role === "ISLETME") {
    return activePeriod ? activePeriod.id : null;
  }
  if (rawParam === "ALL") return "ALL";
  if (rawParam && /^\d+$/.test(String(rawParam))) {
    const num = Number(rawParam);
    if (periods.some((p) => p.id === num)) return num;
  }
  return activePeriod ? activePeriod.id : "ALL";
}

async function uploadToDrive(env, school, folderId, filename, mimeType, arrayBuffer) {
  const token = await getValidDriveToken(env, school);
  const boundary = "===dekont_worker_boundary===";
  const part1 = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: filename, parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
  );
  const part2 = new Uint8Array(arrayBuffer);
  const part3 = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(part1.length + part2.length + part3.length);
  body.set(part1, 0);
  body.set(part2, part1.length);
  body.set(part3, part1.length + part2.length);

  const resp = await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,webViewLink`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!resp.ok) throw new Error(`Google Drive yükleme hatası (${resp.status})`);
  const d = await resp.json();
  return { id: d.id, link: d.webViewLink || `https://drive.google.com/file/d/${d.id}/view` };
}

async function moveDriveFile(env, school, driveFileId, targetFolderId, newName = null) {
  if (!driveFileId || !targetFolderId || !school.drive_connected) return;
  try {
    const token = await getValidDriveToken(env, school);
    const metaR = await fetch(`${DRIVE_API}/files/${driveFileId}?fields=parents`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!metaR.ok) return;
    const parents = (await metaR.json()).parents || [];
    const removeParents = parents.filter((p) => p !== targetFolderId).join(",");
    const params = new URLSearchParams({ fields: "id" });
    if (!parents.includes(targetFolderId)) params.set("addParents", targetFolderId);
    if (removeParents) params.set("removeParents", removeParents);

    await fetch(`${DRIVE_API}/files/${driveFileId}?${params.toString()}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(newName ? { name: newName } : {}),
    });
  } catch {
    // non-fatal
  }
}

// ============ AUTH, AUTO-MIGRATION & SEED ============
let _schemaChecked = false;
async function ensureSchemaUpgrades(env) {
  if (_schemaChecked) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        target_user_id INTEGER,
        target_role TEXT NOT NULL DEFAULT 'ALL',
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'info',
        record_id INTEGER,
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS ix_notif_school_user ON notifications(school_id, target_user_id, created_at)").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE schools ADD COLUMN drive_sheet_file_id TEXT NOT NULL DEFAULT ''").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)").run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS ix_push_sub_school_user ON push_subscriptions(school_id, user_id)").run();
  } catch {}
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS periods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        year INTEGER NOT NULL DEFAULT 2026,
        month_num INTEGER NOT NULL DEFAULT 12,
        month_label TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        drive_folder_id TEXT NOT NULL DEFAULT '',
        drive_pending_folder_id TEXT NOT NULL DEFAULT '',
        drive_approved_folder_id TEXT NOT NULL DEFAULT '',
        drive_missing_folder_id TEXT NOT NULL DEFAULT '',
        drive_rejected_folder_id TEXT NOT NULL DEFAULT '',
        drive_sources_folder_id TEXT NOT NULL DEFAULT '',
        drive_sheet_file_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS ix_periods_school ON periods(school_id, is_active, created_at)").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE receipt_records ADD COLUMN period_id INTEGER").run();
  } catch {}
  try {
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS ix_records_school_period ON receipt_records(school_id, period_id)").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE schools ADD COLUMN min_wage_net REAL NOT NULL DEFAULT 22104.67").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE schools ADD COLUMN parent_approval_url TEXT NOT NULL DEFAULT 'https://meb.ai/UlTnVEY'").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE schools ADD COLUMN business_approval_url TEXT NOT NULL DEFAULT 'https://meb.ai/UlTnVEY'").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE schools ADD COLUMN mgmt_pin TEXT NOT NULL DEFAULT '1907'").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE receipt_records ADD COLUMN parent_approval_missing INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE receipt_records ADD COLUMN business_approval_missing INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE receipt_records ADD COLUMN is_approval_only INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE receipt_records ADD COLUMN is_late_upload INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  try {
    await env.DB.prepare("ALTER TABLE periods ADD COLUMN late_collection_mode INTEGER NOT NULL DEFAULT 0").run();
  } catch {}
  _schemaChecked = true;
}

function trNormKey(s) {
  return String(s || "")
    .trim()
    .replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i")
    .toLowerCase()
    .replace(/\u0307/g, "")
    .replace(/\s+/g, " ");
}

async function createNotificationsForRecord(env, schoolId, rec, title, message, kind = "info") {
  try {
    const users = (await env.DB.prepare(
      "SELECT id, role, related_name, full_name FROM users WHERE school_id=? AND is_active=1 AND role IN ('OGRETMEN','ISLETME')"
    ).bind(schoolId).all()).results || [];
    const stmts = [];
    const targetUserIds = [];
    const tNorm = trNormKey(rec.teacher_name);
    const bNorm = trNormKey(rec.business_name);
    for (const u of users) {
      const rNorm = trNormKey(u.related_name || u.full_name);
      if ((u.role === "OGRETMEN" && tNorm && rNorm === tNorm) || (u.role === "ISLETME" && bNorm && rNorm === bNorm)) {
        targetUserIds.push(u.id);
        stmts.push(
          env.DB.prepare("INSERT INTO notifications (school_id, target_user_id, target_role, title, message, kind, record_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(schoolId, u.id, u.role, title, message, kind, rec.id)
        );
      }
    }
    if (stmts.length) await env.DB.batch(stmts);
    if (targetUserIds.length) {
      return await sendWebPushToUsers(env, schoolId, targetUserIds, {
        title,
        body: message,
        tag: `dekont-rec-${rec.id}-${Date.now()}`,
        url: "/",
      });
    }
  } catch {}
  return { total_devices: 0, delivered: 0, failed: 0 };
}

async function broadcastSchoolNotification(env, schoolId, targetRole, title, message, kind = "info", monthFilter = "ALL", periodId = null) {
  let users = [];
  let unsubmittedRecordsCount = 0;

  if (targetRole === "UNSUBMITTED_ALL" || targetRole === "UNSUBMITTED_ISLETME" || targetRole === "UNSUBMITTED_OGRETMEN") {
    let recSql = "SELECT business_name, teacher_name FROM receipt_records WHERE school_id=? AND status IN ('BEKLIYOR','EKSIK','RET') AND COALESCE(is_approval_only, 0)=0";
    const recBinds = [schoolId];
    if (periodId && periodId !== "ALL") {
      recSql += " AND period_id=?";
      recBinds.push(Number(periodId));
    }
    if (monthFilter && monthFilter !== "ALL") {
      recSql += " AND month=?";
      recBinds.push(monthFilter);
    }
    const pendRecs = (await env.DB.prepare(recSql).bind(...recBinds).all()).results || [];
    unsubmittedRecordsCount = pendRecs.length;

    const bizSet = new Set(pendRecs.map((r) => trNormKey(r.business_name)).filter(Boolean));
    const tchSet = new Set(pendRecs.map((r) => trNormKey(r.teacher_name)).filter(Boolean));

    const allUsers = (await env.DB.prepare(
      "SELECT id, role, related_name, full_name FROM users WHERE school_id=? AND is_active=1 AND role IN ('OGRETMEN','ISLETME')"
    ).bind(schoolId).all()).results || [];

    users = allUsers.filter((u) => {
      const k = trNormKey(u.related_name || u.full_name);
      if (u.role === "ISLETME" && (targetRole === "UNSUBMITTED_ALL" || targetRole === "UNSUBMITTED_ISLETME")) {
        return bizSet.has(k);
      }
      if (u.role === "OGRETMEN" && (targetRole === "UNSUBMITTED_ALL" || targetRole === "UNSUBMITTED_OGRETMEN")) {
        return tchSet.has(k);
      }
      return false;
    });
  } else {
    const roleFilter =
      targetRole === "ALL_INC_ADMIN"
        ? ""
        : targetRole && targetRole !== "ALL"
        ? "AND role=?"
        : "AND role IN ('OGRETMEN','ISLETME')";
    const binds = targetRole && targetRole !== "ALL" && targetRole !== "ALL_INC_ADMIN" ? [schoolId, targetRole] : [schoolId];
    users = (await env.DB.prepare(`SELECT id, role FROM users WHERE school_id=? AND is_active=1 ${roleFilter}`).bind(...binds).all()).results || [];
  }

  const stmts = users.map((u) =>
    env.DB.prepare("INSERT INTO notifications (school_id, target_user_id, target_role, title, message, kind) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(schoolId, u.id, u.role, title, message, kind)
  );
  for (let i = 0; i < stmts.length; i += 40) {
    await env.DB.batch(stmts.slice(i, i + 40));
  }
  const pushRes = await sendWebPushToUsers(env, schoolId, users.map((u) => u.id), {
    title,
    body: message,
    tag: `dekont-broadcast-${Date.now()}`,
    url: "/",
  });
  return { count: users.length, unsubmitted_records_count: unsubmittedRecordsCount, push: pushRes };
}

async function deleteDriveFile(env, school, driveFileId) {
  if (!driveFileId || !school.drive_connected) return;
  try {
    const token = await getValidDriveToken(env, school);
    await fetch(`${DRIVE_API}/files/${driveFileId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {}
}

async function syncSummarySheetToDrive(env, school, monthFilter = "ALL", periodId = null) {
  if (!school.drive_connected) {
    throw new Error("Google Drive bağlı değil. Önce Yönetim → Google Drive sekmesinden bağlayın.");
  }
  const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
  const targetPeriod = (periodId && periodId !== "ALL")
    ? (periods.find((p) => p.id === Number(periodId)) || activePeriod)
    : activePeriod;

  const folders = targetPeriod
    ? await ensurePeriodFolders(env, school, targetPeriod)
    : await ensureSchoolFolders(env, school);
  const token = await getValidDriveToken(env, school);

  let sql = "SELECT * FROM receipt_records WHERE school_id=?";
  const binds = [school.id];
  if (targetPeriod) {
    sql += " AND period_id=?";
    binds.push(targetPeriod.id);
  }
  if (monthFilter && monthFilter !== "ALL") {
    sql += " AND month=?";
    binds.push(monthFilter);
  }
  sql += " ORDER BY business_name ASC, student_name ASC";
  const recs = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  const filesRes = (await env.DB.prepare("SELECT record_id, file_status FROM receipt_files WHERE school_id=?").bind(school.id).all()).results || [];
  const cntMap = new Map();
  for (const f of filesRes) {
    if (f.file_status !== "REJECTED") cntMap.set(f.record_id, (cntMap.get(f.record_id) || 0) + 1);
  }

  const stLabels = { BEKLIYOR: "Bekliyor", KONTROL: "Kontrol Ediliyor", EKSIK: "Eksik", ONAYLANDI: "Onaylandı", RET: "Ret Edildi" };
  const csvRows = [["İŞLETME ADI", "Öğrenci ADI", "MAAŞ AYI", "ÜCRET", "Koor.Öğretmen", "Durum", "Açıklama", "Belge Sayısı", "Son İşlem Yapan", "Dönem", "İD"]];
  for (const r of recs) {
    const isApprOnly = Boolean(r.is_approval_only) || (Boolean(r.parent_approval_missing) && Number(r.expected_amount || 0) <= 0);
    const amountCell = isApprOnly
      ? (r.parent_approval_missing ? "Veli Onayı Eksik" : "Usta Öğr. Onayı Eksik")
      : Number(r.expected_amount || 0).toFixed(2).replace(".", ",");
    csvRows.push([
      r.business_name,
      r.student_name,
      r.month,
      amountCell,
      r.teacher_name,
      stLabels[r.status] || r.status,
      r.admin_note || "",
      String(cntMap.get(r.id) || 0),
      r.reviewed_by || "",
      targetPeriod ? targetPeriod.name : "",
      r.external_id || "",
    ]);
  }
  const csvContent = "\uFEFF" + csvRows.map((row) => row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const csvBytes = enc.encode(csvContent);

  const sheetTitle = targetPeriod
    ? `Dekont Sonuç Tablosu - ${shortPeriodLabel(targetPeriod.name)} - ${school.code}`
    : `Dekont Sonuç Tablosu - ${school.code}`;
  let sheetId = (targetPeriod ? targetPeriod.drive_sheet_file_id : school.drive_sheet_file_id) || "";

  // Try updating existing Google Sheet in-place so link never changes
  if (sheetId) {
    const updR = await fetch(`${DRIVE_UPLOAD}/files/${sheetId}?uploadType=media&fields=id,webViewLink`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/csv; charset=UTF-8",
      },
      body: csvBytes,
    });
    if (updR.ok) {
      const d = await updR.json();
      return {
        file_id: d.id,
        url: d.webViewLink || `https://docs.google.com/spreadsheets/d/${d.id}/edit`,
        row_count: recs.length,
        period_name: targetPeriod?.name || "",
        sheet_title: sheetTitle,
      };
    }
    sheetId = "";
  }

  // Create new Google Sheet directly inside the Period folder (right next to the 5 folders!)
  const boundary = "===dekont_sheet_boundary===";
  const meta = JSON.stringify({
    name: sheetTitle,
    mimeType: "application/vnd.google-apps.spreadsheet",
    parents: [folders.root],
  });
  const part1 = enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n`);
  const part3 = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(part1.length + csvBytes.length + part3.length);
  body.set(part1, 0);
  body.set(csvBytes, part1.length);
  body.set(part3, part1.length + csvBytes.length);

  const createR = await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,webViewLink`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!createR.ok) throw new Error(`Drive sonuç tablosu oluşturulamadı (${createR.status}): ${await createR.text()}`);
  const created = await createR.json();
  if (targetPeriod) {
    await env.DB.prepare("UPDATE periods SET drive_sheet_file_id=? WHERE id=?").bind(created.id, targetPeriod.id).run();
  }
  await env.DB.prepare("UPDATE schools SET drive_sheet_file_id=? WHERE id=?").bind(created.id, school.id).run();
  return {
    file_id: created.id,
    url: created.webViewLink || `https://docs.google.com/spreadsheets/d/${created.id}/edit`,
    row_count: recs.length,
    period_name: targetPeriod?.name || "",
    sheet_title: sheetTitle,
  };
}

async function ensureDemoSeed(env) {
  const existing = await env.DB.prepare("SELECT COUNT(*) as c FROM schools").first();
  if (existing && existing.c > 0) return;

  const sRes = await env.DB.prepare(
    "INSERT INTO schools (code, name, city, submission_open, active_month) VALUES ('ORNEK-MESEM', 'Örnek Mesleki Eğitim Merkezi', 'Aydın', 1, 'Kasım')"
  ).run();
  const schoolId = sRes.meta.last_row_id;

  const p1234 = await hashPassword("1234");
  const pSuper = await hashPassword("super123");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role) VALUES (?, 'superadmin', ?, 'Sistem Yöneticisi', 'Sistem Yöneticisi', 'SUPER_ADMIN')").bind(schoolId, pSuper),
    env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role) VALUES (?, 'idare', ?, 'Okul İdaresi', 'İdare', 'IDARE')").bind(schoolId, p1234),
    env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role) VALUES (?, 'ahmet.hoca', ?, 'Ahmet YILMAZ', 'Ahmet YILMAZ', 'OGRETMEN')").bind(schoolId, p1234),
    env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role) VALUES (?, 'egeteknik', ?, 'EGE TEKNİK MAKİNA LTD. ŞTİ.', 'EGE TEKNİK MAKİNA LTD. ŞTİ.', 'ISLETME')").bind(schoolId, p1234),
    env.DB.prepare("INSERT INTO receipt_records (school_id, business_name, student_name, month, expected_amount, teacher_name, status) VALUES (?, 'EGE TEKNİK MAKİNA LTD. ŞTİ.', 'Mehmet DEMİR', 'Kasım', 14037.75, 'Ahmet YILMAZ', 'BEKLIYOR')").bind(schoolId),
    env.DB.prepare("INSERT INTO receipt_records (school_id, business_name, student_name, month, expected_amount, teacher_name, status) VALUES (?, 'EGE TEKNİK MAKİNA LTD. ŞTİ.', 'Burak ŞAHİN', 'Kasım', 9358.50, 'Ahmet YILMAZ', 'BEKLIYOR')").bind(schoolId),
  ]);
}

async function authenticate(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const url = new URL(request.url);
  const rawToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : (url.searchParams.get("token") || "");
  if (!rawToken) return null;
  try {
    const payload = await verifyJwt(rawToken, getSecret(env));
    const user = await env.DB.prepare("SELECT * FROM users WHERE id=? AND is_active=1").bind(Number(payload.sub)).first();
    if (!user) return null;
    const school = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(user.school_id).first();
    if (!school) return null;
    return { user, school };
  } catch {
    return null;
  }
}

function recordMatchesUser(rec, user) {
  if (user.role === "OGRETMEN") {
    return trNormKey(rec.teacher_name) === trNormKey(user.related_name || user.full_name);
  }
  if (user.role === "ISLETME") {
    return trNormKey(rec.business_name) === trNormKey(user.related_name || user.full_name);
  }
  return true;
}

async function computeCounts(env, user, month = null, periodId = null) {
  let sql = "SELECT status, teacher_name, business_name FROM receipt_records WHERE school_id=?";
  const binds = [user.school_id];
  if (periodId && periodId !== "ALL") { sql += " AND period_id=?"; binds.push(Number(periodId)); }
  if (month && month !== "ALL") { sql += " AND month=?"; binds.push(month); }
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  const counts = { BEKLIYOR: 0, KONTROL: 0, EKSIK: 0, ONAYLANDI: 0, RET: 0, ALL: 0 };
  for (const r of rows) {
    if (!recordMatchesUser(r, user)) continue;
    counts[r.status] = (counts[r.status] || 0) + 1;
    counts.ALL += 1;
  }
  return counts;
}

async function attachSummaries(env, records) {
  if (!records.length) return [];
  const filesRes = await env.DB.prepare(
    "SELECT record_id, file_status, amount_match, verification_json FROM receipt_files WHERE school_id=?"
  ).bind(records[0].school_id).all();

  const byRec = new Map();
  for (const f of filesRes.results || []) {
    if (!byRec.has(f.record_id)) byRec.set(f.record_id, []);
    byRec.get(f.record_id).push(f);
  }

  return records.map((rec) => {
    const files = byRec.get(rec.id) || [];
    const active = files.filter((f) => f.file_status !== "REJECTED");
    const rejected = files.filter((f) => f.file_status === "REJECTED");
    const hasMatch = active.some((f) => f.amount_match === "MATCH");
    const hasMismatch = active.some((f) => f.amount_match === "MISMATCH") && !hasMatch;
    const autoReady = active.some((f) => parseJsonSafe(f.verification_json)?.all_passed === true);
    return {
      ...rec,
      parent_approval_missing: Boolean(rec.parent_approval_missing),
      business_approval_missing: Boolean(rec.business_approval_missing),
      is_approval_only: Boolean(rec.is_approval_only),
      is_late_upload: Boolean(rec.is_late_upload),
      active_file_count: active.length,
      rejected_file_count: rejected.length,
      amount_signal: hasMatch ? "MATCH" : hasMismatch ? "MISMATCH" : "UNKNOWN",
      auto_ready: autoReady,
    };
  });
}

// ============ MAIN ROUTER ============
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === "/api/health") {
        return jsonResp({ status: "ok", version: "2.1.0-cloud" }, 200, request, env);
      }

      if (path.endsWith("/share-target") && method === "POST") {
        return Response.redirect(`${url.origin}/index.html?shared=err`, 303);
      }

      if (!path.startsWith("/api/") && env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      await ensureSchemaUpgrades(env);
      await ensureDemoSeed(env);

      // ----- PUBLIC AUTH -----
      if (path === "/api/v1/auth/schools/public" && method === "GET") {
        const rows = (await env.DB.prepare("SELECT code, name, city, submission_open FROM schools ORDER BY name ASC").all()).results || [];
        return jsonResp({ schools: rows.map((s) => ({ ...s, submission_open: Boolean(s.submission_open) })) }, 200, request, env);
      }

      if (path === "/api/v1/auth/login" && method === "POST") {
        const body = await request.json();
        const code = String(body.school_code || "").trim().toUpperCase();
        const school = await env.DB.prepare("SELECT * FROM schools WHERE code=?").bind(code).first();
        if (!school) return jsonResp({ detail: `'${code}' kodlu okul bulunamadı.` }, 404, request, env);

        const uname = String(body.username || "").trim();
        const user = await env.DB.prepare("SELECT * FROM users WHERE school_id=? AND LOWER(username)=LOWER(?) AND is_active=1")
          .bind(school.id, uname).first();
        if (!user || !(await verifyPassword(String(body.password || ""), user.password_hash))) {
          return jsonResp({ detail: "Kullanıcı adı veya şifre hatalı!" }, 401, request, env);
        }
        await env.DB.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?").bind(user.id).run();
        const token = await signJwt({ sub: String(user.id), school_id: school.id, role: user.role }, getSecret(env));
        return jsonResp({ access_token: token, token_type: "bearer", user: serializeUser(user, school) }, 200, request, env);
      }

      if (path === "/api/v1/auth/register-school" && method === "POST") {
        const b = await request.json();
        const code = String(b.school_code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
        if (code.length < 3) return jsonResp({ detail: "Okul kodu en az 3 karakter olmalıdır." }, 400, request, env);
        const dup = await env.DB.prepare("SELECT id FROM schools WHERE code=?").bind(code).first();
        if (dup) return jsonResp({ detail: "Bu okul kodu zaten kayıtlı." }, 409, request, env);

        const sRes = await env.DB.prepare(
          "INSERT INTO schools (code, name, city, submission_open) VALUES (?, ?, ?, 1)"
        ).bind(code, String(b.school_name || "").trim(), String(b.city || "").trim()).run();
        const schoolId = sRes.meta.last_row_id;

        const pwdHash = await hashPassword(String(b.admin_password || ""));
        const uRes = await env.DB.prepare(
          "INSERT INTO users (school_id, username, password_hash, full_name, related_name, role) VALUES (?, ?, ?, ?, 'İdare', 'IDARE')"
        ).bind(schoolId, String(b.admin_username || "").trim(), pwdHash, String(b.admin_full_name || "Okul İdaresi").trim()).run();

        const school = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(schoolId).first();
        const user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(uRes.meta.last_row_id).first();
        const token = await signJwt({ sub: String(user.id), school_id: school.id, role: user.role }, getSecret(env));
        return jsonResp({ access_token: token, token_type: "bearer", user: serializeUser(user, school) }, 200, request, env);
      }

      // ----- GOOGLE DRIVE OAUTH CALLBACK (Public GET redirect from Google) -----
      if (path === "/api/v1/drive/callback" && method === "GET") {
        const err = url.searchParams.get("error");
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const defaultFront = env.FRONTEND_URL || "https://mkarademir09.github.io/dekont-takip/";
        if (err) return Response.redirect(`${defaultFront}?drive_error=${encodeURIComponent(err)}`, 302);
        if (!code || !state) return new Response("Eksik parametre", { status: 400 });

        let payload;
        try {
          payload = await verifyJwt(state, getSecret(env));
        } catch {
          return new Response("Bağlantı süresi doldu, lütfen uygulamadan tekrar deneyin.", { status: 400 });
        }
        const frontReturn = payload.frontend_url || defaultFront;
        const school = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(Number(payload.school_id)).first();
        if (!school) return new Response("Okul bulunamadı", { status: 404 });

        const tokR = await fetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: env.GOOGLE_CLIENT_ID || "",
            client_secret: env.GOOGLE_CLIENT_SECRET || "",
            redirect_uri: payload.redirect_uri,
            grant_type: "authorization_code",
          }),
        });
        if (!tokR.ok) return new Response(`Token hatası: ${await tokR.text()}`, { status: 500 });
        const tokens = await tokR.json();

        let email = school.drive_email || "";
        if (tokens.access_token) {
          const uiR = await fetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
          if (uiR.ok) email = (await uiR.json()).email || email;
        }
        const secret = getSecret(env);
        const encRefresh = tokens.refresh_token ? await encryptToken(tokens.refresh_token, secret) : school.drive_refresh_token;
        const encAccess = await encryptToken(tokens.access_token, secret);
        const expIso = new Date(Date.now() + Number(tokens.expires_in || 3500) * 1000).toISOString();

        await env.DB.prepare(
          "UPDATE schools SET drive_connected=1, drive_email=?, drive_refresh_token=?, drive_access_token=?, drive_token_expiry=? WHERE id=?"
        ).bind(email, encRefresh, encAccess, expIso, school.id).run();

        const updatedSchool = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(school.id).first();
        await ensureSchoolFolders(env, updatedSchool);
        await env.DB.prepare(
          "INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, 'IDARE', 'DRIVE_CONNECT', ?)"
        ).bind(school.id, payload.actor_name || "İdare", `Google Drive bağlandı (${email}) ve 4 klasör oluşturuldu.`).run();

        return Response.redirect(`${frontReturn}${frontReturn.includes("?") ? "&" : "?"}drive_connected=1`, 302);
      }

      // ----- AUTHENTICATED ROUTES -----
      const ctx = await authenticate(request, env);
      if (!ctx) return jsonResp({ detail: "Giriş yapmanız gerekiyor." }, 401, request, env);
      const { user, school } = ctx;
      const isAdmin = user.role === "IDARE" || user.role === "SUPER_ADMIN";

      if (path === "/api/v1/auth/me" && method === "GET") {
        return jsonResp(serializeUser(user, school), 200, request, env);
      }

      if (path === "/api/v1/auth/change-password" && method === "POST") {
        const b = await request.json();
        const newPass = String(b.new_password || "").trim();
        if (newPass.length < 4) {
          return jsonResp({ detail: "Yeni şifre en az 4 karakter olmalıdır." }, 400, request, env);
        }
        if (user.must_change_password) {
          if (newPass === "123456") {
            return jsonResp({ detail: "Lütfen başlangıç şifresi (123456) dışında yeni bir şifre belirleyin." }, 400, request, env);
          }
        } else {
          const curPass = String(b.current_password || "");
          if (!(await verifyPassword(curPass, user.password_hash))) {
            return jsonResp({ detail: "Mevcut şifreniz hatalı." }, 400, request, env);
          }
        }
        const ph = await hashPassword(newPass);
        await env.DB.prepare("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?").bind(ph, user.id).run();
        const updatedUser = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first();
        return jsonResp({ status: "ok", message: "Şifreniz başarıyla güncellendi.", user: serializeUser(updatedUser, school) }, 200, request, env);
      }

      // ----- PERIODS ROUTES -----
      if ((path === "/api/v1/periods" || path === "/api/v1/periods/") && method === "GET") {
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const cntRows = (await env.DB.prepare("SELECT period_id, COUNT(*) as c FROM receipt_records WHERE school_id=? GROUP BY period_id").bind(school.id).all()).results || [];
        const cntMap = new Map(cntRows.map((r) => [Number(r.period_id), Number(r.c)]));
        // Businesses ONLY see the active period
        const visible = user.role === "ISLETME" ? (activePeriod ? [activePeriod] : []) : periods;
        return jsonResp({
          active_period_id: activePeriod?.id || null,
          periods: visible.map((p) => serializePeriod(p, cntMap)),
        }, 200, request, env);
      }

      if ((path === "/api/v1/periods" || path === "/api/v1/periods/") && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const expectedPin = String(school.mgmt_pin || "1907").trim();
        if (String(b.mgmt_pin || "").trim() !== expectedPin) {
          return jsonResp({ detail: "Yeni dönem başlatmak için geçerli yönetim şifresi gereklidir." }, 403, request, env);
        }
        const year = Number(b.year) || new Date().getFullYear();
        const monthNum = Math.max(1, Math.min(12, Number(b.month_num) || (new Date().getMonth() + 1)));
        const monthLabel = String(b.month_label || TR_MONTHS[monthNum - 1]).trim();
        const name = String(b.name || buildDefaultPeriodName(year, monthNum)).trim();
        if (!name) return jsonResp({ detail: "Dönem adı zorunludur." }, 400, request, env);

        await ensureSchoolPeriods(env, school);
        const setActive = b.set_active !== false;
        if (setActive) {
          await env.DB.prepare("UPDATE periods SET is_active=0, is_archived=1 WHERE school_id=?").bind(school.id).run();
        }
        const ins = await env.DB.prepare(
          `INSERT INTO periods (school_id, name, year, month_num, month_label, is_active, is_archived)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(school.id, name, year, monthNum, monthLabel, setActive ? 1 : 0, setActive ? 0 : 1).run();
        const newPeriodId = ins.meta.last_row_id;
        let newPeriod = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(newPeriodId).first();

        if (setActive) {
          await env.DB.prepare("UPDATE schools SET active_month=?, submission_open=1 WHERE id=?").bind(monthLabel, school.id).run();
          school.active_month = monthLabel;
          school.submission_open = 1;
        }

        let driveError = "";
        if (school.drive_connected) {
          try {
            await ensurePeriodFolders(env, school, newPeriod);
            newPeriod = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(newPeriodId).first();
          } catch (de) {
            driveError = de?.message || "Drive klasörleri oluşturulamadı";
          }
        }

        // Optional: copy students from a previous period into this new period
        let copiedCount = 0;
        if (b.copy_from_period_id) {
          const srcPid = Number(b.copy_from_period_id);
          const srcRecs = (await env.DB.prepare(
            "SELECT business_name, student_name, expected_amount, teacher_name, business_phone, teacher_phone FROM receipt_records WHERE school_id=? AND period_id=? AND COALESCE(is_approval_only, 0)=0 ORDER BY id DESC"
          ).bind(school.id, srcPid).all()).results || [];
          const seen = new Set();
          const stmts = [];
          const overrideAmt = b.new_amount_override !== undefined && b.new_amount_override !== null && String(b.new_amount_override).trim() !== ""
            ? Number(b.new_amount_override)
            : null;
          for (const r of srcRecs) {
            const k = `${trNormKey(r.business_name)}|${trNormKey(r.student_name)}`;
            if (seen.has(k)) continue;
            seen.add(k);
            const amt = overrideAmt !== null && !isNaN(overrideAmt) && overrideAmt > 0 ? overrideAmt : Number(r.expected_amount || 0);
            const extId = `${r.student_name} - ${monthLabel} - ₺${amt.toFixed(2)} - ${r.business_name}`;
            stmts.push(
              env.DB.prepare(
                "INSERT INTO receipt_records (school_id, period_id, business_name, student_name, month, expected_amount, teacher_name, business_phone, teacher_phone, status, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BEKLIYOR', ?)"
              ).bind(school.id, newPeriodId, r.business_name, r.student_name, monthLabel, amt, r.teacher_name || "", r.business_phone || "", r.teacher_phone || "", extId)
            );
            copiedCount++;
          }
          for (let i = 0; i < stmts.length; i += 50) {
            await env.DB.batch(stmts.slice(i, i + 50));
          }
        }

        if (b.notify_all) {
          try {
            await broadcastSchoolNotification(
              env, school.id, "ALL",
              `📅 Yeni Dönem Başladı: ${name}`,
              `${school.name} için ${name} dönemi açıldı. Lütfen dekontlarınızı yükleyin.`,
              "info", "ALL", newPeriodId
            );
          } catch {}
        }

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'NEW_PERIOD', ?)")
          .bind(school.id, user.full_name, user.role, `Yeni dönem açıldı: ${name}${copiedCount ? ` (${copiedCount} öğrenci kopyalandı)` : ""}`).run();

        return jsonResp({
          status: "ok",
          period: serializePeriod(newPeriod),
          copied_count: copiedCount,
          drive_error: driveError,
          school: serializeSchool(school),
        }, 200, request, env);
      }

      const activatePeriodMatch = path.match(/^\/api\/v1\/periods\/(\d+)\/activate$/);
      if (activatePeriodMatch && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const pid = Number(activatePeriodMatch[1]);
        const target = await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(pid, school.id).first();
        if (!target) return jsonResp({ detail: "Dönem bulunamadı." }, 404, request, env);
        await env.DB.prepare("UPDATE periods SET is_active=0, is_archived=1 WHERE school_id=?").bind(school.id).run();
        await env.DB.prepare("UPDATE periods SET is_active=1, is_archived=0 WHERE id=?").bind(pid).run();
        if (target.month_label) {
          await env.DB.prepare("UPDATE schools SET active_month=? WHERE id=?").bind(target.month_label, school.id).run();
          school.active_month = target.month_label;
        }
        const updated = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(pid).first();
        return jsonResp({ status: "ok", period: serializePeriod(updated), school: serializeSchool(school) }, 200, request, env);
      }

      const carryOverMatch = path.match(/^\/api\/v1\/periods\/(\d+)\/carry-over$/);
      if (carryOverMatch && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const targetPid = Number(carryOverMatch[1]);
        const targetP = await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(targetPid, school.id).first();
        if (!targetP) return jsonResp({ detail: "Dönem bulunamadı." }, 404, request, env);
        const b = await request.json().catch(() => ({}));
        const res = await carryOverUnpaidFromPreviousPeriod(env, school.id, targetPid, b?.source_period_id || null);
        if (res.carried_count > 0) {
          await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'CARRY_OVER', ?)")
            .bind(school.id, user.full_name, user.role, `${res.source_period_name} döneminden ${res.carried_count} ödenmeyen geriye dönük maaş ${targetP.name} dönemine aktarıldı.`).run();
        }
        return jsonResp({ status: "ok", ...res }, 200, request, env);
      }

      if (path === "/api/v1/periods/close-and-open-late" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json().catch(() => ({}));
        const expectedPin = String(school.mgmt_pin || "1907").trim();
        if (String(b.mgmt_pin || "").trim() !== expectedPin) {
          return jsonResp({ detail: "Dönemi kapatıp geç ödeme modunu açmak için geçerli yönetim şifresi gereklidir." }, 403, request, env);
        }
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const srcPeriod = (b.source_period_id && /^\d+$/.test(String(b.source_period_id)))
          ? (periods.find((p) => p.id === Number(b.source_period_id)) || activePeriod)
          : activePeriod;
        if (!srcPeriod) return jsonResp({ detail: "Kapatılacak aktif dönem bulunamadı." }, 404, request, env);

        const curNum = Math.max(1, Math.min(12, Number(srcPeriod.month_num) || 12));
        const nextMonthNum = curNum === 12 ? 1 : curNum + 1;
        const nextYear = curNum === 12 ? Number(srcPeriod.year || new Date().getFullYear()) + 1 : Number(srcPeriod.year || new Date().getFullYear());
        const nextMonthLabel = TR_MONTHS[nextMonthNum - 1];
        const nextName = String(b.next_name || buildDefaultPeriodName(nextYear, nextMonthNum)).trim();

        // Archive all existing periods & clear their late mode
        await env.DB.prepare("UPDATE periods SET is_active=0, is_archived=1, late_collection_mode=0 WHERE school_id=?").bind(school.id).run();

        // Reuse existing period for (nextYear, nextMonthNum) if it already exists, otherwise create it
        let nextPeriod = await env.DB.prepare("SELECT * FROM periods WHERE school_id=? AND year=? AND month_num=? ORDER BY id DESC LIMIT 1")
          .bind(school.id, nextYear, nextMonthNum).first();
        if (nextPeriod) {
          await env.DB.prepare("UPDATE periods SET is_active=1, is_archived=0, late_collection_mode=1 WHERE id=?").bind(nextPeriod.id).run();
          nextPeriod = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(nextPeriod.id).first();
        } else {
          const ins = await env.DB.prepare(
            "INSERT INTO periods (school_id, name, year, month_num, month_label, is_active, is_archived, late_collection_mode) VALUES (?, ?, ?, ?, ?, 1, 0, 1)"
          ).bind(school.id, nextName, nextYear, nextMonthNum, nextMonthLabel).run();
          nextPeriod = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(ins.meta.last_row_id).first();
        }

        // Open submissions for late payments & update school active_month
        await env.DB.prepare("UPDATE schools SET active_month=?, submission_open=1 WHERE id=?").bind(nextMonthLabel, school.id).run();
        school.active_month = nextMonthLabel;
        school.submission_open = 1;

        let driveError = "";
        if (school.drive_connected) {
          try {
            await ensurePeriodFolders(env, school, nextPeriod);
            nextPeriod = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(nextPeriod.id).first();
          } catch (de) {
            driveError = de?.message || "Drive klasörleri oluşturulamadı";
          }
        }

        // Carry over STRICTLY ONLY the immediately preceding 1 month's unpaid records (e.g. Aralık only, dropping Kasım!)
        const carryRes = await carryOverUnpaidFromPreviousPeriod(env, school.id, nextPeriod.id, srcPeriod.id);

        if (b.notify_all) {
          try {
            const lateWin = formatLateMonthWithWindow(nextMonthLabel, school);
            await broadcastSchoolNotification(
              env, school.id, "UNSUBMITTED_ALL",
              `🕒 ${srcPeriod.month_label || srcPeriod.name} Dönemi Kapandı (Geç Ödeme Açık)`,
              `Normal dönem kapanmıştır. Eksik ${srcPeriod.month_label || ""} dekontlarınızı yüklemeye devam edebilirsiniz; geç ödeme olarak ${lateWin} ile işleme alınacaktır.`,
              "warning", "ALL", nextPeriod.id
            );
          } catch {}
        }

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'CLOSE_OPEN_LATE', ?)")
          .bind(school.id, user.full_name, user.role, `${srcPeriod.name} kapatıldı → ${nextPeriod.name} (Geç Ödeme Modu) açıldı. ${carryRes.carried_count} ödenmeyen kayıt aktarıldı${carryRes.skipped_expired_older ? `, ${carryRes.skipped_expired_older} eski ay kapatıldı` : ""}.`).run();

        return jsonResp({
          status: "ok",
          closed_period_name: srcPeriod.name,
          period: serializePeriod(nextPeriod),
          carried_count: carryRes.carried_count,
          skipped_expired_older: carryRes.skipped_expired_older || 0,
          drive_error: driveError,
          school: serializeSchool(school),
        }, 200, request, env);
      }

      const periodIdMatch = path.match(/^\/api\/v1\/periods\/(\d+)$/);
      if (periodIdMatch && method === "PUT") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const pid = Number(periodIdMatch[1]);
        const target = await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(pid, school.id).first();
        if (!target) return jsonResp({ detail: "Dönem bulunamadı." }, 404, request, env);
        const b = await request.json();
        const newName = String(b.name || target.name).trim();
        if (!newName) return jsonResp({ detail: "Dönem adı boş olamaz." }, 400, request, env);
        const newYear = b.year !== undefined ? Number(b.year) : Number(target.year);
        const newMonthNum = b.month_num !== undefined ? Number(b.month_num) : Number(target.month_num);
        const newMonthLabel = b.month_label !== undefined ? String(b.month_label).trim() : target.month_label;
        const newLateMode = typeof b.late_collection_mode === "boolean" ? (b.late_collection_mode ? 1 : 0) : Number(target.late_collection_mode || 0);

        await env.DB.prepare("UPDATE periods SET name=?, year=?, month_num=?, month_label=?, late_collection_mode=? WHERE id=?")
          .bind(newName, newYear, newMonthNum, newMonthLabel, newLateMode, pid).run();

        // Also rename Drive folder if it's a dedicated period folder (never rename school root folder!)
        if (school.drive_connected && target.drive_folder_id && target.drive_folder_id !== school.drive_root_folder_id && newName !== target.name) {
          try {
            const token = await getValidDriveToken(env, school);
            await fetch(`${DRIVE_API}/files/${target.drive_folder_id}`, {
              method: "PATCH",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ name: newName }),
            });
          } catch {}
        }

        const updated = await env.DB.prepare("SELECT * FROM periods WHERE id=?").bind(pid).first();
        return jsonResp({ status: "ok", period: serializePeriod(updated) }, 200, request, env);
      }

      if (periodIdMatch && method === "DELETE") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const pid = Number(periodIdMatch[1]);
        const target = await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(pid, school.id).first();
        if (!target) return jsonResp({ detail: "Dönem bulunamadı." }, 404, request, env);

        const totalPeriods = Number((await env.DB.prepare("SELECT COUNT(*) as c FROM periods WHERE school_id=?").bind(school.id).first())?.c || 0);
        if (totalPeriods <= 1) {
          return jsonResp({ detail: "Okuldaki son kalan dönem silinemez. Önce yeni bir dönem açın veya bu dönemin adını düzenleyin." }, 400, request, env);
        }

        let deleteDrive = false;
        try {
          const b = await request.json();
          deleteDrive = Boolean(b?.delete_drive_folder);
        } catch {}

        // Delete receipt_files and receipt_records of this period
        const recs = (await env.DB.prepare("SELECT id FROM receipt_records WHERE school_id=? AND period_id=?").bind(school.id, pid).all()).results || [];
        if (recs.length) {
          const fStmts = recs.map((r) => env.DB.prepare("DELETE FROM receipt_files WHERE record_id=?").bind(r.id));
          for (let i = 0; i < fStmts.length; i += 50) await env.DB.batch(fStmts.slice(i, i + 50));
          await env.DB.prepare("DELETE FROM receipt_records WHERE school_id=? AND period_id=?").bind(school.id, pid).run();
        }

        // Trash Drive period folder ONLY if requested and NOT the school root folder
        if (deleteDrive && school.drive_connected && target.drive_folder_id && target.drive_folder_id !== school.drive_root_folder_id) {
          try {
            const token = await getValidDriveToken(env, school);
            await fetch(`${DRIVE_API}/files/${target.drive_folder_id}`, {
              method: "PATCH",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ trashed: true }),
            });
          } catch {}
        }

        await env.DB.prepare("DELETE FROM periods WHERE id=? AND school_id=?").bind(pid, school.id).run();

        // If deleted period was active, activate the latest remaining period
        let nextActiveId = null;
        if (target.is_active) {
          const nextP = await env.DB.prepare("SELECT * FROM periods WHERE school_id=? ORDER BY id DESC LIMIT 1").bind(school.id).first();
          if (nextP) {
            await env.DB.prepare("UPDATE periods SET is_active=1, is_archived=0 WHERE id=?").bind(nextP.id).run();
            if (nextP.month_label) {
              await env.DB.prepare("UPDATE schools SET active_month=? WHERE id=?").bind(nextP.month_label, school.id).run();
            }
            nextActiveId = nextP.id;
          }
        } else {
          const curAct = await env.DB.prepare("SELECT id FROM periods WHERE school_id=? AND is_active=1 LIMIT 1").bind(school.id).first();
          nextActiveId = curAct?.id || null;
        }

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'DELETE_PERIOD', ?)")
          .bind(school.id, user.full_name, user.role, `Dönem silindi: ${target.name} (${recs.length} kayıt)`).run();

        return jsonResp({ status: "ok", deleted_records: recs.length, active_period_id: nextActiveId }, 200, request, env);
      }

      // ----- DRIVE ROUTES -----
      if (path === "/api/v1/drive/status" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const fUrl = (id) => (id ? `https://drive.google.com/drive/folders/${id}` : "");
        const cnt = await env.DB.prepare("SELECT COUNT(*) as c FROM receipt_files WHERE school_id=? AND storage_backend='gdrive'").bind(school.id).first();
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const reqPid = url.searchParams.get("period_id");
        const viewPeriod = (reqPid && /^\d+$/.test(reqPid))
          ? (periods.find((p) => p.id === Number(reqPid)) || activePeriod)
          : activePeriod;
        const pFolders = viewPeriod ? serializePeriod(viewPeriod).folders : null;
        return jsonResp({
          oauth_configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
          connected: Boolean(school.drive_connected),
          email: school.drive_email || "",
          local_files_count: 0,
          drive_files_count: Number(cnt?.c || 0),
          school_root_url: fUrl(school.drive_root_folder_id),
          active_period: viewPeriod ? serializePeriod(viewPeriod) : null,
          periods: periods.map((p) => serializePeriod(p)),
          sheet_url: viewPeriod?.drive_sheet_file_id
            ? `https://docs.google.com/spreadsheets/d/${viewPeriod.drive_sheet_file_id}/edit`
            : (school.drive_sheet_file_id ? `https://docs.google.com/spreadsheets/d/${school.drive_sheet_file_id}/edit` : ""),
          folders: {
            root: { id: pFolders?.root?.id || school.drive_root_folder_id, url: pFolders?.root?.url || fUrl(school.drive_root_folder_id) },
            pending: { id: pFolders?.pending?.id || school.drive_pending_folder_id, url: pFolders?.pending?.url || fUrl(school.drive_pending_folder_id) },
            approved: { id: pFolders?.approved?.id || school.drive_approved_folder_id, url: pFolders?.approved?.url || fUrl(school.drive_approved_folder_id) },
            missing: { id: pFolders?.missing?.id || school.drive_missing_folder_id, url: pFolders?.missing?.url || fUrl(school.drive_missing_folder_id) },
            rejected: { id: pFolders?.rejected?.id || school.drive_rejected_folder_id, url: pFolders?.rejected?.url || fUrl(school.drive_rejected_folder_id) },
            sources: { id: pFolders?.sources?.id || "", url: pFolders?.sources?.url || "" },
          },
        }, 200, request, env);
      }

      if (path === "/api/v1/drive/connect-url" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
          return jsonResp({ detail: "Sunucuda Google OAuth yapılandırılmamış." }, 400, request, env);
        }
        const redirectUri = `${url.origin}/api/v1/drive/callback`;
        const frontendUrl = url.searchParams.get("return_url") || env.FRONTEND_URL || "https://mkarademir09.github.io/dekont-takip/";
        const state = await signJwt(
          { school_id: school.id, actor_name: user.full_name, redirect_uri: redirectUri, frontend_url: frontendUrl },
          getSecret(env),
          900
        );
        const authUrl = `${GOOGLE_AUTH_URL}?${new URLSearchParams({
          client_id: env.GOOGLE_CLIENT_ID,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: OAUTH_SCOPES,
          access_type: "offline",
          prompt: "consent",
          include_granted_scopes: "true",
          state,
        }).toString()}`;
        return jsonResp({ auth_url: authUrl, redirect_uri: redirectUri }, 200, request, env);
      }

      if (path === "/api/v1/drive/disconnect" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        await env.DB.prepare("UPDATE schools SET drive_connected=0, drive_access_token='', drive_refresh_token='', drive_token_expiry=NULL WHERE id=?")
          .bind(school.id).run();
        return jsonResp({ status: "ok", message: "Google Drive bağlantısı kesildi." }, 200, request, env);
      }

      if (path === "/api/v1/drive/sync-excel" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        let monthFilter = "ALL";
        let periodId = null;
        try {
          const b = await request.json();
          if (b?.month) monthFilter = b.month;
          if (b?.period_id) periodId = b.period_id;
        } catch {}
        const res = await syncSummarySheetToDrive(env, school, monthFilter, periodId);
        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'SYNC_SHEET', ?)")
          .bind(school.id, user.full_name, user.role, `Drive sonuç tablosu güncellendi: ${res.sheet_title || ""} (${res.row_count} kayıt).`).run();
        return jsonResp({ status: "ok", ...res }, 200, request, env);
      }

      // Upload source Excel/data file into the period's "5 - Yüklenen Veri Kaynakları" folder on Google Drive
      if (path === "/api/v1/drive/upload-source" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (!school.drive_connected) {
          return jsonResp({ status: "skipped", detail: "Google Drive bağlı değil." }, 200, request, env);
        }
        const fd = await request.formData();
        const file = fd.get("file");
        const reqPid = fd.get("period_id");
        if (!file || typeof file.arrayBuffer !== "function") {
          return jsonResp({ detail: "Dosya bulunamadı." }, 400, request, env);
        }
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPeriod = (reqPid && /^\d+$/.test(String(reqPid)))
          ? (periods.find((p) => p.id === Number(reqPid)) || activePeriod)
          : activePeriod;
        const folders = await ensurePeriodFolders(env, school, targetPeriod);
        const buf = await file.arrayBuffer();
        const nowStr = new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
        const origName = (file.name || "veri_kaynagi.xlsx").replace(/[\\/:*?"<>|]/g, "_");
        const driveName = `${nowStr}_${origName}`;
        const mime = file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        const up = await uploadToDrive(env, school, folders.sources, driveName, mime, buf);
        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'UPLOAD_SOURCE', ?)")
          .bind(school.id, user.full_name, user.role, `Veri kaynağı Drive'a yedeklendi (${targetPeriod.name}): ${driveName}`).run();
        return jsonResp({ status: "ok", file_id: up.id, link: up.link, filename: driveName, period_name: targetPeriod.name }, 200, request, env);
      }

      // ----- NOTIFICATIONS -----
      if (path === "/api/v1/notifications" && method === "GET") {
        const rows = (await env.DB.prepare(
          "SELECT * FROM notifications WHERE school_id=? AND (target_user_id=? OR target_user_id IS NULL) ORDER BY created_at DESC LIMIT 40"
        ).bind(school.id, user.id).all()).results || [];
        const unread = rows.filter((r) => !r.is_read).length;
        return jsonResp({ notifications: rows, unread_count: unread }, 200, request, env);
      }

      if (path === "/api/v1/notifications/read-all" && method === "POST") {
        await env.DB.prepare("UPDATE notifications SET is_read=1 WHERE school_id=? AND target_user_id=?").bind(school.id, user.id).run();
        return jsonResp({ status: "ok" }, 200, request, env);
      }

      if (path === "/api/v1/notifications/broadcast" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const title = String(b.title || "Okul İdaresi Duyurusu").trim();
        const message = String(b.message || "").trim();
        if (!message) return jsonResp({ detail: "Duyuru mesajı boş olamaz." }, 400, request, env);
        const { activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPid = b.period_id || activePeriod?.id || null;
        const bRes = await broadcastSchoolNotification(env, school.id, b.target_role || "ALL", title, message, "info", b.month || "ALL", targetPid);
        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'BROADCAST', ?)")
          .bind(school.id, user.full_name, user.role, `${bRes.count} kullanıcıya duyuru gönderildi (${bRes.push.delivered} telefon push): ${title}`).run();
        return jsonResp({
          status: "ok",
          sent_count: bRes.count,
          unsubmitted_records_count: bRes.unsubmitted_records_count,
          push_delivered: bRes.push.delivered,
          push_devices: bRes.push.total_devices,
        }, 200, request, env);
      }

      // ----- WEB PUSH (RFC 8291 + VAPID) -----
      if (path === "/api/v1/push/vapid-public-key" && method === "GET") {
        const vapid = await getOrCreateVapid(env);
        return jsonResp({ public_key: vapid.publicKey }, 200, request, env);
      }

      if (path === "/api/v1/push/subscribe" && method === "POST") {
        const b = await request.json();
        const endpoint = String(b.endpoint || "").trim();
        const p256dh = String(b.keys?.p256dh || b.p256dh || "").trim();
        const authKey = String(b.keys?.auth || b.auth || "").trim();
        if (!endpoint || !p256dh || !authKey) {
          return jsonResp({ detail: "Eksik push abonelik bilgisi." }, 400, request, env);
        }
        const ua = (request.headers.get("User-Agent") || "").slice(0, 180);
        await env.DB.prepare(
          `INSERT INTO push_subscriptions (school_id, user_id, endpoint, p256dh, auth, user_agent)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(endpoint) DO UPDATE SET school_id=excluded.school_id, user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, user_agent=excluded.user_agent`
        ).bind(school.id, user.id, endpoint, p256dh, authKey, ua).run();
        return jsonResp({ status: "ok" }, 200, request, env);
      }

      if (path === "/api/v1/push/unsubscribe" && method === "POST") {
        const b = await request.json().catch(() => ({}));
        if (b.endpoint) {
          await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?").bind(String(b.endpoint), user.id).run();
        }
        return jsonResp({ status: "ok" }, 200, request, env);
      }

      if (path === "/api/v1/push/test" && method === "POST") {
        const res = await sendWebPushToUsers(env, school.id, [user.id], {
          title: "🔔 Dekont Takip Bildirimleri Aktif!",
          body: `${school.name}: Artık yeni liste, duyuru ve dekont onayları telefonunuza anında düşecek.`,
          tag: `dekont-test-${Date.now()}`,
          url: "/",
        });
        return jsonResp({ status: "ok", ...res }, 200, request, env);
      }

      // ----- RECORDS ROUTES -----
      if ((path === "/api/v1/records/" || path === "/api/v1/records") && method === "GET") {
        const status = url.searchParams.get("status");
        const month = url.searchParams.get("month");
        const teacher = url.searchParams.get("teacher");
        const business = url.searchParams.get("business");
        const q = (url.searchParams.get("q") || "").trim();
        const rawPeriodId = url.searchParams.get("period_id");

        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const effectivePeriodId = resolveEffectivePeriodId(rawPeriodId, user, periods, activePeriod);
        const selectedPeriodObj = effectivePeriodId !== "ALL" ? periods.find((p) => p.id === Number(effectivePeriodId)) : null;
        const periodReadOnly = Boolean(selectedPeriodObj && !selectedPeriodObj.is_active && !isAdmin);

        let scopeSql = "WHERE school_id=?";
        const scopeBinds = [school.id];
        if (effectivePeriodId && effectivePeriodId !== "ALL") {
          scopeSql += " AND period_id=?";
          scopeBinds.push(Number(effectivePeriodId));
        }

        const allPeriodRecs = (await env.DB.prepare(`SELECT * FROM receipt_records ${scopeSql} ORDER BY updated_at DESC, student_name ASC`).bind(...scopeBinds).all()).results || [];
        const userRecs = allPeriodRecs.filter((r) => recordMatchesUser(r, user));

        const months = [...new Set(userRecs.map((r) => r.month).filter(Boolean))].sort();
        const teachers = [...new Set(userRecs.map((r) => r.teacher_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, "tr"));
        const businesses = [...new Set(userRecs.map((r) => r.business_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, "tr"));

        const counts = { BEKLIYOR: 0, KONTROL: 0, EKSIK: 0, ONAYLANDI: 0, RET: 0, ALL: 0 };
        for (const r of userRecs) {
          if (month && month !== "ALL" && r.month !== month) continue;
          counts[r.status] = (counts[r.status] || 0) + 1;
          counts.ALL += 1;
        }

        const qNorm = trNormKey(q);
        const recs = userRecs.filter((r) => {
          if (month && month !== "ALL" && r.month !== month) return false;
          if (status && status !== "ALL") {
            if (status === "ACTIONABLE") {
              if (!["BEKLIYOR", "EKSIK", "RET"].includes(r.status)) return false;
            } else if (r.status !== status) return false;
          }
          if (teacher && teacher !== "ALL" && isAdmin && trNormKey(r.teacher_name) !== trNormKey(teacher)) return false;
          if (business && business !== "ALL" && trNormKey(r.business_name) !== trNormKey(business)) return false;
          if (qNorm) {
            const hay = trNormKey(`${r.student_name} ${r.business_name} ${r.teacher_name} ${r.admin_note}`);
            if (!hay.includes(qNorm)) return false;
          }
          return true;
        });
        const records = await attachSummaries(env, recs);
        const visiblePeriods = user.role === "ISLETME" ? (activePeriod ? [activePeriod] : []) : periods;
        return jsonResp({
          submission_open: Boolean(school.submission_open) && !periodReadOnly,
          school_submission_open: Boolean(school.submission_open),
          period_read_only: periodReadOnly,
          active_period_id: activePeriod?.id || null,
          selected_period_id: effectivePeriodId,
          periods: visiblePeriods.map((p) => serializePeriod(p)),
          counts,
          filters: { months, teachers, businesses },
          records,
        }, 200, request, env);
      }

      if (path === "/api/v1/records/dashboard" && method === "GET") {
        const month = url.searchParams.get("month");
        const rawPeriodId = url.searchParams.get("period_id");
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const effectivePeriodId = resolveEffectivePeriodId(rawPeriodId, user, periods, activePeriod);

        let sql = "SELECT * FROM receipt_records WHERE school_id=?";
        const binds = [school.id];
        if (effectivePeriodId && effectivePeriodId !== "ALL") { sql += " AND period_id=?"; binds.push(Number(effectivePeriodId)); }
        if (month && month !== "ALL") { sql += " AND month=?"; binds.push(month); }
        const recs = ((await env.DB.prepare(sql).bind(...binds).all()).results || []).filter((r) => recordMatchesUser(r, user));

        const counts = { BEKLIYOR: 0, KONTROL: 0, EKSIK: 0, ONAYLANDI: 0, RET: 0 };
        let totalAmount = 0, approvedAmount = 0;
        const tMap = {}, bPend = {};
        for (const r of recs) {
          counts[r.status] = (counts[r.status] || 0) + 1;
          const amt = Number(r.expected_amount || 0);
          totalAmount += amt;
          if (r.status === "ONAYLANDI") approvedAmount += amt;
          const tk = r.teacher_name || "Atanmamış";
          if (!tMap[tk]) tMap[tk] = { teacher: tk, total: 0, approved: 0, review: 0, missing: 0, pending: 0 };
          tMap[tk].total++;
          if (r.status === "ONAYLANDI") tMap[tk].approved++;
          else if (r.status === "KONTROL") tMap[tk].review++;
          else if (r.status === "EKSIK" || r.status === "RET") tMap[tk].missing++;
          else tMap[tk].pending++;
          if (r.status === "BEKLIYOR" || r.status === "EKSIK" || r.status === "RET") {
            bPend[r.business_name] = (bPend[r.business_name] || 0) + 1;
          }
        }
        const logs = (await env.DB.prepare("SELECT * FROM audit_logs WHERE school_id=? ORDER BY created_at DESC LIMIT 12").bind(school.id).all()).results || [];
        return jsonResp({
          total: recs.length,
          counts,
          active_period_id: activePeriod?.id || null,
          selected_period_id: effectivePeriodId,
          completion_rate: recs.length ? Math.round((counts.ONAYLANDI / recs.length) * 1000) / 10 : 0,
          total_amount: Math.round(totalAmount * 100) / 100,
          approved_amount: Math.round(approvedAmount * 100) / 100,
          teacher_stats: Object.values(tMap).sort((a, b) => (b.approved / (b.total || 1)) - (a.approved / (a.total || 1))),
          top_pending_businesses: Object.entries(bPend).map(([business, pending_count]) => ({ business, pending_count })).sort((a, b) => b.pending_count - a.pending_count).slice(0, 10),
          recent_logs: logs,
        }, 200, request, env);
      }

      if (path === "/api/v1/records/bulk-update-amount" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const { activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPid = b.period_id && b.period_id !== "ALL" ? Number(b.period_id) : activePeriod?.id;
        const mode = String(b.mode || "replace"); // replace | fixed | percent
        const monthFilter = b.month && b.month !== "ALL" ? String(b.month) : null;

        let sql = "SELECT id, expected_amount FROM receipt_records WHERE school_id=? AND COALESCE(is_approval_only, 0)=0";
        const binds = [school.id];
        if (targetPid) { sql += " AND period_id=?"; binds.push(targetPid); }
        if (monthFilter) { sql += " AND month=?"; binds.push(monthFilter); }
        const recs = (await env.DB.prepare(sql).bind(...binds).all()).results || [];

        const stmts = [];
        for (const r of recs) {
          const cur = Number(r.expected_amount || 0);
          let next = null;
          if (mode === "replace") {
            const oldAmt = Number(b.old_amount);
            const newAmt = Number(b.new_amount);
            if (!isNaN(oldAmt) && !isNaN(newAmt) && Math.abs(cur - oldAmt) < 0.02) next = newAmt;
          } else if (mode === "fixed") {
            const newAmt = Number(b.new_amount);
            if (!isNaN(newAmt) && newAmt > 0) next = newAmt;
          } else if (mode === "percent") {
            const pct = Number(b.percent);
            if (!isNaN(pct)) next = Math.round(cur * (1 + pct / 100) * 100) / 100;
          }
          if (next !== null && next >= 0 && Math.abs(next - cur) >= 0.01) {
            stmts.push(env.DB.prepare("UPDATE receipt_records SET expected_amount=?, updated_at=datetime('now') WHERE id=?").bind(next, r.id));
          }
        }
        for (let i = 0; i < stmts.length; i += 50) {
          await env.DB.batch(stmts.slice(i, i + 50));
        }

        // If this period was in late_collection_mode and the admin just uploaded the period's own new month payroll, turn off late mode automatically!
        if (targetPeriod && Boolean(targetPeriod.late_collection_mode) && targetPeriod.month_label) {
          const hasOwnMonth = rows.some((r) => trNormKey(r.month || targetPeriod.month_label) === trNormKey(targetPeriod.month_label));
          if (hasOwnMonth && (createdRecords > 0 || updatedRecords > 0)) {
            await env.DB.prepare("UPDATE periods SET late_collection_mode=0 WHERE id=?").bind(targetPeriod.id).run();
          }
        }
        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'BULK_AMOUNT', ?)")
          .bind(school.id, user.full_name, user.role, `${stmts.length} kaydın beklenen ücreti toplu güncellendi (${mode}).`).run();
        return jsonResp({ status: "ok", updated_count: stmts.length }, 200, request, env);
      }

      if ((path === "/api/v1/records/" || path === "/api/v1/records") && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const { activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPid = b.period_id && b.period_id !== "ALL" ? Number(b.period_id) : (activePeriod?.id || null);
        const extId = `${b.student_name} - ${b.month} - ₺${Number(b.expected_amount || 0).toFixed(2)} - ${b.business_name}`;
        const r = await env.DB.prepare(
          "INSERT INTO receipt_records (school_id, period_id, business_name, student_name, month, expected_amount, teacher_name, business_phone, teacher_phone, status, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BEKLIYOR', ?)"
        ).bind(school.id, targetPid, b.business_name.trim(), b.student_name.trim(), b.month.trim(), Number(b.expected_amount || 0), (b.teacher_name || "").trim(), (b.business_phone || "").trim(), (b.teacher_phone || "").trim(), extId).run();
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=?").bind(r.meta.last_row_id).first();
        return jsonResp({ status: "ok", record: (await attachSummaries(env, [rec]))[0] }, 200, request, env);
      }

      const recDetailMatch = path.match(/^\/api\/v1\/records\/(\d+)$/);
      if (recDetailMatch && method === "GET") {
        const recId = Number(recDetailMatch[1]);
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(recId, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
        if (!recordMatchesUser(rec, user)) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (user.role === "ISLETME") {
          const { activePeriod } = await ensureSchoolPeriods(env, school);
          if (activePeriod && rec.period_id && Number(rec.period_id) !== Number(activePeriod.id)) {
            return jsonResp({ detail: "Geçmiş dönem kayıtlarına işletme hesabıyla erişilemez." }, 403, request, env);
          }
        }

        const files = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? ORDER BY created_at DESC").bind(recId).all()).results || [];
        const logs = (await env.DB.prepare("SELECT * FROM audit_logs WHERE record_id=? ORDER BY created_at DESC LIMIT 20").bind(recId).all()).results || [];
        return jsonResp({
          record: (await attachSummaries(env, [rec]))[0],
          active_files: files.filter((f) => f.file_status !== "REJECTED").map(serializeFile),
          rejected_files: files.filter((f) => f.file_status === "REJECTED").map(serializeFile),
          logs,
        }, 200, request, env);
      }

      if (recDetailMatch && method === "PUT") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const recId = Number(recDetailMatch[1]);
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(recId, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
        const b = await request.json();
        const studentName = b.student_name !== undefined ? String(b.student_name).trim() : rec.student_name;
        const businessName = b.business_name !== undefined ? String(b.business_name).trim() : rec.business_name;
        const monthVal = b.month !== undefined ? String(b.month).trim() : rec.month;
        const expectedAmount = b.expected_amount !== undefined ? Number(b.expected_amount) : Number(rec.expected_amount || 0);
        const teacherName = b.teacher_name !== undefined ? String(b.teacher_name).trim() : rec.teacher_name;
        const bizPhone = b.business_phone !== undefined ? String(b.business_phone).trim() : rec.business_phone;
        const adminNote = b.admin_note !== undefined ? String(b.admin_note).trim() : rec.admin_note;
        const parentMissing = b.parent_approval_missing !== undefined ? (b.parent_approval_missing ? 1 : 0) : Number(rec.parent_approval_missing || 0);
        const bizMissing = b.business_approval_missing !== undefined ? (b.business_approval_missing ? 1 : 0) : Number(rec.business_approval_missing || 0);
        const safeAmt = isNaN(expectedAmount) ? 0 : expectedAmount;

        // If this was an approval-only placeholder (0 TL) and both approval flags are now cleared with no uploaded files, remove it cleanly!
        if (Number(rec.is_approval_only || 0) === 1 && parentMissing === 0 && bizMissing === 0 && safeAmt <= 0 && b.keep_placeholder !== true) {
          const fCnt = Number((await env.DB.prepare("SELECT COUNT(*) as c FROM receipt_files WHERE record_id=?").bind(recId).first())?.c || 0);
          if (fCnt === 0) {
            await env.DB.prepare("DELETE FROM receipt_records WHERE id=?").bind(recId).run();
            await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'CLEAR_APPROVAL', ?)")
              .bind(school.id, user.full_name, user.role, `Onay eksik kaydı onaylandı olarak kapatıldı: ${studentName} (${businessName})`).run();
            return jsonResp({ status: "ok", removed: true }, 200, request, env);
          }
        }

        const nextApprOnly = safeAmt > 0 ? 0 : Number(rec.is_approval_only || 0);
        await env.DB.prepare(
          "UPDATE receipt_records SET student_name=?, business_name=?, month=?, expected_amount=?, teacher_name=?, business_phone=?, admin_note=?, parent_approval_missing=?, business_approval_missing=?, is_approval_only=?, updated_at=datetime('now') WHERE id=?"
        ).bind(studentName, businessName, monthVal, safeAmt, teacherName, bizPhone, adminNote, parentMissing, bizMissing, nextApprOnly, recId).run();
        await env.DB.prepare("INSERT INTO audit_logs (school_id, record_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, ?, 'EDIT_RECORD', ?)")
          .bind(school.id, recId, user.full_name, user.role, `Kayıt güncellendi: ${studentName} • ${monthVal} • ${safeAmt} TL`).run();

        const updated = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=?").bind(recId).first();
        return jsonResp({ status: "ok", record: (await attachSummaries(env, [updated]))[0] }, 200, request, env);
      }

      if (recDetailMatch && method === "DELETE") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const recId = Number(recDetailMatch[1]);
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(recId, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
        const files = (await env.DB.prepare("SELECT drive_file_id FROM receipt_files WHERE record_id=?").bind(recId).all()).results || [];
        for (const f of files) {
          if (f.drive_file_id) await deleteDriveFile(env, school, f.drive_file_id);
        }
        await env.DB.prepare("DELETE FROM receipt_files WHERE record_id=?").bind(recId).run();
        await env.DB.prepare("DELETE FROM receipt_records WHERE id=?").bind(recId).run();
        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'DELETE_RECORD', ?)")
          .bind(school.id, user.full_name, user.role, `Öğrenci kaydı silindi: ${rec.student_name} (${rec.business_name} - ${rec.month})`).run();
        return jsonResp({ status: "ok", counts: await computeCounts(env, user, null, rec.period_id) }, 200, request, env);
      }

      // ----- UPLOAD TO SCHOOL'S GOOGLE DRIVE -----
      const uploadMatch = path.match(/^\/api\/v1\/files\/upload\/(\d+)$/);
      if (uploadMatch && method === "POST") {
        if (!school.submission_open && !isAdmin) {
          return jsonResp({ detail: "Dekont toplama süreci okul idaresi tarafından kapatılmıştır." }, 403, request, env);
        }
        if (!school.drive_connected) {
          return jsonResp({ detail: "Okul idaresi henüz Google Drive hesabını bağlamamış (Yönetim → Google Drive)." }, 400, request, env);
        }
        const recId = Number(uploadMatch[1]);
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(recId, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
        if (!recordMatchesUser(rec, user)) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (!isAdmin && rec.period_id) {
          const { activePeriod } = await ensureSchoolPeriods(env, school);
          if (activePeriod && Number(rec.period_id) !== Number(activePeriod.id)) {
            return jsonResp({ detail: "Arşivlenmiş geçmiş dönemlere dekont yüklenemez." }, 403, request, env);
          }
        }

        const formData = await request.formData();
        const files = formData.getAll("files");
        const verMetaRaw = formData.get("verifications") || "[]";
        const verList = parseJsonSafe(String(verMetaRaw)) || [];

        if (!files.length) return jsonResp({ detail: "Lütfen en az bir dosya seçin." }, 400, request, env);

        const folders = await resolveFoldersForRecord(env, school, rec);
        const existingCnt = Number((await env.DB.prepare("SELECT COUNT(*) as c FROM receipt_files WHERE record_id=? AND file_status!='REJECTED'").bind(recId).first())?.c || 0);

        let autoApprovedNow = false;
        const uploadedNames = [];

        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          if (!f || typeof f.arrayBuffer !== "function") continue;
          const buf = await f.arrayBuffer();
          const origName = f.name || `dekont_${i + 1}.pdf`;
          const mime = f.type || (origName.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
          const ext = mime.includes("pdf") ? ".pdf" : ".jpg";
          const ver = verList[i] || null;

          const willAutoApprove = Boolean(school.auto_approve_enabled) && Boolean(ver?.all_passed);
          if (willAutoApprove) autoApprovedNow = true;

          const targetFolder = willAutoApprove ? folders.approved : folders.pending;
          const seq = existingCnt + i + 1;
          const driveName = buildCleanFilename(rec.student_name, rec.month, rec.expected_amount, rec.business_name, ext, seq > 1 ? `(Belge ${seq})` : "");
          const up = await uploadToDrive(env, school, targetFolder, driveName, mime, buf);

          await env.DB.prepare(
            `INSERT INTO receipt_files (school_id, record_id, original_name, storage_backend, drive_file_id, drive_web_link, mime_type, file_size, file_status, uploaded_by_name, uploaded_by_role, detected_amount, amount_match, extracted_summary, verification_json)
             VALUES (?, ?, ?, 'gdrive', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            school.id, recId, origName, up.id, up.link, mime, buf.byteLength,
            willAutoApprove ? "APPROVED" : "ACTIVE",
            user.full_name, user.role,
            ver?.detected_amount ?? null,
            ver?.amount_match || "UNKNOWN",
            ver?.summary || (mime.includes("pdf") ? "PDF dekont" : "Görsel dekont"),
            ver ? JSON.stringify(ver) : ""
          ).run();
          uploadedNames.push(origName);
        }

        const recPeriod = rec.period_id
          ? await env.DB.prepare("SELECT * FROM periods WHERE id=? AND school_id=?").bind(rec.period_id, school.id).first()
          : (await ensureSchoolPeriods(env, school)).activePeriod;
        const isLateNow = Boolean(recPeriod?.late_collection_mode);

        if (autoApprovedNow) {
          await env.DB.prepare("UPDATE receipt_files SET file_status='APPROVED' WHERE record_id=? AND file_status!='REJECTED'").bind(recId).run();
          await env.DB.prepare("UPDATE receipt_records SET status='ONAYLANDI', admin_note='', is_late_upload=CASE WHEN ? THEN 1 ELSE is_late_upload END, reviewed_by='Otomatik Kontrol (4/4)', reviewed_at=datetime('now'), updated_at=datetime('now') WHERE id=?").bind(isLateNow ? 1 : 0, recId).run();
          await env.DB.prepare("INSERT INTO audit_logs (school_id, record_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, ?, 'AUTO_APPROVE', ?)").bind(school.id, recId, user.full_name, user.role, `Yükleme anında 4/4 otomatik onaylandı${isLateNow ? " (Geç Ödeme)" : ""}: ${uploadedNames.join(", ")}`).run();
          await createNotificationsForRecord(env, school.id, rec, "✅ Dekont Otomatik Onaylandı", `${rec.student_name} (${rec.month}) dekontu 4/4 kontrolden geçerek anında onaylandı.`, "success");
        } else {
          const oldNote = (rec.admin_note || "").trim();
          const newNote = oldNote && !oldNote.includes("(Yeni belge eklendi)") ? `${oldNote} (Yeni belge eklendi)` : oldNote;
          await env.DB.prepare("UPDATE receipt_records SET status='KONTROL', admin_note=?, is_late_upload=CASE WHEN ? THEN 1 ELSE is_late_upload END, updated_at=datetime('now') WHERE id=?").bind(newNote, isLateNow ? 1 : 0, recId).run();
          await env.DB.prepare("INSERT INTO audit_logs (school_id, record_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, ?, 'UPLOAD', ?)").bind(school.id, recId, user.full_name, user.role, `${uploadedNames.length} dekont Drive'a yüklendi${isLateNow ? " (Geç Ödeme → Sonraki Dönem)" : ""}`).run();
        }

        const latePeriodWithWindow = formatLateMonthWithWindow(recPeriod?.month_label || school.active_month || "sonraki ay", school);
        const latePaymentNotice = isLateNow
          ? {
              period_month: recPeriod?.month_label || school.active_month || "sonraki ay",
              period_label_with_window: latePeriodWithWindow,
              record_month: rec.month || "",
              message: `Geç ödeme gerçekleştirdiğiniz için ${rec.month || "ilgili"} dönemi kapanmıştır. Yüklediğiniz dekont kaydedilmiştir ve ${latePeriodWithWindow} ile işleme alınacaktır.`,
            }
          : null;

        const updatedRec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=?").bind(recId).first();
        const allFiles = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? ORDER BY created_at DESC").bind(recId).all()).results || [];
        return jsonResp({
          status: "ok",
          late_payment_notice: latePaymentNotice,
          uploaded_count: uploadedNames.length,
          auto_approved: autoApprovedNow,
          record: (await attachSummaries(env, [updatedRec]))[0],
          active_files: allFiles.filter((f) => f.file_status !== "REJECTED").map(serializeFile),
          rejected_files: allFiles.filter((f) => f.file_status === "REJECTED").map(serializeFile),
        }, 200, request, env);
      }

      // ----- STREAM FILE FROM GOOGLE DRIVE -----
      const fileContentMatch = path.match(/^\/api\/v1\/files\/(\d+)\/(content|thumb)$/);
      if (fileContentMatch && method === "GET") {
        const fid = Number(fileContentMatch[1]);
        const rf = await env.DB.prepare("SELECT rf.*, rr.teacher_name, rr.business_name, rr.period_id FROM receipt_files rf JOIN receipt_records rr ON rr.id=rf.record_id WHERE rf.id=? AND rf.school_id=?").bind(fid, school.id).first();
        if (!rf) return jsonResp({ detail: "Dosya bulunamadı." }, 404, request, env);
        if (!recordMatchesUser(rf, user)) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (user.role === "ISLETME") {
          const { activePeriod } = await ensureSchoolPeriods(env, school);
          if (activePeriod && rf.period_id && Number(rf.period_id) !== Number(activePeriod.id)) {
            return jsonResp({ detail: "Geçmiş dönem dekontlarına işletme hesabıyla erişilemez." }, 403, request, env);
          }
        }

        const token = await getValidDriveToken(env, school);
        const driveResp = await fetch(`${DRIVE_API}/files/${rf.drive_file_id}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!driveResp.ok) return jsonResp({ detail: "Drive dosyası okunamadı." }, 502, request, env);
        return new Response(driveResp.body, {
          status: 200,
          headers: {
            "Content-Type": rf.mime_type || "application/octet-stream",
            "Cache-Control": "private, max-age=3600",
            ...corsHeaders(request, env),
          },
        });
      }

      // ----- DELETE UNREVIEWED FILE (Self-delete by Teacher/Business before Admin review, or Admin anytime) -----
      const deleteFileMatch = path.match(/^\/api\/v1\/files\/(\d+)$/);
      if (deleteFileMatch && method === "DELETE") {
        const fid = Number(deleteFileMatch[1]);
        const rf = await env.DB.prepare("SELECT * FROM receipt_files WHERE id=? AND school_id=?").bind(fid, school.id).first();
        if (!rf) return jsonResp({ detail: "Dosya bulunamadı." }, 404, request, env);
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(rf.record_id, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);

        if (!isAdmin) {
          if (!recordMatchesUser(rec, user)) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
          if (rec.period_id) {
            const { activePeriod } = await ensureSchoolPeriods(env, school);
            if (activePeriod && Number(rec.period_id) !== Number(activePeriod.id)) {
              return jsonResp({ detail: "Arşivlenmiş geçmiş dönemlerdeki dekontlar silinemez." }, 403, request, env);
            }
          }
          if (rf.file_status !== "ACTIVE" || rec.status === "ONAYLANDI") {
            return jsonResp({ detail: "İdare tarafından onaylanmış veya işlem görmüş dekont silinemez." }, 403, request, env);
          }
        }

        if (rf.drive_file_id) {
          await deleteDriveFile(env, school, rf.drive_file_id);
        }
        await env.DB.prepare("DELETE FROM receipt_files WHERE id=?").bind(fid).run();

        // Recalculate record status cleanly based on remaining files
        const rem = (await env.DB.prepare("SELECT file_status FROM receipt_files WHERE record_id=?").bind(rec.id).all()).results || [];
        let nextSt = "BEKLIYOR";
        if (rem.some((x) => x.file_status === "ACTIVE")) nextSt = "KONTROL";
        else if (rem.some((x) => x.file_status === "MISSING")) nextSt = "EKSIK";
        else if (rem.some((x) => x.file_status === "APPROVED")) nextSt = "ONAYLANDI";
        else if (rem.some((x) => x.file_status === "REJECTED")) nextSt = "RET";

        await env.DB.prepare("UPDATE receipt_records SET status=?, updated_at=datetime('now') WHERE id=?").bind(nextSt, rec.id).run();
        await env.DB.prepare("INSERT INTO audit_logs (school_id, record_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, ?, 'DELETE_FILE', ?)")
          .bind(school.id, rec.id, user.full_name, user.role, `Yanlış yüklenen belge silindi: ${rf.original_name}`).run();

        const updatedRec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=?").bind(rec.id).first();
        const updatedFiles = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? ORDER BY created_at DESC").bind(rec.id).all()).results || [];
        return jsonResp({
          status: "ok",
          message: "Dekont silindi.",
          counts: await computeCounts(env, user, null, rec.period_id),
          record: (await attachSummaries(env, [updatedRec]))[0],
          active_files: updatedFiles.filter((f) => f.file_status !== "REJECTED").map(serializeFile),
          rejected_files: updatedFiles.filter((f) => f.file_status === "REJECTED").map(serializeFile),
        }, 200, request, env);
      }

      // ----- ADMIN REVIEW ACTIONS -----
      const reviewMatch = path.match(/^\/api\/v1\/files\/review\/(\d+)$/);
      if (reviewMatch && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const recId = Number(reviewMatch[1]);
        const body = await request.json();
        const action = String(body.action || "").toLowerCase();
        const note = String(body.note || "").trim();
        const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(recId, school.id).first();
        if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
        const files = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? ORDER BY created_at DESC").bind(recId).all()).results || [];

        const folderMap = school.drive_connected
          ? await resolveFoldersForRecord(env, school, rec)
          : {
              pending: school.drive_pending_folder_id,
              approved: school.drive_approved_folder_id,
              missing: school.drive_missing_folder_id,
              rejected: school.drive_rejected_folder_id,
            };
        const moveOne = async (f, key, tag = "") => {
          const ext = (f.mime_type || "").includes("pdf") ? ".pdf" : ".jpg";
          const newName = buildCleanFilename(rec.student_name, rec.month, rec.expected_amount, rec.business_name, ext, tag);
          await moveDriveFile(env, school, f.drive_file_id, folderMap[key], newName);
        };

        let message = "";
        let newStatus = rec.status;
        let newNote = note;

        if (action === "approve_all") {
          const active = files.filter((f) => f.file_status !== "REJECTED");
          for (let i = 0; i < active.length; i++) {
            await env.DB.prepare("UPDATE receipt_files SET file_status='APPROVED' WHERE id=?").bind(active[i].id).run();
            await moveOne(active[i], "approved", active.length > 1 ? `(${i + 1})` : "");
          }
          newStatus = "ONAYLANDI";
          message = `${rec.student_name} onaylandı.`;
        } else if (action === "mark_missing") {
          const active = files.filter((f) => f.file_status !== "REJECTED");
          for (const f of active) {
            await env.DB.prepare("UPDATE receipt_files SET file_status='MISSING' WHERE id=?").bind(f.id).run();
            await moveOne(f, "missing", "[EKSİK]");
          }
          newStatus = "EKSIK";
          newNote = note || "Eksik evrak / eksik tutar";
          message = `${rec.student_name} Eksik olarak işaretlendi.`;
        } else if (action === "reject_file") {
          const target = files.find((f) => f.id === Number(body.file_id));
          if (!target) return jsonResp({ detail: "Dosya bulunamadı." }, 404, request, env);
          await env.DB.prepare("UPDATE receipt_files SET file_status='REJECTED', reject_reason=? WHERE id=?").bind(note || "Geçersiz belge", target.id).run();
          await moveOne(target, "rejected", `[İPTAL-${target.id}]`);
          const rem = files.filter((f) => f.id !== target.id);
          if (rem.some((f) => f.file_status === "ACTIVE")) newStatus = "KONTROL";
          else if (rem.some((f) => f.file_status === "MISSING")) { newStatus = "EKSIK"; newNote = note || rec.admin_note || "Son dosya reddedildi"; }
          else if (rem.some((f) => f.file_status === "APPROVED")) newStatus = "ONAYLANDI";
          else { newStatus = "RET"; newNote = note || "Dekont reddedildi, lütfen doğru dekontu yükleyin."; }
          message = `'${target.original_name}' reddedildi.`;
        } else if (action === "restore_file") {
          const target = files.find((f) => f.id === Number(body.file_id));
          if (!target) return jsonResp({ detail: "Dosya bulunamadı." }, 404, request, env);
          await env.DB.prepare("UPDATE receipt_files SET file_status='ACTIVE', reject_reason='' WHERE id=?").bind(target.id).run();
          await moveOne(target, "pending", "(Geri Alındı)");
          newStatus = "KONTROL";
          newNote = note || "Belge geri kazanıldı.";
          message = `'${target.original_name}' geri kazanıldı.`;
        } else if (action === "revert_review") {
          for (const f of files.filter((x) => x.file_status === "APPROVED" || x.file_status === "MISSING")) {
            await env.DB.prepare("UPDATE receipt_files SET file_status='ACTIVE' WHERE id=?").bind(f.id).run();
            await moveOne(f, "pending");
          }
          newStatus = "KONTROL";
          message = "Tekrar Kontrol Ediliyor durumuna alındı.";
        }

        await env.DB.prepare("UPDATE receipt_records SET status=?, admin_note=?, reviewed_by=?, reviewed_at=datetime('now'), updated_at=datetime('now') WHERE id=?")
          .bind(newStatus, newNote, user.full_name, recId).run();
        await env.DB.prepare("INSERT INTO audit_logs (school_id, record_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(school.id, recId, user.full_name, user.role, action.toUpperCase(), message).run();

        // Automatically notify the student's Coordinator Teacher & Business!
        if (action === "approve_all") {
          await createNotificationsForRecord(env, school.id, rec, "✅ Dekont Onaylandı", `${rec.student_name} (${rec.month}) dekontu idare tarafından onaylandı.`, "success");
        } else if (action === "mark_missing") {
          await createNotificationsForRecord(env, school.id, rec, "⚠️ Eksik Dekont Bildirimi", `${rec.student_name} (${rec.month}): ${newNote}`, "warning");
        } else if (action === "reject_file") {
          await createNotificationsForRecord(env, school.id, rec, "❌ Dekont Ret Edildi", `${rec.student_name} (${rec.month}): ${newNote}`, "danger");
        }

        const updatedRec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=?").bind(recId).first();
        const updatedFiles = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? ORDER BY created_at DESC").bind(recId).all()).results || [];
        return jsonResp({
          status: "ok",
          message,
          counts: await computeCounts(env, user, body.month, body.period_id || rec.period_id),
          record: (await attachSummaries(env, [updatedRec]))[0],
          active_files: updatedFiles.filter((f) => f.file_status !== "REJECTED").map(serializeFile),
          rejected_files: updatedFiles.filter((f) => f.file_status === "REJECTED").map(serializeFile),
        }, 200, request, env);
      }

      // ----- BATCH AUTO-VERIFY (uses stored 4-point verifications from client PDF.js) -----
      if (path === "/api/v1/files/auto-verify" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const body = await request.json();
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const effectivePid = resolveEffectivePeriodId(body.period_id, user, periods, activePeriod);
        const statuses = body.include_missing ? ["KONTROL", "EKSIK"] : ["KONTROL"];
        let sql = `SELECT * FROM receipt_records WHERE school_id=? AND status IN (${statuses.map(() => "?").join(",")})`;
        const binds = [school.id, ...statuses];
        if (effectivePid && effectivePid !== "ALL") { sql += " AND period_id=?"; binds.push(Number(effectivePid)); }
        if (body.month && body.month !== "ALL") { sql += " AND month=?"; binds.push(body.month); }
        const recs = (await env.DB.prepare(sql).bind(...binds).all()).results || [];

        const results = [];
        let passedCount = 0, approvedCount = 0, mismatchCount = 0;
        const reportLines = [];

        for (const rec of recs) {
          const files = (await env.DB.prepare("SELECT * FROM receipt_files WHERE record_id=? AND file_status!='REJECTED' ORDER BY created_at DESC").bind(rec.id).all()).results || [];
          const pdfFiles = files.filter((f) => (f.mime_type || "").includes("pdf"));
          let bestVer = null;
          for (const pf of pdfFiles) {
            const v = parseJsonSafe(pf.verification_json);
            if (v && (!bestVer || (v.passed_count || 0) > (bestVer.passed_count || 0))) bestVer = v;
            if (v?.all_passed) break;
          }
          const isPassed = Boolean(bestVer?.all_passed);
          let approvedNow = false;
          if (isPassed) {
            passedCount++;
            if (!body.dry_run) {
              const recFolders = school.drive_connected ? await resolveFoldersForRecord(env, school, rec) : null;
              for (const f of files) {
                await env.DB.prepare("UPDATE receipt_files SET file_status='APPROVED' WHERE id=?").bind(f.id).run();
                const ext = (f.mime_type || "").includes("pdf") ? ".pdf" : ".jpg";
                if (recFolders) {
                  await moveDriveFile(env, school, f.drive_file_id, recFolders.approved, buildCleanFilename(rec.student_name, rec.month, rec.expected_amount, rec.business_name, ext));
                }
              }
              await env.DB.prepare("UPDATE receipt_records SET status='ONAYLANDI', admin_note='', reviewed_by=?, reviewed_at=datetime('now'), updated_at=datetime('now') WHERE id=?")
                .bind(`Otomatik Kontrol (${user.full_name})`, rec.id).run();
              await createNotificationsForRecord(env, school.id, rec, "🤖 Dekont Otomatik Onaylandı", `${rec.student_name} (${rec.month}) dekontu 4/4 kontrolden geçerek onaylandı.`, "success");
              approvedNow = true;
              approvedCount++;
            }
            reportLines.push(`${approvedNow ? "[ONAYLANDI]" : "[4/4 HAZIR]"} ${rec.student_name} - ${rec.month} - ${rec.business_name}`);
          } else {
            mismatchCount++;
            const reasons = bestVer?.reasons || [pdfFiles.length ? "Manuel kontrol gerekli" : "PDF belgesi yok (görsel veya boş)"];
            reportLines.push(`[UYUŞMAZLIK] ${rec.student_name} - ${rec.month} - ${rec.business_name}\n    Sebep: ${reasons.join(" | ")}`);
          }
          results.push({
            record_id: rec.id,
            student_name: rec.student_name,
            business_name: rec.business_name,
            month: rec.month,
            expected_amount: rec.expected_amount,
            passed: isPassed,
            approved_now: approvedNow,
            checks: bestVer?.checks || {},
            reasons: bestVer?.reasons || (isPassed ? [] : [pdfFiles.length ? "Manuel kontrol" : "PDF yok"]),
          });
        }

        const reportText = [
          `DEKONT OTOMATİK KONTROL RAPORU (${new Date().toLocaleString("tr-TR")})`,
          `Okul: ${school.name} (${school.code})`,
          "=".repeat(70),
          `İncelenen: ${results.length} | 4/4 Uygun: ${passedCount} | Manuel: ${mismatchCount}`,
          "=".repeat(70), "", ...reportLines,
        ].join("\n");

        return jsonResp({
          status: "ok",
          dry_run: Boolean(body.dry_run),
          total_scanned: results.length,
          passed_count: passedCount,
          approved_count: approvedCount,
          mismatch_count: mismatchCount,
          results,
          report_text: reportText,
          counts: await computeCounts(env, user, body.month, effectivePid),
        }, 200, request, env);
      }

      // ----- TEACHER: OWN BUSINESSES CREDENTIALS MANAGEMENT (SCOPED STRICTLY TO TEACHER'S BUSINESSES) -----
      if (path === "/api/v1/teacher/businesses" && method === "GET") {
        if (user.role !== "OGRETMEN" && !isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const allRecs = (await env.DB.prepare(
          "SELECT DISTINCT business_name, teacher_name FROM receipt_records WHERE school_id=? AND business_name!=''"
        ).bind(school.id).all()).results || [];
        const myKey = trNormKey(user.related_name || user.full_name);
        const ownedBizKeys = new Set();
        for (const r of allRecs) {
          if (isAdmin || trNormKey(r.teacher_name) === myKey) {
            ownedBizKeys.add(trNormKey(r.business_name));
          }
        }
        const bizUsers = (await env.DB.prepare(
          "SELECT id, username, full_name, related_name, phone, must_change_password, last_login FROM users WHERE school_id=? AND role='ISLETME' AND is_active=1 ORDER BY full_name ASC"
        ).bind(school.id).all()).results || [];
        const scoped = bizUsers
          .filter((u) => ownedBizKeys.has(trNormKey(u.related_name || u.full_name)))
          .map((u) => ({
            id: u.id,
            username: u.username,
            full_name: u.full_name,
            related_name: u.related_name,
            phone: u.phone || "",
            must_change_password: Boolean(u.must_change_password),
            last_login: u.last_login,
          }));
        return jsonResp({ businesses: scoped }, 200, request, env);
      }

      const teacherBizMatch = path.match(/^\/api\/v1\/teacher\/businesses\/(\d+)$/);
      if (teacherBizMatch && method === "PUT") {
        if (user.role !== "OGRETMEN" && !isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const targetId = Number(teacherBizMatch[1]);
        const targetU = await env.DB.prepare("SELECT * FROM users WHERE id=? AND school_id=? AND role='ISLETME' AND is_active=1")
          .bind(targetId, school.id).first();
        if (!targetU) return jsonResp({ detail: "İşletme hesabı bulunamadı." }, 404, request, env);

        if (!isAdmin) {
          const allRecs = (await env.DB.prepare(
            "SELECT DISTINCT business_name, teacher_name FROM receipt_records WHERE school_id=? AND business_name!=''"
          ).bind(school.id).all()).results || [];
          const myKey = trNormKey(user.related_name || user.full_name);
          const targetBizKey = trNormKey(targetU.related_name || targetU.full_name);
          const owns = allRecs.some((r) => trNormKey(r.teacher_name) === myKey && trNormKey(r.business_name) === targetBizKey);
          if (!owns) {
            return jsonResp({ detail: "Yetkisiz: Sadece kendi sorumlu olduğunuz işletmelerin kullanıcı adı ve şifresini güncelleyebilirsiniz." }, 403, request, env);
          }
        }

        const b = await request.json();
        const nextUsername = b.username !== undefined ? String(b.username).trim() : targetU.username;
        if (!nextUsername || nextUsername.length < 2) {
          return jsonResp({ detail: "Kullanıcı adı en az 2 karakter olmalıdır." }, 400, request, env);
        }
        if (nextUsername.toLowerCase() !== targetU.username.toLowerCase()) {
          const dup = await env.DB.prepare("SELECT id FROM users WHERE school_id=? AND LOWER(username)=LOWER(?) AND id!=?")
            .bind(school.id, nextUsername, targetId).first();
          if (dup) return jsonResp({ detail: "Bu kullanıcı adı başka bir hesapta kullanılıyor." }, 409, request, env);
        }

        let nextHash = targetU.password_hash;
        let nextMust = targetU.must_change_password ? 1 : 0;
        let pwdChanged = false;
        if (b.password && String(b.password).trim()) {
          const pStr = String(b.password).trim();
          if (pStr.length < 4) return jsonResp({ detail: "Şifre en az 4 karakter olmalıdır." }, 400, request, env);
          nextHash = await hashPassword(pStr);
          nextMust = b.must_change_password === false ? 0 : 1;
          pwdChanged = true;
        } else if (typeof b.must_change_password === "boolean") {
          nextMust = b.must_change_password ? 1 : 0;
        }

        await env.DB.prepare("UPDATE users SET username=?, password_hash=?, must_change_password=? WHERE id=? AND school_id=?")
          .bind(nextUsername, nextHash, nextMust, targetId, school.id).run();

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'TEACHER_UPDATE_BIZ_AUTH', ?)")
          .bind(school.id, user.full_name, user.role, `${targetU.full_name} işletmesinin giriş bilgileri güncellendi (kullanıcı adı: ${nextUsername}${pwdChanged ? ", şifre yenilendi" : ""}).`).run();

        return jsonResp({
          status: "ok",
          user: {
            id: targetId,
            username: nextUsername,
            full_name: targetU.full_name,
            must_change_password: Boolean(nextMust),
          },
        }, 200, request, env);
      }

      // ----- ADMIN: COORDINATOR SYNC & BUSINESS-TEACHER MANAGEMENT -----
      if (path === "/api/v1/admin/business-assignments" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const reqPid = url.searchParams.get("period_id");
        const targetPeriod = (reqPid && /^\d+$/.test(reqPid))
          ? (periods.find((p) => p.id === Number(reqPid)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;

        const recs = (await env.DB.prepare(
          "SELECT id, business_name, student_name, month, expected_amount, teacher_name, business_phone, status FROM receipt_records WHERE school_id=? AND period_id=? ORDER BY business_name ASC, student_name ASC"
        ).bind(school.id, targetPid).all()).results || [];

        const tUsers = (await env.DB.prepare(
          "SELECT full_name, related_name FROM users WHERE school_id=? AND role='OGRETMEN' AND is_active=1"
        ).bind(school.id).all()).results || [];
        const histTeachers = (await env.DB.prepare(
          "SELECT DISTINCT teacher_name FROM receipt_records WHERE school_id=? AND teacher_name!=''"
        ).bind(school.id).all()).results || [];

        const teacherMap = new Map();
        for (const tu of tUsers) {
          const nm = (tu.related_name || tu.full_name || "").trim();
          if (nm) teacherMap.set(trNormKey(nm), nm);
        }
        for (const ht of histTeachers) {
          const nm = (ht.teacher_name || "").trim();
          if (nm && !teacherMap.has(trNormKey(nm))) teacherMap.set(trNormKey(nm), nm);
        }

        const bizMap = new Map();
        for (const r of recs) {
          const bk = trNormKey(r.business_name);
          if (!bizMap.has(bk)) {
            bizMap.set(bk, {
              business_name: r.business_name,
              business_phone: r.business_phone || "",
              teachersSet: new Set(),
              students: [],
            });
          }
          const g = bizMap.get(bk);
          if (!g.business_phone && r.business_phone) g.business_phone = r.business_phone;
          if (r.teacher_name) g.teachersSet.add(r.teacher_name);
          g.students.push({
            id: r.id,
            student_name: r.student_name,
            month: r.month,
            expected_amount: Number(r.expected_amount || 0),
            teacher_name: r.teacher_name || "",
            status: r.status,
          });
        }

        const businesses = Array.from(bizMap.values())
          .map((g) => {
            const tList = Array.from(g.teachersSet);
            const hasUnassigned = g.students.some((s) => !s.teacher_name);
            return {
              business_name: g.business_name,
              business_phone: g.business_phone,
              teacher_name: tList.length === 1 && !hasUnassigned ? tList[0] : (tList[0] || ""),
              mixed_teachers: tList.length > 1 || (tList.length >= 1 && hasUnassigned),
              unassigned: !tList.length || hasUnassigned,
              student_count: g.students.length,
              students: g.students,
            };
          })
          .sort((a, b) => {
            if (a.unassigned !== b.unassigned) return a.unassigned ? -1 : 1;
            return a.business_name.localeCompare(b.business_name, "tr");
          });

        return jsonResp({
          period_id: targetPid,
          period_name: targetPeriod?.name || "",
          teachers: Array.from(teacherMap.values()).sort((a, b) => a.localeCompare(b, "tr")),
          unassigned_count: businesses.filter((b) => b.unassigned).length,
          businesses,
        }, 200, request, env);
      }

      if (path === "/api/v1/admin/sync-coordinators" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const mappings = b.mappings || [];
        const fallbackPrev = b.fallback_previous_period !== false;
        const autoCreateTeachers = b.auto_create_teachers !== false;

        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPeriod = (b.period_id && /^\d+$/.test(String(b.period_id)))
          ? (periods.find((p) => p.id === Number(b.period_id)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;

        // Canonicalize teacher names against existing OGRETMEN users so Turkish case matches cleanly!
        const allUsers = (await env.DB.prepare(
          "SELECT id, username, full_name, related_name, role, phone FROM users WHERE school_id=?"
        ).bind(school.id).all()).results || [];
        const existingTeacherCanon = new Map();
        const existingBizUsers = new Map();
        const existingUsernames = new Set(allUsers.map((u) => u.username.toLowerCase()));
        for (const u of allUsers) {
          if (u.role === "OGRETMEN") existingTeacherCanon.set(trNormKey(u.related_name || u.full_name), u.related_name || u.full_name);
          if (u.role === "ISLETME") existingBizUsers.set(trNormKey(u.related_name || u.full_name), u);
        }
        const canonTeacher = (raw) => {
          const clean = String(raw || "").trim();
          if (!clean) return "";
          return existingTeacherCanon.get(trNormKey(clean)) || clean;
        };

        // Priority 1 maps from uploaded e-MESEM Coordinator Table
        const tblStuBiz = new Map();
        const tblBiz = new Map();
        const tblPhone = new Map();
        const newTeachersFound = new Map();
        for (const m of mappings) {
          const bk = trNormKey(m.business_name);
          const sk = `${bk}|${trNormKey(m.student_name)}`;
          const tch = canonTeacher(m.teacher_name);
          const ph = String(m.business_phone || "").trim();
          if (bk && tch) {
            if (m.student_name && !tblStuBiz.has(sk)) tblStuBiz.set(sk, tch);
            if (!tblBiz.has(bk)) tblBiz.set(bk, tch);
            if (!existingTeacherCanon.has(trNormKey(tch))) newTeachersFound.set(trNormKey(tch), tch);
          }
          if (bk && ph && !tblPhone.has(bk)) tblPhone.set(bk, ph);
        }

        // Priority 2 maps from previous periods
        const prevStuBiz = new Map();
        const prevBiz = new Map();
        const prevPhone = new Map();
        if (fallbackPrev) {
          const hist = (await env.DB.prepare(
            "SELECT business_name, student_name, teacher_name, business_phone FROM receipt_records WHERE school_id=? AND period_id!=? AND (teacher_name!='' OR business_phone!='') ORDER BY id DESC"
          ).bind(school.id, targetPid).all()).results || [];
          for (const h of hist) {
            const bk = trNormKey(h.business_name);
            const sk = `${bk}|${trNormKey(h.student_name)}`;
            if (h.teacher_name) {
              const tch = canonTeacher(h.teacher_name);
              if (!prevStuBiz.has(sk)) prevStuBiz.set(sk, tch);
              if (!prevBiz.has(bk)) prevBiz.set(bk, tch);
            }
            if (h.business_phone && !prevPhone.has(bk)) prevPhone.set(bk, h.business_phone);
          }
        }

        const targetRecs = (await env.DB.prepare(
          "SELECT id, business_name, student_name, teacher_name, business_phone FROM receipt_records WHERE school_id=? AND period_id=?"
        ).bind(school.id, targetPid).all()).results || [];

        let matchedFromTable = 0, matchedFromPrev = 0, unmatchedCount = 0, updatedPhones = 0;
        const unmatchedBizSet = new Set();
        const stmts = [];

        for (const r of targetRecs) {
          const bk = trNormKey(r.business_name);
          const sk = `${bk}|${trNormKey(r.student_name)}`;

          let nextTeacher = tblStuBiz.get(sk) || tblBiz.get(bk) || "";
          if (nextTeacher) {
            matchedFromTable++;
          } else if (fallbackPrev) {
            nextTeacher = prevStuBiz.get(sk) || prevBiz.get(bk) || "";
            if (nextTeacher) matchedFromPrev++;
          }
          if (!nextTeacher && r.teacher_name) {
            nextTeacher = canonTeacher(r.teacher_name);
          }
          if (!nextTeacher) {
            unmatchedCount++;
            unmatchedBizSet.add(r.business_name);
          }

          const nextPhone = tblPhone.get(bk) || r.business_phone || prevPhone.get(bk) || "";
          if (nextPhone && nextPhone !== (r.business_phone || "")) updatedPhones++;

          if (nextTeacher !== (r.teacher_name || "") || nextPhone !== (r.business_phone || "")) {
            stmts.push(
              env.DB.prepare("UPDATE receipt_records SET teacher_name=?, business_phone=?, updated_at=datetime('now') WHERE id=?")
                .bind(nextTeacher, nextPhone, r.id)
            );
          }
        }

        // Also update ISLETME users' phone numbers from İşyeri Tel so WhatsApp works directly!
        for (const [bk, ph] of tblPhone.entries()) {
          const bu = existingBizUsers.get(bk);
          if (bu && ph && bu.phone !== ph) {
            stmts.push(env.DB.prepare("UPDATE users SET phone=? WHERE id=?").bind(ph, bu.id));
          }
        }

        for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

        // Auto-create missing OGRETMEN user accounts for newly seen coordinator teachers
        let createdTeachers = 0;
        if (autoCreateTeachers && newTeachersFound.size > 0) {
          const defHash = await hashPassword("123456");
          const tStmts = [];
          for (const [, tName] of newTeachersFound.entries()) {
            let uname = slugUsername(tName);
            let idx = 2;
            while (existingUsernames.has(uname)) uname = `${slugUsername(tName).slice(0, 24)}${idx++}`;
            existingUsernames.add(uname);
            tStmts.push(
              env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, 'OGRETMEN', 1)")
                .bind(school.id, uname, defHash, tName, tName)
            );
            createdTeachers++;
          }
          for (let i = 0; i < tStmts.length; i += 40) await env.DB.batch(tStmts.slice(i, i + 40));
        }

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'SYNC_COORDINATORS', ?)")
          .bind(school.id, user.full_name, user.role, `Koordinatör eşleştirme (${targetPeriod?.name || ""}): Tablodan ${matchedFromTable}, Geçmişten ${matchedFromPrev}, Atanmamış ${unmatchedCount}`).run();

        return jsonResp({
          status: "ok",
          period_name: targetPeriod?.name || "",
          total_records: targetRecs.length,
          matched_from_table: matchedFromTable,
          matched_from_previous: matchedFromPrev,
          unmatched_count: unmatchedCount,
          unmatched_businesses: [...unmatchedBizSet],
          updated_phones: updatedPhones,
          created_teachers: createdTeachers,
        }, 200, request, env);
      }

      if (path === "/api/v1/admin/assign-business-teacher" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPid = b.period_id && /^\d+$/.test(String(b.period_id)) ? Number(b.period_id) : activePeriod?.id;
        const teacherName = String(b.teacher_name || "").trim();
        const businessPhone = b.business_phone !== undefined ? String(b.business_phone).trim() : null;
        const newBizName = b.new_business_name !== undefined ? String(b.new_business_name).trim() : null;

        // Ensure teacher user exists if requested and teacherName non-empty
        let createdTeacher = false;
        if (teacherName && b.auto_create_teacher !== false) {
          const tUsers = (await env.DB.prepare("SELECT id, username, full_name, related_name FROM users WHERE school_id=? AND role='OGRETMEN'").bind(school.id).all()).results || [];
          const hasT = tUsers.some((u) => trNormKey(u.related_name || u.full_name) === trNormKey(teacherName));
          if (!hasT) {
            const allU = (await env.DB.prepare("SELECT username FROM users WHERE school_id=?").bind(school.id).all()).results || [];
            const exU = new Set(allU.map((u) => u.username.toLowerCase()));
            let uname = slugUsername(teacherName);
            let idx = 2;
            while (exU.has(uname)) uname = `${slugUsername(teacherName).slice(0, 24)}${idx++}`;
            const defHash = await hashPassword("123456");
            await env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, 'OGRETMEN', 1)")
              .bind(school.id, uname, defHash, teacherName, teacherName).run();
            createdTeacher = true;
          }
        }

        let updatedCount = 0;
        if (b.record_id) {
          const rec = await env.DB.prepare("SELECT * FROM receipt_records WHERE id=? AND school_id=?").bind(Number(b.record_id), school.id).first();
          if (!rec) return jsonResp({ detail: "Kayıt bulunamadı." }, 404, request, env);
          await env.DB.prepare("UPDATE receipt_records SET teacher_name=?, business_name=?, business_phone=?, updated_at=datetime('now') WHERE id=?")
            .bind(teacherName, newBizName || rec.business_name, businessPhone !== null ? businessPhone : rec.business_phone, rec.id).run();
          updatedCount = 1;
        } else {
          const oldBiz = String(b.business_name || "").trim();
          if (!oldBiz) return jsonResp({ detail: "İşletme adı gerekli." }, 400, request, env);
          const recs = (await env.DB.prepare("SELECT id, business_name, business_phone FROM receipt_records WHERE school_id=? AND period_id=?").bind(school.id, targetPid).all()).results || [];
          const matched = recs.filter((r) => trNormKey(r.business_name) === trNormKey(oldBiz));
          const stmts = matched.map((r) =>
            env.DB.prepare("UPDATE receipt_records SET teacher_name=?, business_name=?, business_phone=?, updated_at=datetime('now') WHERE id=?")
              .bind(teacherName, newBizName || r.business_name, businessPhone !== null ? businessPhone : r.business_phone, r.id)
          );
          for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
          updatedCount = stmts.length;

          // Update ISLETME user's phone or renamed name if present
          const bizUsers = (await env.DB.prepare("SELECT id, full_name, related_name, phone FROM users WHERE school_id=? AND role='ISLETME'").bind(school.id).all()).results || [];
          const bu = bizUsers.find((u) => trNormKey(u.related_name || u.full_name) === trNormKey(oldBiz));
          if (bu) {
            const finalName = newBizName || bu.related_name;
            const finalPhone = businessPhone !== null ? businessPhone : bu.phone;
            await env.DB.prepare("UPDATE users SET full_name=?, related_name=?, phone=? WHERE id=?").bind(finalName, finalName, finalPhone, bu.id).run();
          }
        }

        return jsonResp({ status: "ok", updated_count: updatedCount, created_teacher: createdTeacher }, 200, request, env);
      }

      // ----- ADMIN: PARENT & BUSINESS APPROVAL MISSING SYNC -----
      if (path === "/api/v1/admin/approvals" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const reqPid = url.searchParams.get("period_id");
        const targetPeriod = (reqPid && /^\d+$/.test(reqPid))
          ? (periods.find((p) => p.id === Number(reqPid)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;
        const flagged = (await env.DB.prepare(
          "SELECT id, student_name, business_name, teacher_name, month, expected_amount, parent_approval_missing, business_approval_missing, is_approval_only FROM receipt_records WHERE school_id=? AND period_id=? AND (parent_approval_missing=1 OR business_approval_missing=1) ORDER BY student_name ASC"
        ).bind(school.id, targetPid).all()).results || [];
        return jsonResp({
          period_id: targetPid,
          period_name: targetPeriod?.name || "",
          items: flagged.map((r) => ({
            ...r,
            expected_amount: Number(r.expected_amount || 0),
            parent_approval_missing: Boolean(r.parent_approval_missing),
            business_approval_missing: Boolean(r.business_approval_missing),
            is_approval_only: Boolean(r.is_approval_only),
          })),
        }, 200, request, env);
      }

      if (path === "/api/v1/admin/approvals/clear-all" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json().catch(() => ({}));
        const kind = String(b.kind || "parent"); // parent | business | all
        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPeriod = (b.period_id && /^\d+$/.test(String(b.period_id)))
          ? (periods.find((p) => p.id === Number(b.period_id)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;

        const targetRecs = (await env.DB.prepare(
          "SELECT id, expected_amount, parent_approval_missing, business_approval_missing, is_approval_only FROM receipt_records WHERE school_id=? AND period_id=? AND (parent_approval_missing=1 OR business_approval_missing=1 OR is_approval_only=1)"
        ).bind(school.id, targetPid).all()).results || [];
        const filesRes = (await env.DB.prepare("SELECT DISTINCT record_id FROM receipt_files WHERE school_id=?").bind(school.id).all()).results || [];
        const hasFilesSet = new Set(filesRes.map((f) => Number(f.record_id)));

        const stmts = [];
        let clearedFlags = 0;
        let removedPlaceholders = 0;
        for (const r of targetRecs) {
          const nextP = (kind === "parent" || kind === "all") ? 0 : Number(r.parent_approval_missing || 0);
          const nextB = (kind === "business" || kind === "all") ? 0 : Number(r.business_approval_missing || 0);
          if (Number(r.is_approval_only || 0) === 1 && nextP === 0 && nextB === 0 && Number(r.expected_amount || 0) <= 0 && !hasFilesSet.has(Number(r.id))) {
            stmts.push(env.DB.prepare("DELETE FROM receipt_records WHERE id=?").bind(r.id));
            removedPlaceholders++;
          } else if (nextP !== Number(r.parent_approval_missing || 0) || nextB !== Number(r.business_approval_missing || 0)) {
            stmts.push(env.DB.prepare("UPDATE receipt_records SET parent_approval_missing=?, business_approval_missing=?, updated_at=datetime('now') WHERE id=?").bind(nextP, nextB, r.id));
            clearedFlags++;
          }
        }
        for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'CLEAR_APPROVALS', ?)")
          .bind(school.id, user.full_name, user.role, `${kind === "business" ? "Usta öğretici" : kind === "all" ? "Tüm" : "Veli"} onay eksik kayıtları geri alındı (${clearedFlags} işaret temizlendi, ${removedPlaceholders} eklenen satır silindi).`).run();

        return jsonResp({ status: "ok", kind, cleared_flags: clearedFlags, removed_placeholders: removedPlaceholders }, 200, request, env);
      }

      if (path === "/api/v1/admin/sync-approvals" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const kind = String(b.kind || "parent"); // "parent" | "business"
        const col = kind === "business" ? "business_approval_missing" : "parent_approval_missing";
        const clearOthers = Boolean(b.clear_others);
        const createMissing = b.create_missing !== false; // default true: add non-payroll approval-missing students into this period!
        const autoCreateAccounts = b.auto_create_accounts !== false;
        const entries = Array.isArray(b.entries) ? b.entries : [];

        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPeriod = (b.period_id && /^\d+$/.test(String(b.period_id)))
          ? (periods.find((p) => p.id === Number(b.period_id)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;
        const defaultMonth = String(b.month_label || targetPeriod?.month_label || school.active_month || "Aralık").trim();

        const targetRecs = (await env.DB.prepare(
          "SELECT id, student_name, business_name, teacher_name, expected_amount, parent_approval_missing, business_approval_missing, is_approval_only FROM receipt_records WHERE school_id=? AND period_id=?"
        ).bind(school.id, targetPid).all()).results || [];

        // Canonical teacher names & business phone / teacher fallback history
        const allUsers = (await env.DB.prepare("SELECT id, username, full_name, related_name, role FROM users WHERE school_id=?").bind(school.id).all()).results || [];
        const teacherCanonMap = new Map();
        const exUnames = new Set();
        const exBizRel = new Set();
        const exTchRel = new Set();
        for (const u of allUsers) {
          exUnames.add(u.username.toLowerCase());
          const rk = trNormKey(u.related_name || u.full_name);
          if (u.role === "OGRETMEN") {
            exTchRel.add(rk);
            if (!teacherCanonMap.has(rk)) teacherCanonMap.set(rk, (u.related_name || u.full_name).trim());
          } else if (u.role === "ISLETME") {
            exBizRel.add(rk);
          }
        }

        const hist = (await env.DB.prepare(
          "SELECT business_name, teacher_name, business_phone FROM receipt_records WHERE school_id=? AND (teacher_name!='' OR business_phone!='') ORDER BY id DESC"
        ).bind(school.id).all()).results || [];
        const bizTeacherHist = new Map();
        const bizPhoneHist = new Map();
        for (const h of hist) {
          const bk = trNormKey(h.business_name);
          if (h.teacher_name && !bizTeacherHist.has(bk)) bizTeacherHist.set(bk, teacherCanonMap.get(trNormKey(h.teacher_name)) || h.teacher_name.trim());
          if (h.business_phone && !bizPhoneHist.has(bk)) bizPhoneHist.set(bk, h.business_phone.trim());
        }

        const matchedRecIds = new Set();
        const unmatchedNames = [];
        const toInsert = [];
        const insertedKeys = new Set();
        const newBizNames = new Set();
        const newTchNames = new Set();

        for (const item of entries) {
          const rawStu = String(typeof item === "string" ? item : item.student_name || "").replace(/\s+/g, " ").trim();
          const rawBiz = String(typeof item === "object" ? item.business_name || "" : "").replace(/\s+/g, " ").trim();
          const rawTch = String(typeof item === "object" ? item.teacher_name || "" : "").replace(/\s+/g, " ").trim();
          const sNorm = trNormKey(rawStu);
          const bNorm = trNormKey(rawBiz);
          if (!sNorm) continue;

          const hits = targetRecs.filter((r) => {
            if (trNormKey(r.student_name) !== sNorm) return false;
            if (bNorm && trNormKey(r.business_name) !== bNorm) return false;
            return true;
          });

          if (hits.length > 0) {
            for (const h of hits) matchedRecIds.add(h.id);
          } else if (createMissing && rawBiz) {
            const insKey = `${bNorm}|${sNorm}`;
            if (insertedKeys.has(insKey)) continue;
            insertedKeys.add(insKey);
            const resolvedTeacher = (rawTch ? (teacherCanonMap.get(trNormKey(rawTch)) || rawTch) : "") || bizTeacherHist.get(bNorm) || "";
            const resolvedPhone = bizPhoneHist.get(bNorm) || "";
            toInsert.push({
              business_name: rawBiz,
              student_name: rawStu,
              teacher_name: resolvedTeacher,
              business_phone: resolvedPhone,
            });
            newBizNames.add(rawBiz);
            if (resolvedTeacher) newTchNames.add(resolvedTeacher);
          } else {
            unmatchedNames.push(rawStu);
          }
        }

        const filesRes = clearOthers
          ? ((await env.DB.prepare("SELECT DISTINCT record_id FROM receipt_files WHERE school_id=?").bind(school.id).all()).results || [])
          : [];
        const hasFilesSet = new Set(filesRes.map((f) => Number(f.record_id)));

        const stmts = [];
        let clearedCount = 0;
        let removedPlaceholderCount = 0;

        for (const r of targetRecs) {
          const shouldFlag = matchedRecIds.has(r.id) ? 1 : (clearOthers ? 0 : Number(r[col] || 0));
          const otherCol = kind === "business" ? "parent_approval_missing" : "business_approval_missing";
          const otherVal = Number(r[otherCol] || 0);

          if (shouldFlag === 0 && Number(r[col] || 0) === 1 && Number(r.is_approval_only || 0) === 1 && otherVal === 0 && Number(r.expected_amount || 0) <= 0 && !hasFilesSet.has(Number(r.id))) {
            stmts.push(env.DB.prepare("DELETE FROM receipt_records WHERE id=?").bind(r.id));
            removedPlaceholderCount++;
          } else if (shouldFlag !== Number(r[col] || 0)) {
            if (shouldFlag === 0) clearedCount++;
            stmts.push(env.DB.prepare(`UPDATE receipt_records SET ${col}=?, updated_at=datetime('now') WHERE id=?`).bind(shouldFlag, r.id));
          }
        }

        for (const ins of toInsert) {
          stmts.push(
            env.DB.prepare(
              `INSERT INTO receipt_records
               (school_id, period_id, business_name, student_name, month, expected_amount, teacher_name, business_phone, status, admin_note, external_id, parent_approval_missing, business_approval_missing, is_approval_only)
               VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'BEKLIYOR', '', 'APPROVAL_ONLY', ?, ?, 1)`
            ).bind(
              school.id,
              targetPid,
              ins.business_name,
              ins.student_name,
              defaultMonth,
              ins.teacher_name,
              ins.business_phone,
              kind === "parent" ? 1 : 0,
              kind === "business" ? 1 : 0
            )
          );
        }

        for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

        // Auto-create login accounts for brand-new businesses/teachers from approval list so they can log in immediately
        let createdUsers = 0;
        if (autoCreateAccounts && (newBizNames.size > 0 || newTchNames.size > 0)) {
          const defHash = await hashPassword("123456");
          const uStmts = [];
          for (const bName of newBizNames) {
            const bk = trNormKey(bName);
            if (exBizRel.has(bk)) continue;
            let uname = slugUsername(bName), idx = 2;
            while (exUnames.has(uname)) uname = `${slugUsername(bName).slice(0, 24)}${idx++}`;
            exUnames.add(uname);
            exBizRel.add(bk);
            uStmts.push(
              env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, 'ISLETME', 1)")
                .bind(school.id, uname, defHash, bName, bName)
            );
            createdUsers++;
          }
          for (const tName of newTchNames) {
            const tk = trNormKey(tName);
            if (exTchRel.has(tk)) continue;
            let uname = slugUsername(tName), idx = 2;
            while (exUnames.has(uname)) uname = `${slugUsername(tName).slice(0, 24)}${idx++}`;
            exUnames.add(uname);
            exTchRel.add(tk);
            uStmts.push(
              env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, 'OGRETMEN', 1)")
                .bind(school.id, uname, defHash, tName, tName)
            );
            createdUsers++;
          }
          for (let i = 0; i < uStmts.length; i += 40) await env.DB.batch(uStmts.slice(i, i + 40));
        }

        await env.DB.prepare("INSERT INTO audit_logs (school_id, actor_name, actor_role, action, detail) VALUES (?, ?, ?, 'SYNC_APPROVALS', ?)")
          .bind(school.id, user.full_name, user.role, `${kind === "business" ? "Usta öğretici" : "Veli"} onayı eksik listesi güncellendi: ${matchedRecIds.size} mevcut kayıt işaretlendi, ${toInsert.length} yeni öğrenci döneme eklendi${clearedCount ? `, ${clearedCount} temizlendi` : ""}${removedPlaceholderCount ? `, ${removedPlaceholderCount} onaylanan satır kaldırıldı` : ""}.`).run();

        return jsonResp({
          status: "ok",
          kind,
          matched_count: matchedRecIds.size,
          created_count: toInsert.length,
          cleared_count: clearedCount,
          removed_placeholder_count: removedPlaceholderCount,
          created_users: createdUsers,
          unmatched_names: unmatchedNames,
        }, 200, request, env);
      }

      // ----- ADMIN: SCHOOL, USERS, BULK JSON IMPORT -----
      if (path === "/api/v1/admin/verify-mgmt-pin" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json().catch(() => ({}));
        const expectedPin = String(school.mgmt_pin || "1907").trim();
        if (String(b.pin || "").trim() !== expectedPin) {
          return jsonResp({ detail: "Yönetim şifresi hatalı!" }, 403, request, env);
        }
        return jsonResp({ status: "ok", ok: true }, 200, request, env);
      }

      if (path === "/api/v1/admin/school" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        return jsonResp(serializeSchool(school), 200, request, env);
      }

      if (path === "/api/v1/admin/school" && method === "PUT") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        await env.DB.prepare(
          `UPDATE schools SET
            name = COALESCE(?, name),
            city = COALESCE(?, city),
            submission_open = COALESCE(?, submission_open),
            active_month = COALESCE(?, active_month),
            auto_approve_enabled = COALESCE(?, auto_approve_enabled),
            pay_day_start = COALESCE(?, pay_day_start),
            pay_day_end = COALESCE(?, pay_day_end),
            whatsapp_template = COALESCE(?, whatsapp_template),
            min_wage_net = COALESCE(?, min_wage_net),
            parent_approval_url = COALESCE(?, parent_approval_url),
            business_approval_url = COALESCE(?, business_approval_url),
            mgmt_pin = COALESCE(?, mgmt_pin)
           WHERE id=?`
        ).bind(
          b.name ?? null, b.city ?? null,
          typeof b.submission_open === "boolean" ? (b.submission_open ? 1 : 0) : null,
          b.active_month ?? null,
          typeof b.auto_approve_enabled === "boolean" ? (b.auto_approve_enabled ? 1 : 0) : null,
          b.pay_day_start ?? null, b.pay_day_end ?? null, b.whatsapp_template ?? null,
          b.min_wage_net !== undefined && !isNaN(Number(b.min_wage_net)) && Number(b.min_wage_net) > 0 ? Number(b.min_wage_net) : null,
          b.parent_approval_url !== undefined ? String(b.parent_approval_url).trim() : null,
          b.business_approval_url !== undefined ? String(b.business_approval_url).trim() : null,
          b.mgmt_pin && String(b.mgmt_pin).trim().length >= 4 ? String(b.mgmt_pin).trim() : null,
          school.id
        ).run();
        const updated = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(school.id).first();
        // When admin closes submissions (KAPALI), automatically refresh the Google Sheet in Drive!
        let sheetSynced = null;
        if (b.submission_open === false && updated.drive_connected) {
          try {
            sheetSynced = await syncSummarySheetToDrive(env, updated, "ALL");
          } catch {}
        }
        return jsonResp({ status: "ok", school: serializeSchool(updated), sheet_synced: sheetSynced }, 200, request, env);
      }

      if (path === "/api/v1/admin/users" && method === "GET") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const rows = (await env.DB.prepare("SELECT id, username, full_name, related_name, role, phone, is_active, must_change_password, last_login FROM users WHERE school_id=? ORDER BY role ASC, full_name ASC").bind(school.id).all()).results || [];
        return jsonResp({ users: rows.map((u) => ({ ...u, is_active: Boolean(u.is_active), must_change_password: Boolean(u.must_change_password) })) }, 200, request, env);
      }

      if (path === "/api/v1/admin/users" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const uname = String(b.username || "").trim();
        if (!uname) return jsonResp({ detail: "Kullanıcı adı zorunludur." }, 400, request, env);
        const dup = await env.DB.prepare("SELECT id FROM users WHERE school_id=? AND LOWER(username)=LOWER(?)").bind(school.id, uname).first();
        if (dup) return jsonResp({ detail: "Bu kullanıcı adı zaten mevcut." }, 409, request, env);
        const pwd = String(b.password || "123456").trim() || "123456";
        const mustChange = b.must_change_password === false ? 0 : 1;
        const ph = await hashPassword(pwd);
        const r = await env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, phone, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(school.id, uname, ph, String(b.full_name || uname).trim(), String(b.related_name || b.full_name || uname).trim(), b.role || "OGRETMEN", String(b.phone || "").trim(), mustChange).run();
        return jsonResp({ status: "ok", id: r.meta.last_row_id }, 200, request, env);
      }

      if (path === "/api/v1/admin/users/reset-all-passwords" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json().catch(() => ({}));
        const defPwd = String(b.password || "123456").trim() || "123456";
        const ph = await hashPassword(defPwd);
        const r = await env.DB.prepare(
          "UPDATE users SET password_hash=?, must_change_password=1 WHERE school_id=? AND id!=? AND role!='SUPER_ADMIN'"
        ).bind(ph, school.id, user.id).run();
        return jsonResp({ status: "ok", reset_count: Number(r.meta?.changes || 0), default_password: defPwd }, 200, request, env);
      }

      const resetUserMatch = path.match(/^\/api\/v1\/admin\/users\/(\d+)\/reset-password$/);
      if (resetUserMatch && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const targetId = Number(resetUserMatch[1]);
        const b = await request.json().catch(() => ({}));
        const defPwd = String(b.password || "123456").trim() || "123456";
        const ph = await hashPassword(defPwd);
        await env.DB.prepare("UPDATE users SET password_hash=?, must_change_password=1 WHERE id=? AND school_id=?")
          .bind(ph, targetId, school.id).run();
        return jsonResp({ status: "ok", default_password: defPwd }, 200, request, env);
      }

      const userIdMatch = path.match(/^\/api\/v1\/admin\/users\/(\d+)$/);
      if (userIdMatch && method === "PUT") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const targetId = Number(userIdMatch[1]);
        const existingU = await env.DB.prepare("SELECT * FROM users WHERE id=? AND school_id=?").bind(targetId, school.id).first();
        if (!existingU) return jsonResp({ detail: "Kullanıcı bulunamadı." }, 404, request, env);
        const b = await request.json();
        const nextUsername = b.username ? String(b.username).trim() : existingU.username;
        if (nextUsername.toLowerCase() !== existingU.username.toLowerCase()) {
          const dup = await env.DB.prepare("SELECT id FROM users WHERE school_id=? AND LOWER(username)=LOWER(?) AND id!=?").bind(school.id, nextUsername, targetId).first();
          if (dup) return jsonResp({ detail: "Bu kullanıcı adı başka bir hesapta kullanılıyor." }, 409, request, env);
        }
        const nextFull = b.full_name !== undefined ? String(b.full_name).trim() : existingU.full_name;
        const nextRel = b.related_name !== undefined ? String(b.related_name).trim() : existingU.related_name;
        const nextRole = b.role && existingU.role !== "SUPER_ADMIN" ? String(b.role) : existingU.role;
        const nextPhone = b.phone !== undefined ? String(b.phone).trim() : (existingU.phone || "");
        let nextHash = existingU.password_hash;
        let nextMust = existingU.must_change_password ? 1 : 0;
        if (b.password && String(b.password).trim()) {
          nextHash = await hashPassword(String(b.password).trim());
          nextMust = b.must_change_password === false ? 0 : 1;
        } else if (typeof b.must_change_password === "boolean") {
          nextMust = b.must_change_password ? 1 : 0;
        }
        await env.DB.prepare(
          "UPDATE users SET username=?, full_name=?, related_name=?, role=?, phone=?, password_hash=?, must_change_password=? WHERE id=? AND school_id=?"
        ).bind(nextUsername, nextFull, nextRel, nextRole, nextPhone, nextHash, nextMust, targetId, school.id).run();
        return jsonResp({ status: "ok" }, 200, request, env);
      }

      if (userIdMatch && method === "DELETE") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        if (Number(userIdMatch[1]) === user.id) return jsonResp({ detail: "Kendi hesabınızı silemezsiniz." }, 400, request, env);
        await env.DB.prepare("DELETE FROM users WHERE id=? AND school_id=? AND role!='SUPER_ADMIN'").bind(Number(userIdMatch[1]), school.id).run();
        return jsonResp({ status: "ok" }, 200, request, env);
      }

      if (path === "/api/v1/admin/users/auto-generate" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const col = b.target_role === "OGRETMEN" ? "teacher_name" : "business_name";
        const names = ((await env.DB.prepare(`SELECT DISTINCT ${col} as n FROM receipt_records WHERE school_id=? AND ${col}!=''`).bind(school.id).all()).results || []).map((r) => r.n.trim()).filter(Boolean);
        const existing = (await env.DB.prepare("SELECT username, related_name, role FROM users WHERE school_id=?").bind(school.id).all()).results || [];
        const exRel = new Set(existing.map((u) => `${u.role}|${u.related_name.toLowerCase()}`));
        const exU = new Set(existing.map((u) => u.username.toLowerCase()));
        const pwd = String(b.default_password || "123456").trim() || "123456";
        const ph = await hashPassword(pwd);
        const created = [];
        for (const name of names.sort()) {
          if (exRel.has(`${b.target_role}|${name.toLowerCase()}`)) continue;
          let base = slugUsername(name), uname = base, c = 2;
          while (exU.has(uname.toLowerCase())) { uname = `${base}${c++}`; }
          exU.add(uname.toLowerCase());
          await env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, ?, 1)")
            .bind(school.id, uname, ph, name, name, b.target_role).run();
          created.push({ name, username: uname, password: pwd, role: b.target_role });
        }
        return jsonResp({ status: "ok", created_count: created.length, created }, 200, request, env);
      }

      // Browser-parsed Excel / e-MESEM HTML bulk smart delta import!
      if (path === "/api/v1/admin/import-rows" && method === "POST") {
        if (!isAdmin) return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const b = await request.json();
        const rows = b.records || [];
        const usersIn = b.users || [];
        let createdRecords = 0, updatedRecords = 0, unchangedRecords = 0, createdUsers = 0, autoMatchedTeachers = 0;

        if (b.min_wage_net && !isNaN(Number(b.min_wage_net)) && Number(b.min_wage_net) > 0) {
          await env.DB.prepare("UPDATE schools SET min_wage_net=? WHERE id=?").bind(Number(b.min_wage_net), school.id).run();
          school.min_wage_net = Number(b.min_wage_net);
        }

        const { periods, activePeriod } = await ensureSchoolPeriods(env, school);
        const targetPeriod = (b.period_id && /^\d+$/.test(String(b.period_id)))
          ? (periods.find((p) => p.id === Number(b.period_id)) || activePeriod)
          : activePeriod;
        const targetPid = targetPeriod?.id || null;

        // Build teacher auto-match maps from previous/existing school records (for e-MESEM lists without teacher column!)
        const stuBizTeacher = new Map();
        const bizTeacher = new Map();
        const bizPhoneMap = new Map();
        if (b.auto_match_teachers !== false) {
          const hist = (await env.DB.prepare(
            "SELECT business_name, student_name, teacher_name, business_phone FROM receipt_records WHERE school_id=? AND (teacher_name!='' OR business_phone!='') ORDER BY id DESC"
          ).bind(school.id).all()).results || [];
          for (const h of hist) {
            const bk = trNormKey(h.business_name);
            const sk = `${bk}|${trNormKey(h.student_name)}`;
            if (h.teacher_name) {
              if (!stuBizTeacher.has(sk)) stuBizTeacher.set(sk, h.teacher_name);
              if (!bizTeacher.has(bk)) bizTeacher.set(bk, h.teacher_name);
            }
            if (h.business_phone && !bizPhoneMap.has(bk)) bizPhoneMap.set(bk, h.business_phone);
          }
        }

        // Match duplicates ONLY within this period so retroactive months stay in this period & re-uploads optimize deltas!
        const existingRecs = (await env.DB.prepare(
          "SELECT id, business_name, student_name, month, expected_amount, teacher_name, status, admin_note, is_approval_only FROM receipt_records WHERE school_id=? AND period_id=?"
        ).bind(school.id, targetPid).all()).results || [];
        const idxMap = new Map(existingRecs.map((r) => [`${trNormKey(r.business_name)}|${trNormKey(r.student_name)}|${trNormKey(r.month)}`, r]));

        const stmts = [];
        const unmatchedBizSet = new Set();
        const importedBizNames = new Set();

        for (const r of rows) {
          if (!r.business_name || !r.student_name) continue;
          const m = r.month || targetPeriod?.month_label || school.active_month || "Genel";
          const bk = trNormKey(r.business_name);
          const key = `${bk}|${trNormKey(r.student_name)}|${trNormKey(m)}`;
          importedBizNames.add(r.business_name.trim());

          let teacherName = String(r.teacher_name || "").trim();
          if (!teacherName && b.auto_match_teachers !== false) {
            teacherName = stuBizTeacher.get(`${bk}|${trNormKey(r.student_name)}`) || bizTeacher.get(bk) || "";
            if (teacherName) autoMatchedTeachers++;
            else unmatchedBizSet.add(r.business_name.trim());
          }
          const bizPhone = String(r.business_phone || "").trim() || bizPhoneMap.get(bk) || "";
          const amt = Number(r.expected_amount || 0);

          const ex = idxMap.get(key);
          if (ex && ex.id) {
            const finalTeacher = teacherName || ex.teacher_name || "";
            const amtChanged = Math.abs(Number(ex.expected_amount || 0) - amt) >= 0.01;
            const tchChanged = finalTeacher !== (ex.teacher_name || "");
            const stChanged = Boolean(b.overwrite_status) && (r.status || "BEKLIYOR") !== ex.status;

            const wasApprOnly = Number(ex.is_approval_only || 0) === 1;
            if (amtChanged || tchChanged || stChanged || (wasApprOnly && amt > 0)) {
              if (b.overwrite_status) {
                stmts.push(
                  env.DB.prepare("UPDATE receipt_records SET expected_amount=?, teacher_name=?, status=?, admin_note=?, is_approval_only=0, parent_approval_missing=CASE WHEN ?>0 THEN 0 ELSE parent_approval_missing END, updated_at=datetime('now') WHERE id=?")
                    .bind(amt, finalTeacher, r.status || "BEKLIYOR", r.admin_note || "", amt, ex.id)
                );
              } else {
                // Preserve existing status (ONAYLANDI/KONTROL/EKSIK/RET) and uploaded files!
                // If this row was previously an approval-only placeholder and now has a real payroll amount, promote it automatically!
                stmts.push(
                  env.DB.prepare("UPDATE receipt_records SET expected_amount=?, teacher_name=?, is_approval_only=CASE WHEN ?>0 THEN 0 ELSE is_approval_only END, parent_approval_missing=CASE WHEN ? AND ?>0 THEN 0 ELSE parent_approval_missing END, updated_at=datetime('now') WHERE id=?")
                    .bind(amt, finalTeacher, amt, wasApprOnly ? 1 : 0, amt, ex.id)
                );
              }
              updatedRecords++;
            } else {
              unchangedRecords++;
            }
          } else {
            stmts.push(
              env.DB.prepare(
                "INSERT INTO receipt_records (school_id, period_id, business_name, student_name, month, expected_amount, teacher_name, business_phone, status, admin_note, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
              ).bind(school.id, targetPid, r.business_name.trim(), r.student_name.trim(), m, amt, teacherName, bizPhone, r.status || "BEKLIYOR", r.admin_note || "", r.external_id || "")
            );
            idxMap.set(key, { id: 0 });
            createdRecords++;
          }
        }
        for (let i = 0; i < stmts.length; i += 50) {
          await env.DB.batch(stmts.slice(i, i + 50));
        }

        // If this period was in late_collection_mode and the admin just uploaded the period's own new month payroll, turn off late mode automatically!
        if (targetPeriod && Boolean(targetPeriod.late_collection_mode) && targetPeriod.month_label) {
          const hasOwnMonth = rows.some((r) => trNormKey(r.month || targetPeriod.month_label) === trNormKey(targetPeriod.month_label));
          if (hasOwnMonth && (createdRecords > 0 || updatedRecords > 0)) {
            await env.DB.prepare("UPDATE periods SET late_collection_mode=0 WHERE id=?").bind(targetPeriod.id).run();
          }
        }

        // Optional: automatically carry over unpaid/unapproved retroactive receipts from previous period!
        let carryOverRes = { carried_count: 0, source_period_name: "" };
        if (b.carry_over_unpaid) {
          carryOverRes = await carryOverUnpaidFromPreviousPeriod(env, school.id, targetPid, b.source_period_id || null);
        }

        // Optional: auto-create missing ISLETME accounts for brand-new businesses in e-MESEM import
        if (b.auto_create_businesses && importedBizNames.size > 0) {
          const exUAll = (await env.DB.prepare("SELECT username, related_name, role FROM users WHERE school_id=?").bind(school.id).all()).results || [];
          const exUnames = new Set(exUAll.map((x) => x.username.toLowerCase()));
          const exBizRel = new Set(exUAll.filter((x) => x.role === "ISLETME").map((x) => trNormKey(x.related_name)));
          const defHash = await hashPassword("123456");
          const bStmts = [];
          for (const bName of importedBizNames) {
            if (exBizRel.has(trNormKey(bName))) continue;
            let uname = slugUsername(bName);
            let idx = 2;
            while (exUnames.has(uname)) uname = `${slugUsername(bName).slice(0, 24)}${idx++}`;
            exUnames.add(uname);
            exBizRel.add(trNormKey(bName));
            bStmts.push(
              env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, 'ISLETME', 1)")
                .bind(school.id, uname, defHash, bName, bName)
            );
            createdUsers++;
          }
          for (let i = 0; i < bStmts.length; i += 40) await env.DB.batch(bStmts.slice(i, i + 40));
        }

        if (usersIn.length) {
          const exU = new Set(((await env.DB.prepare("SELECT LOWER(username) as u FROM users WHERE school_id=?").bind(school.id).all()).results || []).map((x) => x.u));
          const useDefPwd = b.use_default_password !== false;
          const forceChange = b.force_password_change === false ? 0 : 1;
          const defHash = useDefPwd ? await hashPassword("123456") : null;
          const uStmts = [];
          for (const u of usersIn) {
            if (!u.username || exU.has(u.username.toLowerCase())) continue;
            const ph = useDefPwd ? defHash : await hashPassword(String(u.password || "123456"));
            uStmts.push(
              env.DB.prepare("INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .bind(school.id, u.username, ph, u.full_name || u.username, u.related_name || u.full_name || u.username, u.role || "OGRETMEN", forceChange)
            );
            exU.add(u.username.toLowerCase());
            createdUsers++;
          }
          for (let i = 0; i < uStmts.length; i += 25) {
            await env.DB.batch(uStmts.slice(i, i + 25));
          }
        }

        let notifiedCount = 0;
        if (b.notify_all && (createdRecords > 0 || updatedRecords > 0)) {
          const bRes = await broadcastSchoolNotification(
            env,
            school.id,
            "ALL",
            `📢 Yeni Dekont Listesi Yayınlandı${targetPeriod ? ` (${targetPeriod.name})` : ""}`,
            `${school.name} için dekont listesi güncellendi (${createdRecords} yeni kayıt). Lütfen öğrencilerinizi kontrol edip dekontları yükleyiniz.`,
            "info",
            "ALL",
            targetPid
          );
          notifiedCount = bRes.count;
        }

        return jsonResp({
          status: "ok",
          period_id: targetPid,
          period_name: targetPeriod?.name || "",
          created_records: createdRecords,
          updated_records: updatedRecords,
          unchanged_records: unchangedRecords,
          created_users: createdUsers,
          auto_matched_teachers: autoMatchedTeachers,
          unmatched_businesses: [...unmatchedBizSet],
          carried_over_count: carryOverRes.carried_count || 0,
          carried_over_source: carryOverRes.source_period_name || "",
          notified_count: notifiedCount,
          school: serializeSchool(school),
        }, 200, request, env);
      }

      if (path === "/api/v1/admin/schools" && method === "GET") {
        if (user.role !== "SUPER_ADMIN") return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const rows = (await env.DB.prepare(
          "SELECT s.*, (SELECT COUNT(*) FROM receipt_records r WHERE r.school_id=s.id) as records_count, (SELECT COUNT(*) FROM users u WHERE u.school_id=s.id) as users_count FROM schools s ORDER BY s.created_at DESC"
        ).all()).results || [];
        return jsonResp({ schools: rows.map((s) => ({ ...serializeSchool(s), records_count: s.records_count, users_count: s.users_count })) }, 200, request, env);
      }

      const bootSchoolMatch = path.match(/^\/api\/v1\/admin\/schools\/(\d+)\/bootstrap-reset$/);
      if (bootSchoolMatch && method === "POST") {
        if (user.role !== "SUPER_ADMIN") return jsonResp({ detail: "Yetkisiz" }, 403, request, env);
        const targetSchoolId = Number(bootSchoolMatch[1]);
        const targetSchool = await env.DB.prepare("SELECT * FROM schools WHERE id=?").bind(targetSchoolId).first();
        if (!targetSchool) return jsonResp({ detail: "Okul bulunamadı." }, 404, request, env);
        const b = await request.json().catch(() => ({}));
        const defPwd = String(b.default_password || "123456").trim() || "123456";
        const defHash = await hashPassword(defPwd);
        const rReset = await env.DB.prepare(
          "UPDATE users SET password_hash=?, must_change_password=1 WHERE school_id=? AND role!='SUPER_ADMIN'"
        ).bind(defHash, targetSchoolId).run();

        let adminUsername = "";
        if (b.admin_username && b.admin_password) {
          adminUsername = String(b.admin_username).trim();
          const admHash = await hashPassword(String(b.admin_password).trim());
          const admFull = String(b.admin_full_name || "Okul İdaresi").trim();
          const exAdm = await env.DB.prepare("SELECT id FROM users WHERE school_id=? AND LOWER(username)=LOWER(?)").bind(targetSchoolId, adminUsername).first();
          if (exAdm) {
            await env.DB.prepare(
              "UPDATE users SET password_hash=?, full_name=?, role='IDARE', is_active=1, must_change_password=0 WHERE id=?"
            ).bind(admHash, admFull, exAdm.id).run();
          } else {
            await env.DB.prepare(
              "INSERT INTO users (school_id, username, password_hash, full_name, related_name, role, is_active, must_change_password) VALUES (?, ?, ?, ?, 'İdare', 'IDARE', 1, 0)"
            ).bind(targetSchoolId, adminUsername, admHash, admFull).run();
          }
        }
        const usersAfter = (await env.DB.prepare("SELECT id, username, full_name, role, must_change_password FROM users WHERE school_id=? ORDER BY id ASC").bind(targetSchoolId).all()).results || [];
        return jsonResp({ status: "ok", school_code: targetSchool.code, reset_count: Number(rReset.meta?.changes || 0), admin_username: adminUsername, users: usersAfter }, 200, request, env);
      }

      return jsonResp({ detail: "Uç nokta bulunamadı." }, 404, request, env);
    } catch (err) {
      return jsonResp({ detail: err?.message || "Sunucu hatası" }, 500, request, env);
    }
  },
};
