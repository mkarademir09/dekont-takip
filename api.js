// High-speed API client with JWT auth, blob caching, and background prefetching

const TOKEN_KEY = "dekont_pro_token";
const SCHOOL_KEY = "dekont_pro_school_code";

export function getApiBase() {
  return (window.DEKONT_API_BASE || "").replace(/\/+$/, "");
}

export function isCloudMode() {
  return Boolean(getApiBase());
}

export function apiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  return `${getApiBase()}${path}`;
}

const detailCache = new Map(); // recordId -> detail JSON
const blobCache = new Map();   // url -> objectURL

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getLastSchoolCode() {
  return localStorage.getItem(SCHOOL_KEY) || "";
}

export function setLastSchoolCode(code) {
  if (code) localStorage.setItem(SCHOOL_KEY, code.toUpperCase());
}

export function clearCaches() {
  detailCache.clear();
  for (const objUrl of blobCache.values()) {
    try { URL.revokeObjectURL(objUrl); } catch (_) {}
  }
  blobCache.clear();
}

export function invalidateRecordCache(recordId) {
  detailCache.delete(Number(recordId));
}

export async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = getToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(apiUrl(path), { ...options, headers });
  if (res.status === 401 && path !== "/api/v1/auth/login") {
    setToken("");
    clearCaches();
    window.dispatchEvent(new CustomEvent("dekont:unauthorized"));
  }
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || data.message || `Hata (${res.status})`);
    }
    return data;
  }
  if (!res.ok) {
    throw new Error(`Sunucu hatası (${res.status})`);
  }
  return res;
}

export async function getRecordDetailCached(recordId, forceRefresh = false) {
  const id = Number(recordId);
  if (!forceRefresh && detailCache.has(id)) {
    return detailCache.get(id);
  }
  const data = await apiFetch(`/api/v1/records/${id}`);
  detailCache.set(id, data);
  return data;
}

export async function fetchAuthorizedBlobUrl(url) {
  const fullUrl = apiUrl(url);
  if (blobCache.has(fullUrl)) {
    return blobCache.get(fullUrl);
  }
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(fullUrl, { headers });
  if (!res.ok) throw new Error("Dosya indirilemedi.");
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);

  // Keep memory footprint tidy (max 40 cached blobs)
  if (blobCache.size > 40) {
    const firstKey = blobCache.keys().next().value;
    const oldUrl = blobCache.get(firstKey);
    blobCache.delete(firstKey);
    try { URL.revokeObjectURL(oldUrl); } catch (_) {}
  }
  blobCache.set(fullUrl, objUrl);
  return objUrl;
}

// Silently prefetches the next record's metadata and first file so transitions are 0ms
export async function prefetchRecord(recordId) {
  if (!recordId) return;
  try {
    const detail = await getRecordDetailCached(recordId, false);
    const firstFile = detail.active_files?.[0] || detail.rejected_files?.[0];
    if (firstFile) {
      await fetchAuthorizedBlobUrl(`/api/v1/files/${firstFile.id}/content`);
    }
  } catch (_) {
    // Silent background prefetch
  }
}

export async function downloadFileWithAuth(url, fallbackName) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(apiUrl(url), { headers });
  if (!res.ok) {
    let msg = "Dosya indirilemedi.";
    try {
      const err = await res.json();
      msg = err.detail || msg;
    } catch (_) {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const disp = res.headers.get("content-disposition") || "";
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : fallbackName;
  const a = document.createElement("a");
  const objUrl = URL.createObjectURL(blob);
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
}
