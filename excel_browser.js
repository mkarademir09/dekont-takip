// Pure zero-dependency browser .xlsx reader (ZIP + XML via DecompressionStream) & CSV exporter
// Supports the exact 'Toplu LİSTE' and 'Ayarlar' sheets from Dekont Listesi-Yeni.xlsx!

import { parseTurkishAmount } from "./pdf_verify_browser.js";

function norm(s) {
  return String(s ?? "")
    .trim()
    .replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i")
    .toLowerCase()
    .replace(/\u0307/g, "")
    .replace(/ğ/g, "g").replace(/ü/g, "u")
    .replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c")
    .replace(/\s+/g, " ");
}

function normStatus(raw) {
  const n = norm(raw);
  if (!n) return "BEKLIYOR";
  if (n.includes("onay")) return "ONAYLANDI";
  if (n.includes("kontrol")) return "KONTROL";
  if (n.includes("eksik")) return "EKSIK";
  if (n.includes("ret") || n.includes("red") || n.includes("iptal")) return "RET";
  return "BEKLIYOR";
}

function normRole(raw) {
  const n = norm(raw);
  if (n.includes("idare") || n.includes("admin")) return "IDARE";
  if (n.includes("isletme") || n.includes("firma")) return "ISLETME";
  return "OGRETMEN";
}

async function unzipXlsxEntries(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  const dec = new TextDecoder("utf-8");

  // Find End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Geçersiz .xlsx (ZIP) dosyası.");

  const cdOffset = view.getUint32(eocd + 16, true);
  const cdCount = view.getUint16(eocd + 10, true);
  const entries = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < cdCount; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    entries.set(name, { method, rawSlice });
  }

  async function readText(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.method === 0) return dec.decode(e.rawSlice);
    if (e.method === 8) {
      const ds = new DecompressionStream("deflate-raw");
      const stream = new Blob([e.rawSlice]).stream().pipeThrough(ds);
      return await new Response(stream).text();
    }
    throw new Error(`Desteklenmeyen sıkıştırma: ${e.method}`);
  }

  return { entries, readText };
}

function colRefToIdx(ref) {
  const letters = (ref || "").replace(/[0-9]/g, "");
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

function parseSheetXml(xmlText, sharedStrings) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const rows = [];
  for (const rowEl of doc.getElementsByTagName("row")) {
    const arr = [];
    for (const cEl of rowEl.getElementsByTagName("c")) {
      const idx = colRefToIdx(cEl.getAttribute("r"));
      const t = cEl.getAttribute("t");
      let val = "";
      if (t === "s") {
        const v = cEl.getElementsByTagName("v")[0]?.textContent;
        val = sharedStrings[Number(v)] ?? "";
      } else if (t === "inlineStr") {
        val = Array.from(cEl.getElementsByTagName("t")).map((x) => x.textContent).join("");
      } else {
        val = cEl.getElementsByTagName("v")[0]?.textContent ?? "";
      }
      arr[idx] = val;
    }
    rows.push(arr);
  }
  return rows;
}

export async function parseXlsxInBrowser(file, { importUsers = true } = {}) {
  const buf = await file.arrayBuffer();
  const { readText } = await unzipXlsxEntries(buf);

  // Shared strings
  const sharedStrings = [];
  const ssXml = await readText("xl/sharedStrings.xml");
  if (ssXml) {
    const ssDoc = new DOMParser().parseFromString(ssXml, "application/xml");
    for (const si of ssDoc.getElementsByTagName("si")) {
      sharedStrings.push(Array.from(si.getElementsByTagName("t")).map((t) => t.textContent).join(""));
    }
  }

  // Workbook sheets & rels
  const wbXml = await readText("xl/workbook.xml");
  const relsXml = await readText("xl/_rels/workbook.xml.rels");
  const wbDoc = new DOMParser().parseFromString(wbXml, "application/xml");
  const relsDoc = new DOMParser().parseFromString(relsXml, "application/xml");

  const relMap = new Map();
  for (const rel of relsDoc.getElementsByTagName("Relationship")) {
    relMap.set(rel.getAttribute("Id"), rel.getAttribute("Target"));
  }

  const sheets = [];
  for (const sh of wbDoc.getElementsByTagName("sheet")) {
    const name = sh.getAttribute("name");
    const rId = sh.getAttribute("r:id") || sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    let target = relMap.get(rId) || "";
    if (target.startsWith("/")) target = target.slice(1);
    if (!target.startsWith("xl/")) target = `xl/${target}`;
    sheets.push({ name, target });
  }

  const listSheet = sheets.find((s) => norm(s.name).includes("toplu liste") || norm(s.name).includes("liste")) || sheets[0];
  const listXml = await readText(listSheet.target);
  const listRows = parseSheetXml(listXml, sharedStrings);

  // Detect columns
  let headerIdx = 0;
  let map = null;
  for (let i = 0; i < Math.min(5, listRows.length); i++) {
    const cand = {};
    (listRows[i] || []).forEach((cell, idx) => {
      const n = norm(cell);
      if ((n.includes("isletme") || n.includes("firma")) && cand.business == null) cand.business = idx;
      else if ((n.includes("ogrenci") || n.includes("ad soyad")) && cand.student == null) cand.student = idx;
      else if ((n === "ay" || n.includes("donem")) && cand.month == null) cand.month = idx;
      else if ((n.includes("ucret") || n.includes("tutar")) && cand.amount == null) cand.amount = idx;
      else if ((n.includes("ogretmen") || n.includes("koor")) && cand.teacher == null) cand.teacher = idx;
      else if (n.includes("durum") && cand.status == null) cand.status = idx;
      else if ((n.includes("aciklama") || n.includes("not")) && cand.note == null) cand.note = idx;
      else if (n === "id" && cand.external_id == null) cand.external_id = idx;
    });
    if (cand.business != null && cand.student != null) { headerIdx = i; map = cand; break; }
  }
  if (!map) map = { business: 0, student: 1, month: 2, amount: 3, teacher: 4, status: 5, note: 6, external_id: 7 };

  const records = [];
  for (const r of listRows.slice(headerIdx + 1)) {
    const biz = String(r?.[map.business] || "").trim();
    const stu = String(r?.[map.student] || "").trim();
    if (!biz || !stu) continue;
    const month = String(r?.[map.month] || "").trim() || "Genel";
    const amt = parseTurkishAmount(r?.[map.amount]) || 0;
    records.push({
      business_name: biz,
      student_name: stu,
      month,
      expected_amount: amt,
      teacher_name: String(r?.[map.teacher] || "").trim(),
      status: normStatus(r?.[map.status]),
      admin_note: String(r?.[map.note] || "").trim(),
      external_id: String(r?.[map.external_id] || "").trim() || `${stu} - ${month} - ${amt.toFixed(2)} - ${biz}`,
    });
  }

  const users = [];
  if (importUsers) {
    let setSheet = sheets.find((s) => norm(s.name).includes("ayar") || norm(s.name).includes("kullanici"));
    let sRows = null;
    let start = 3;

    if (setSheet) {
      const sXml = await readText(setSheet.target);
      sRows = parseSheetXml(sXml, sharedStrings);
    } else {
      // Fallback: inspect other sheets (e.g. 'Sayfa2') by header content
      for (const sh of sheets) {
        if (sh === listSheet) continue;
        const xml = await readText(sh.target);
        const rows = parseSheetXml(xml, sharedStrings);
        const foundHeader = rows.slice(0, 10).some((r) => {
          const joined = (r || []).slice(0, 5).map(norm).join(" ");
          return joined.includes("kullanici") && (joined.includes("sifre") || joined.includes("yetki"));
        });
        if (foundHeader) {
          setSheet = sh;
          sRows = rows;
          break;
        }
      }
    }

    if (sRows) {
      for (let i = 0; i < Math.min(10, sRows.length); i++) {
        const joined = (sRows[i] || []).slice(0, 5).map(norm).join(" ");
        if (joined.includes("kullanici") && (joined.includes("sifre") || joined.includes("yetki"))) {
          start = i + 1; break;
        }
      }
      for (const r of sRows.slice(start)) {
        const u = String(r?.[0] || "").trim();
        const p = String(r?.[1] || "").trim();
        const rel = String(r?.[2] || "").trim();
        const roleRaw = String(r?.[3] || "").trim();
        if (!u || !p || !roleRaw) continue;
        users.push({ username: u, password: p, full_name: rel || u, related_name: rel || u, role: normRole(roleRaw) });
      }
    }
  }

  return { records, users };
}
