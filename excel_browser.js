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

export function calculateMesemSalary({ minWageNet, grade, utText, days }) {
  const d = Number(days) || 0;
  const wage = Number(minWageNet) || 0;
  const isUtp = Boolean(String(utText || "").trim());
  const isSenior = Number(grade) >= 12 || isUtp;
  const rate = isSenior ? 0.5 : 0.3;
  if (d <= 0 || wage <= 0) {
    return { amount: 0, ratePct: isSenior ? 50 : 30, isUtp };
  }
  const effectiveDays = Math.min(30, d);
  const amount = Math.round(((wage * rate) / 30) * effectiveDays * 100) / 100;
  return { amount, ratePct: isSenior ? 50 : 30, isUtp };
}

export function parseEmesemHtml(htmlText, { minWageNet = 22104.67, monthLabel = "Aralık" } = {}) {
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  const tables = Array.from(doc.querySelectorAll("table"));
  const table = doc.querySelector("#rgOgrenciListesi_ctl00") || tables.find((t) => t.querySelectorAll("tbody tr").length > 0) || tables[0];
  if (!table) throw new Error("Dosyada geçerli bir e-MESEM öğrenci tablosu bulunamadı.");

  // Detect column indices from thead rows
  const colMap = { student: 3, grade: 4, ut: 5, business: 8, days: 13, amount: 14 };
  const headRows = Array.from(table.querySelectorAll("thead tr"));
  for (const hr of headRows) {
    const cells = Array.from(hr.querySelectorAll("th, td"));
    if (cells.length < 8) continue;
    const found = {};
    cells.forEach((cell, idx) => {
      const n = norm(cell.textContent);
      if (n.includes("ad soyad")) found.student = idx;
      else if (n === "sinif") found.grade = idx;
      else if (n === "u.t." || n === "u.t" || n.includes("telafi")) found.ut = idx;
      else if (n.includes("isletme adi")) found.business = idx;
      else if (n === "gun" || n.includes("toplam gun")) found.days = idx;
      else if (n === "ucret" || n.includes("toplam tutar")) found.amount = idx;
    });
    if (found.student != null && found.business != null) {
      Object.assign(colMap, found);
      break;
    }
  }

  const tbodyRows = Array.from(table.querySelectorAll("tbody tr"));
  const rowsToScan = tbodyRows.length ? tbodyRows : Array.from(table.querySelectorAll("tr")).slice(2);

  // Merge same student + same business into 1 combined salary; keep same student + different business as 2 separate rows!
  const grouped = new Map();
  let rawRows = 0;
  let mergedCount = 0;
  let readyAmountRows = 0;
  const mergedExamples = [];

  for (const tr of rowsToScan) {
    const tds = Array.from(tr.querySelectorAll("td"));
    if (tds.length < 10) continue;
    const stu = (tds[colMap.student]?.textContent || "").replace(/\s+/g, " ").trim();
    const biz = (tds[colMap.business]?.textContent || "").replace(/\s+/g, " ").trim();
    if (!stu || !biz) continue;

    rawRows++;
    const gradeRaw = (tds[colMap.grade]?.textContent || "").trim();
    const grade = parseInt(gradeRaw, 10) || 9;
    const utText = (tds[colMap.ut]?.textContent || "").replace(/\s+/g, " ").trim();
    const daysRaw = (tds[colMap.days]?.textContent || "").trim().replace(",", ".");
    const days = Math.max(0, Number(daysRaw) || 0);
    const rawAmtText = colMap.amount != null ? (tds[colMap.amount]?.textContent || "").trim() : "";
    const parsedAmt = rawAmtText ? parseTurkishAmount(rawAmtText) : null;
    const hasRowAmt = parsedAmt !== null && !isNaN(parsedAmt);
    if (hasRowAmt && parsedAmt > 0) readyAmountRows++;
    const rowAmt = hasRowAmt ? Math.max(0, Math.round(parsedAmt * 100) / 100) : null;

    const key = `${norm(biz)}|${norm(stu)}`;
    if (grouped.has(key)) {
      const ex = grouped.get(key);
      const prevDays = ex.days;
      ex.days = Math.min(30, ex.days + days);
      ex.grade = Math.max(ex.grade, grade);
      if (utText) ex.ut_text = utText;
      if (ex.table_amount !== null && rowAmt !== null) {
        ex.table_amount = Math.round((ex.table_amount + rowAmt) * 100) / 100;
      } else if (rowAmt !== null) {
        ex.table_amount = rowAmt;
      }
      ex.merged_rows += 1;
      mergedCount++;
      mergedExamples.push(`${stu} (${biz}): ${prevDays}+${days}=${ex.days} gün`);
    } else {
      grouped.set(key, {
        business_name: biz,
        student_name: stu,
        grade,
        ut_text: utText,
        days,
        table_amount: rowAmt,
        merged_rows: 1,
      });
    }
  }

  if (grouped.size === 0) {
    throw new Error("e-MESEM tablosunda okunabilir öğrenci satırı bulunamadı.");
  }

  const useTableAmounts = readyAmountRows > 0;
  const mLabel = String(monthLabel || "Aralık").trim() || "Aralık";
  const records = [];
  let zeroDayCount = 0;
  let totalAmount = 0;

  for (const item of grouped.values()) {
    const calc = calculateMesemSalary({
      minWageNet,
      grade: item.grade,
      utText: item.ut_text,
      days: item.days,
    });
    let finalAmount = calc.amount;
    if (useTableAmounts && item.table_amount !== null) {
      finalAmount = item.days <= 0 ? 0 : item.table_amount;
    }
    if (item.days <= 0) zeroDayCount++;
    totalAmount += finalAmount;

    records.push({
      business_name: item.business_name,
      student_name: item.student_name,
      month: mLabel,
      expected_amount: finalAmount,
      teacher_name: "",
      status: "BEKLIYOR",
      admin_note: "",
      external_id: `${item.student_name} - ${mLabel} - ${finalAmount.toFixed(2)} - ${item.business_name}`,
      // Extra preview metadata (ignored by DB, helpful in preview UI)
      _grade: item.grade,
      _ut: item.ut_text,
      _days: item.days,
      _rate_pct: calc.ratePct,
      _merged_rows: item.merged_rows,
      _from_table: useTableAmounts && item.table_amount !== null,
    });
  }

  return {
    format: "emesem",
    records,
    users: [],
    stats: {
      raw_rows: rawRows,
      final_rows: records.length,
      merged_count: mergedCount,
      merged_examples: mergedExamples,
      zero_day_count: zeroDayCount,
      total_amount: Math.round(totalAmount * 100) / 100,
      amount_source: useTableAmounts ? "table" : "calculated",
    },
  };
}

export async function parseUploadFileInBrowser(file, { importUsers = true, minWageNet = 22104.67, monthLabel = "Aralık" } = {}) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) {
    const res = await parseXlsxInBrowser(file, { importUsers });
    const totalAmount = res.records.reduce((acc, r) => acc + (Number(r.expected_amount) || 0), 0);
    return {
      format: "xlsx",
      records: res.records,
      users: res.users,
      stats: {
        raw_rows: res.records.length,
        final_rows: res.records.length,
        merged_count: 0,
        merged_examples: [],
        zero_day_count: res.records.filter((r) => Number(r.expected_amount) === 0).length,
        total_amount: Math.round(totalAmount * 100) / 100,
      },
    };
  }

  // HTML / .xls (e-MESEM export)
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.includes("\uFFFD")) {
    try {
      text = new TextDecoder("windows-1254").decode(bytes);
    } catch (_) {}
  }
  if (/<table|<tr|<html/i.test(text)) {
    // Detect if user uploaded the e-MESEM Coordinator/Business list instead of Payroll list
    if (/rglIsletmeOgrenciListesi/i.test(text) || (/<th[^>]*>\s*Öğretmen\s*<\/th>/i.test(text) && /<th[^>]*>\s*İşletme\s*<\/th>/i.test(text) && !/<th[^>]*>\s*Ücret\s*<\/th>/i.test(text))) {
      throw new Error("Bu dosya e-MESEM Koordinatör Öğretmen-İşletme listesidir. Lütfen bunu '👨‍🏫 İşletme & Öğretmen' sekmesindeki Koordinatör Listesi yükleme alanından yükleyin.");
    }
    return parseEmesemHtml(text, { minWageNet, monthLabel });
  }
  throw new Error("Desteklenmeyen dosya biçimi. Lütfen e-MESEM (.xls / HTML) veya Excel (.xlsx) dosyası seçin.");
}

export function parseEmesemCoordinatorHtml(htmlText) {
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  const tables = Array.from(doc.querySelectorAll("table"));
  const table =
    doc.querySelector("#rglIsletmeOgrenciListesi_ctl00") ||
    tables.find((t) => t.querySelectorAll("tbody tr").length > 0) ||
    tables[0];
  if (!table) throw new Error("Dosyada geçerli bir Koordinatör-İşletme tablosu bulunamadı.");

  const colMap = { student: 4, teacher: 11, business: 12, phone: 13 };
  const headRows = Array.from(table.querySelectorAll("thead tr"));
  for (const hr of headRows) {
    const cells = Array.from(hr.querySelectorAll("th, td"));
    if (cells.length < 5) continue;
    const found = {};
    cells.forEach((cell, idx) => {
      const n = norm(cell.textContent);
      if (n.includes("ad soyad") || n === "ogrenci") found.student = idx;
      else if (n === "ogretmen" || n.includes("koordinator") || n.includes("koor")) found.teacher = idx;
      else if (n === "isletme" || n.includes("isletme adi")) found.business = idx;
      else if (n.includes("isyeri tel") || n.includes("isletme tel")) found.phone = idx;
    });
    if (found.teacher != null && found.business != null) {
      Object.assign(colMap, found);
      break;
    }
  }

  const tbodyRows = Array.from(table.querySelectorAll("tbody tr"));
  const rowsToScan = tbodyRows.length ? tbodyRows : Array.from(table.querySelectorAll("tr")).slice(2);

  const mappings = [];
  const bizMap = new Map();
  const teacherSet = new Set();

  for (const tr of rowsToScan) {
    const tds = Array.from(tr.querySelectorAll("td"));
    if (tds.length < Math.max(colMap.teacher, colMap.business) + 1) continue;
    const stu = (tds[colMap.student]?.textContent || "").replace(/\s+/g, " ").trim();
    const tch = (tds[colMap.teacher]?.textContent || "").replace(/\s+/g, " ").trim();
    const biz = (tds[colMap.business]?.textContent || "").replace(/\s+/g, " ").trim();
    const phone = colMap.phone != null ? (tds[colMap.phone]?.textContent || "").replace(/\s+/g, " ").trim() : "";
    if (!biz || !tch) continue;

    teacherSet.add(tch);
    mappings.push({ student_name: stu, business_name: biz, teacher_name: tch, business_phone: phone });
    const bk = norm(biz);
    if (!bizMap.has(bk)) {
      bizMap.set(bk, { business_name: biz, teacher_name: tch, business_phone: phone });
    }
  }

  if (mappings.length === 0) {
    throw new Error("Tabloda okunabilir Öğretmen-İşletme satırı bulunamadı.");
  }

  return {
    mappings,
    businesses: Array.from(bizMap.values()),
    teachers: Array.from(teacherSet).sort((a, b) => a.localeCompare(b, "tr")),
  };
}

export async function parseCoordinatorFileInBrowser(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.includes("\uFFFD")) {
    try {
      text = new TextDecoder("windows-1254").decode(bytes);
    } catch (_) {}
  }
  if (/<table|<tr|<html/i.test(text)) {
    return parseEmesemCoordinatorHtml(text);
  }
  throw new Error("Lütfen e-MESEM İşletme-Öğrenci / Koordinatör listesi (.xls / .html) dosyasını seçin.");
}
