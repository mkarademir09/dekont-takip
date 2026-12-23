// Browser-side 4-point MESEM PDF Receipt Verification Engine (powered by self-hosted PDF.js)
// Mirrors backend/pdf_analyzer.py & dekont_kontrol.py 1-to-1 inside the browser!

const AYLAR = {
  ocak: 1, subat: 2, mart: 3, nisan: 4, mayis: 5, haziran: 6,
  temmuz: 7, agustos: 8, eylul: 9, ekim: 10, kasim: 11, aralik: 12,
};

const AY_ISIMLERI = {
  1: "Ocak", 2: "Şubat", 3: "Mart", 4: "Nisan", 5: "Mayıs", 6: "Haziran",
  7: "Temmuz", 8: "Ağustos", 9: "Eylül", 10: "Ekim", 11: "Kasım", 12: "Aralık",
};

function trNorm(s) {
  if (!s) return "";
  return String(s)
    .replace(/\ufb01/g, "fi")
    .replace(/\ufb02/g, "fl")
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .replace(/ı/g, "i")
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
}

function trCompact(s) {
  return trNorm(s).replace(/[^a-z0-9]/g, "");
}

function trTokens(s) {
  return trNorm(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
}

export function parseTurkishAmount(raw) {
  if (raw == null) return null;
  let valStr = String(raw).trim().replace(/[^\d.,]/g, "");
  if (!valStr) return null;
  if (valStr.includes(",") && valStr.includes(".")) {
    if (valStr.lastIndexOf(",") > valStr.lastIndexOf(".")) {
      valStr = valStr.replace(/\./g, "").replace(",", ".");
    } else {
      valStr = valStr.replace(/,/g, "");
    }
  } else if (valStr.includes(",")) {
    const parts = valStr.split(",");
    valStr = parts[parts.length - 1].length <= 2 ? valStr.replace(",", ".") : valStr.replace(/,/g, "");
  }
  const n = parseFloat(valStr);
  return isNaN(n) ? null : Math.round(n * 100) / 100;
}

function extractAmounts(text) {
  const amounts = [];
  const clean = text.replace(/[ \t]+/g, " ");
  const patterns = [
    /(?:İŞLEM|ISLEM|IŞLEM|İSLEM)\s+TUTARI\s*(?:\(\s*TL\s*\))?\s*:?\s*[-+]?\s*([\d.,]+)/gi,
    /G[İI]DEN\s+FAST\s+TUTARI\s*:?\s*[-+]?\s*([\d.,]+)/gi,
    /HAVALE\s+TUTARI\s*:?\s*[-+]?\s*([\d.,]+)/gi,
    /EFT\s+TUTARI\s*:?\s*[-+]?\s*([\d.,]+)/gi,
    /(?<!MASRAF\s)(?<!TAHSILAT\s)(?<!TAHSİLAT\s)(?<!KOMİSYON\s)(?<!KOMISYON\s)TUTAR[Iİ]?\s*:?\s*[-+]?\s*([\d.,]+)\s*(?:TL|TRY|₺)/gi,
    /^\s*[-+]?\s*(\d{1,3}(?:[.,]\d{3})+[.,]\d{2})\s*(?:TL|TRY|₺)\s*$/gim,
  ];
  for (const pat of patterns) {
    for (const m of clean.matchAll(pat)) {
      const val = parseTurkishAmount(m[1]);
      if (val !== null && val >= 100 && !amounts.includes(val)) amounts.push(val);
    }
  }
  if (!amounts.length) {
    const fb = /(?:₺|TL|TRY)?\s*(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})|\d{4,7}(?:[.,]\d{1,2}))\s*(?:TL|TRY|₺)?/gi;
    for (const m of clean.matchAll(fb)) {
      const val = parseTurkishAmount(m[1]);
      if (val !== null && val >= 100 && val <= 500000 && !amounts.includes(val)) amounts.push(val);
    }
  }
  return amounts;
}

function extractDates(text) {
  const dates = [];
  const seen = new Set();
  for (const m of text.matchAll(/\b(\d{2})[./-](\d{2})[./-](\d{4})\b/g)) {
    const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2020 && y <= 2035) {
      const k = `${d}.${mo}.${y}`;
      if (!seen.has(k)) { seen.add(k); dates.push([d, mo, y]); }
    }
  }
  return dates;
}

async function ensurePdfJsLoaded() {
  if (window.pdfjsLib) return window.pdfjsLib;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = window.DEKONT_STATIC_PREFIX ? `${window.DEKONT_STATIC_PREFIX}pdf.min.js` : "/static/pdf.min.js";
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = window.DEKONT_STATIC_PREFIX
      ? `${window.DEKONT_STATIC_PREFIX}pdf.worker.min.js`
      : "/static/pdf.worker.min.js";
  }
  return window.pdfjsLib;
}

export async function verifyPdfFileInBrowser(file, { studentName, businessName, monthStr, expectedAmount, payDayStart = 1, payDayEnd = 8 }) {
  try {
    const pdfjsLib = await ensurePdfJsLoaded();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    const pages = Math.min(pdf.numPages, 4);
    let text = "";
    for (let p = 1; p <= pages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      text += tc.items.map((it) => it.str).join(" ") + "\n";
    }
    text = text.trim();
    if (!text) {
      return {
        readable: false, all_passed: false, passed_count: 0,
        detected_amount: null, amount_match: "UNKNOWN",
        summary: "Taranmış görsel PDF (metin katmanı yok)",
        checks: {}, reasons: ["PDF içinde metin katmanı yok."],
      };
    }

    const compText = trCompact(text);
    // 1. Alıcı
    const compAlici = trCompact(studentName);
    const aliciToks = trTokens(studentName);
    const aliciOk = Boolean((compAlici && compText.includes(compAlici)) || (aliciToks.length && aliciToks.every((t) => compText.includes(t))));
    const aliciMsg = aliciOk ? `Alıcı doğrulandı (${studentName})` : `Alıcı adı bulunamadı (${studentName})`;

    // 2. Gönderici
    const parts = String(businessName || "").split(" - ").map((x) => x.trim()).filter(Boolean);
    let gondOk = false, gondMatched = "";
    for (const part of parts.length ? parts : [businessName]) {
      const cp = trCompact(part);
      if (cp && compText.includes(cp)) { gondOk = true; gondMatched = part; break; }
      const toks = trTokens(part);
      const matched = toks.filter((t) => compText.includes(t));
      if (toks.length && (matched.length === toks.length || (toks.length >= 3 && matched.length >= 3))) {
        gondOk = true; gondMatched = part; break;
      }
    }
    const gondMsg = gondOk ? `Eşleşen: ${gondMatched}` : `Gönderici bulunamadı (${businessName})`;

    // 3. Tutar
    const amounts = extractAmounts(text);
    let tutarOk = false, detectedAmt = null, tutarMsg = "Dekont içinde tutar okunamadı";
    if (amounts.length) {
      const exp = Number(expectedAmount || 0);
      if (exp <= 0) {
        detectedAmt = Math.max(...amounts);
        tutarOk = true;
        tutarMsg = `Tespit edilen tutar: ${detectedAmt.toFixed(2)} TL`;
      } else {
        const valid = amounts.filter((a) => a >= exp - 0.009);
        if (valid.length) {
          detectedAmt = valid.reduce((a, b) => (Math.abs(a - exp) < Math.abs(b - exp) ? a : b));
          tutarOk = true;
          tutarMsg = `Dekont: ${detectedAmt.toFixed(2)} TL >= Beklenen: ${exp.toFixed(2)} TL`;
        } else {
          detectedAmt = Math.max(...amounts);
          tutarOk = false;
          tutarMsg = `Tutar düşük! (Dekont: ${detectedAmt.toFixed(2)} TL < Beklenen: ${exp.toFixed(2)} TL)`;
        }
      }
    }

    // 4. Dönem
    const dates = extractDates(text);
    const dn = trNorm(monthStr);
    const mKey = Object.keys(AYLAR).find((k) => dn === k || dn.split(/\s+/).includes(k));
    let donemOk = false, donemMsg = `Bilinmeyen dönem: ${monthStr}`;
    if (mKey) {
      const sMo = AYLAR[mKey];
      const expMo = sMo === 12 ? 1 : sMo + 1;
      const expName = AY_ISIMLERI[expMo];
      const hit = dates.find(([d, mo]) => mo === expMo && d >= payDayStart && d <= payDayEnd);
      if (hit) {
        donemOk = true;
        donemMsg = `${String(hit[0]).padStart(2, "0")}.${String(hit[1]).padStart(2, "0")}.${hit[2]} (${payDayStart}-${payDayEnd} ${expName})`;
      } else {
        const dl = dates.length ? dates.map(([d, mo, y]) => `${String(d).padStart(2, "0")}.${String(mo).padStart(2, "0")}.${y}`).join(", ") : "Tarih yok";
        donemMsg = `Dekont tarihi (${dl}), ${monthStr} ödeme dönemi (${payDayStart}-${payDayEnd} ${expName}) dışında`;
      }
    }

    const checks = {
      alici: { ok: aliciOk, label: "Alıcı", detail: aliciMsg },
      gonderici: { ok: gondOk, label: "Gönderici", detail: gondMsg },
      tutar: { ok: tutarOk, label: "Tutar", detail: tutarMsg },
      donem: { ok: donemOk, label: "Dönem", detail: donemMsg },
    };
    const passedCount = Object.values(checks).filter((c) => c.ok).length;
    const allPassed = passedCount === 4;
    const reasons = Object.values(checks).filter((c) => !c.ok).map((c) => c.detail);

    return {
      readable: true,
      all_passed: allPassed,
      passed_count: passedCount,
      detected_amount: detectedAmt,
      amount_match: allPassed || tutarOk ? "MATCH" : detectedAmt !== null ? "MISMATCH" : "UNKNOWN",
      summary: allPassed ? `4/4 Otomatik Doğrulandı (${detectedAmt?.toFixed(2) || ""} TL)` : `${passedCount}/4 Kontrol Geçti • ${reasons[0] || ""}`,
      checks,
      reasons,
    };
  } catch {
    return null;
  }
}
