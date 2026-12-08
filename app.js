/* مولّد شهادات IEEE جدارا — يشتغل كله بالمتصفح، بدون سيرفر.
   الإحداثيات بـ template.json بالـ mm من زاوية الصفحة الكاملة (مع الـ bleed). الأحجام بالـ pt. */
(() => {
'use strict';

const $ = (s) => document.querySelector(s);
const MM_PT = 25.4 / 72;           // 1pt بالـ mm
const AR = /[؀-ۿ]/;
const DEBUG = new URLSearchParams(location.search).has('debug');
const MAX_ROWS = 1000;
const PNG_SCREEN_W = 1800;         // عرض صور PNG بالحجم العادي (بكسل)
const ZIP_CHUNK = 30;              // عدد الصور بكل ملف zip بالحجم العادي
const ZIP_CHUNK_HIGH = 8;          // وبالحجم الكبير (الصورة حوالي 13 ميغا)
const K600 = 600 / 25.4;           // بكسل لكل mm عند 600 dpi (شريط النص بالـ PDF)

const S = {
  ids: [], tpls: {}, id: null, prev: null, prevFor: null,
  rows: [], sel: 0, defTrack: -1, busy: false, cancel: false, fontsOK: false,
};
const cur = () => S.tpls[S.id];
const meas = document.createElement('canvas').getContext('2d');

/* ---------- أدوات ---------- */
const norm = (s) => s.replace(/[ً-ْٰـ]/g, '').replace(/\s+/g, ' ').trim();
const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'شهادة';
const tick = () => new Promise((r) => setTimeout(r, 0));
const splitFont = (spec) => { const i = spec.lastIndexOf('-'); return [spec.slice(0, i), spec.slice(i + 1)]; };

function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('تعذّر تحميل ' + src));
    im.src = src;
  });
}
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/* ---------- الخطوط ---------- */
const fontJobs = new Map();
function ensureFont(spec) {
  if (fontJobs.has(spec)) return fontJobs.get(spec);
  const [fam, w] = splitFont(spec);
  const known = [...document.fonts].some((f) => f.family.replace(/["']/g, '') === fam && String(f.weight) === w);
  if (!known) document.fonts.add(new FontFace(fam, `url(fonts/${spec}.ttf)`, { weight: w }));
  const p = document.fonts.load(`${w} 40px "${fam}"`, 'شهادة Abc 123').then((r) => {
    if (!r.length) throw new Error('الخط غير موجود: ' + spec);
  });
  fontJobs.set(spec, p);
  return p;
}
const specsOf = (tpl) => [...new Set([...tpl.fields.map((f) => f.font), 'Cairo-700'])];

/* ---------- القوالب ---------- */
async function init() {
  try {
    S.ids = await (await fetch('templates/index.json')).json();
    for (const id of S.ids) S.tpls[id] = await (await fetch(`templates/${id}/template.json`)).json();
  } catch (e) {
    $('#pLoad').textContent = 'تعذّر تحميل القوالب. افتح الصفحة من رابط الموقع أو من سيرفر محلي، مش من الملف مباشرة.';
    return;
  }
  renderTplCards();
  bindUI();
  await selectTemplate(S.ids[0]);
}

function renderTplCards() {
  const box = $('#tplList'); box.textContent = '';
  S.ids.forEach((id) => {
    const t = S.tpls[id];
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tpl'; b.setAttribute('role', 'radio'); b.dataset.id = id;
    b.innerHTML = '<img alt="" loading="lazy"><span><b></b><small></small></span>';
    b.querySelector('img').src = `templates/${id}/sample.png`;
    b.querySelector('b').textContent = t.title;
    b.querySelector('small').textContent = t.tracks ? `${t.nameLabel} + المسار` : t.nameLabel;
    b.onclick = () => selectTemplate(id);
    box.appendChild(b);
  });
}

async function selectTemplate(id) {
  if (S.busy) return;
  S.id = id; S.prev = null; S.fontsOK = false;
  document.querySelectorAll('.tpl').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.id === id)));
  const tpl = cur();
  $('#pLoad').hidden = false; $('#pLoad').textContent = 'جارٍ تحميل القالب…';
  $('#trackBox').hidden = !tpl.tracks;
  if (tpl.tracks) {
    $('#defTrack').innerHTML = '<option value="-1">— اختر المسار —</option>' + tpl.tracks.map((t, i) => `<option value="${i}">${i + 1}. ${t}</option>`).join('');
    $('#defTrack').value = String(S.defTrack);
  }
  $('#names').placeholder = tpl.tracks ? 'فريق النسور الذكية\t3\nفريق Alpha 3\t5' : 'رنا سامي الخطيب\nMohammad Al-Ali';
  $('#namesHint').textContent = tpl.tracks
    ? '(الاسم، وبعده Tab ورقم المسار 1–5 إذا بدك مسار مختلف لكل فريق)'
    : '(الاسم الكامل، عربي أو إنجليزي)';
  update();
  try {
    const [prev] = await Promise.all([loadImage(`templates/${id}/background-preview.jpg`), ...specsOf(tpl).map(ensureFont)]);
    if (S.id !== id) return;
    S.prev = prev; S.fontsOK = true;
    $('#pLoad').hidden = true;
  } catch (e) {
    $('#pLoad').textContent = 'تعذّر تحميل القالب: ' + e.message;
    return;
  }
  update();
}

/* ---------- قراءة الأسماء ---------- */
function resolveTrack(cell, tpl) {
  const c = norm(cell || '');
  if (!c) return -2;                                       // فاضي
  if (/^\d+$/.test(c)) { const n = +c - 1; return n >= 0 && n < tpl.tracks.length ? n : -1; }
  const i = tpl.tracks.findIndex((t) => norm(t) === c);
  return i;                                                // -1 = غير معروف
}
const unq = (s) => s.trim().replace(/^"(.*)"$/s, '$1').trim();

function parseRows(text, tpl, defIdx) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^﻿/, '').trim()).filter(Boolean);
  const hasTab = lines.some((l) => l.includes('\t'));
  const hdr = /^(الاسم|اسم الفريق|الفريق|اسم|name|team(\s*name)?)$/i;
  const rows = [];
  lines.forEach((l, i) => {
    let name = l, cell = null;
    if (hasTab) { const c = l.split('\t'); name = unq(c[0] || ''); cell = c[1] ?? null; }
    else if (tpl.tracks) {
      const j = l.lastIndexOf(',');
      if (j > 0 && resolveTrack(l.slice(j + 1).replace(/"/g, ''), tpl) >= 0) { name = l.slice(0, j); cell = l.slice(j + 1).replace(/"/g, ''); }
    }
    name = unq(name).replace(/[\u0000-\u001f‎‏‪-‮]/g, '').replace(/\s+/g, ' ');
    if (i === 0 && hdr.test(norm(l.split(/[\t,;]/)[0].replace(/"/g, '')))) return;   // سطر عناوين
    const row = { name, track: null, err: null };
    if (!name) row.err = 'الاسم مطلوب';
    else if (name.length > 120) row.err = 'الاسم طويل جداً';
    if (tpl.tracks) {
      const t = resolveTrack(cell, tpl);
      if (t >= 0) row.track = t;
      else if (t === -1) row.err = row.err || 'المسار غير معروف';
      else if (defIdx >= 0) row.track = defIdx;
      else row.err = row.err || 'المسار مطلوب';
    }
    rows.push(row);
  });
  return rows;
}

/* ---------- حساب مكان النص وحجمه ---------- */
function fieldText(tpl, f, row) {
  if (f.template) return f.template.split('{name}').join(row.name).split('{track}').join(row.track != null ? tpl.tracks[row.track] : '');
  return row.name;
}
function fitField(f, text) {
  const [fam, w] = splitFont(f.font);
  const font = (px) => `${w} ${px}px "${fam}","Cairo",sans-serif`;
  const min = f.size.min * MM_PT;
  let size = f.size.max * MM_PT, ok = true;
  meas.direction = AR.test(text) ? 'rtl' : 'ltr';
  for (let i = 0; i < 6; i++) {
    meas.font = font(size * K600);
    const wd = meas.measureText(text).width / K600;
    if (wd <= f.maxWidth + 0.01) break;
    size = size * f.maxWidth / wd * 0.997;
    if (size < min) { size = min; ok = false; break; }
  }
  return { size, ok, font };
}
function buildItems(tpl, row, ghost) {
  return tpl.fields.map((f) => {
    const text = fieldText(tpl, f, row);
    const fit = fitField(f, text);
    return { f, text, size: fit.size, ok: fit.ok, font: fit.font, ghost: !!ghost };
  });
}
function drawItems(g, items, k, ox, oy) {
  items.forEach((it) => {
    const f = it.f;
    g.font = it.font(it.size * k);
    g.direction = AR.test(it.text) ? 'rtl' : 'ltr';
    g.textAlign = f.align || 'center'; g.textBaseline = 'alphabetic';
    g.fillStyle = f.color; g.globalAlpha = it.ghost ? 0.3 : 1;
    g.fillText(it.text, (f.x - ox) * k, (f.baselineY - oy) * k);
    g.globalAlpha = 1;
    if (DEBUG) {
      const a = f.align || 'center', x0 = a === 'center' ? f.x - f.maxWidth / 2 : a === 'left' ? f.x : f.x - f.maxWidth;
      g.save(); g.strokeStyle = 'rgba(220,30,60,.9)'; g.lineWidth = Math.max(1, 0.25 * k);
      g.strokeRect((x0 - ox) * k, (f.baselineY - it.size * 1.1 - oy) * k, f.maxWidth * k, it.size * 1.6 * k);
      g.beginPath(); g.moveTo((x0 - ox) * k, (f.baselineY - oy) * k); g.lineTo((x0 + f.maxWidth - ox) * k, (f.baselineY - oy) * k); g.stroke(); g.restore();
    }
  });
}
function stripRegion(tpl) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  tpl.fields.forEach((f) => {
    const a = f.align || 'center', s = f.size.max * MM_PT;
    const l = a === 'center' ? f.x - f.maxWidth / 2 : a === 'left' ? f.x : f.x - f.maxWidth;
    x0 = Math.min(x0, l); x1 = Math.max(x1, l + f.maxWidth);
    y0 = Math.min(y0, f.baselineY - 1.25 * s); y1 = Math.max(y1, f.baselineY + 0.7 * s);
  });
  const pad = 3;
  return { x0: x0 - pad, y0: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}

/* ---------- التحقق والعرض ---------- */
function validate() {
  const tpl = cur();
  S.rows.forEach((r) => {
    if (r.err && r.err !== 'الاسم طويل جداً' && r.err !== 'النص طويل جداً') return;
    r.err = null;
    if (!S.fontsOK) return;
    const bad = buildItems(tpl, r).find((it) => !it.ok);
    if (bad) r.err = bad.f.key === 'name' ? 'الاسم طويل جداً' : 'النص طويل جداً';
  });
}
let parseTimer = null;
function update(immediate) {
  clearTimeout(parseTimer);
  const run = () => {
    const tpl = cur(); if (!tpl) return;
    S.defTrack = tpl.tracks ? +$('#defTrack').value : -1;
    S.rows = parseRows($('#names').value, tpl, S.defTrack);
    if (S.rows.length > MAX_ROWS) S.rows.length = MAX_ROWS;
    validate();
    if (S.sel >= S.rows.length) S.sel = Math.max(0, S.rows.length - 1);
    renderRows(); drawPreview(); renderButtons();
  };
  immediate ? run() : (parseTimer = setTimeout(run, 140));
}
function renderRows() {
  const box = $('#rows'), has = S.rows.length > 0;
  $('#rowsBox').hidden = !has; box.textContent = '';
  const bad = S.rows.filter((r) => r.err).length, ok = S.rows.length - bad;
  const sum = $('#sumLine'); sum.textContent = '';
  const add = (cls, t) => { const s = document.createElement('span'); s.className = 'pill ' + cls; s.textContent = t; sum.appendChild(s); };
  if (has) { add('ok', `${ok} جاهزة`); if (bad) add('err', `${bad} فيها خطأ`); }
  const frag = document.createDocumentFragment();
  S.rows.forEach((r, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'r' + (r.err ? ' bad' : ''); b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === S.sel));
    b.innerHTML = '<span class="i0"></span><span class="nm"></span><span class="tk"></span><span class="st"></span>';
    b.children[0].textContent = i + 1;
    b.children[1].textContent = r.name || '—';
    b.children[2].textContent = r.track != null ? cur().tracks[r.track] : '';
    b.children[3].textContent = r.err ? '✕' : '✓';
    if (r.err) { const m = document.createElement('span'); m.className = 'msg'; m.textContent = r.err; b.appendChild(m); }
    b.onclick = () => { S.sel = i; document.querySelectorAll('.r').forEach((x, j) => x.setAttribute('aria-selected', String(j === i))); drawPreview(); };
    frag.appendChild(b);
  });
  box.appendChild(frag);
}
function drawPreview() {
  const tpl = cur(); if (!tpl || !S.prev) return;
  const cv = $('#preview'), W = 1400, H = Math.round(W * tpl.page.heightMm / tpl.page.widthMm);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext('2d');
  g.drawImage(S.prev, 0, 0, W, H);
  const row = S.rows[S.sel];
  const r = row || { name: tpl.nameLabel, track: tpl.tracks ? 0 : null };
  drawItems(g, buildItems(tpl, r, !row), W / tpl.page.widthMm, 0, 0);
  $('#pWho').textContent = row ? `${S.sel + 1} من ${S.rows.length}` : 'مثال، الصق الأسماء وبتظهر هون';
}
function renderButtons() {
  const ready = S.fontsOK && S.rows.length > 0 && S.rows.every((r) => !r.err) && !S.busy;
  $('#btnPdf').disabled = !ready; $('#btnPng').disabled = !ready;
  const hint = $('#dlHint');
  if (!S.rows.length) hint.textContent = 'الصق الأسماء أولاً وبتفعّل أزرار التحميل.';
  else if (S.rows.some((r) => r.err)) hint.textContent = 'صلّح الصفوف اللي فيها خطأ (باللون الأحمر) وبتفعّل أزرار التحميل.';
  else hint.textContent = 'ملف الـ PDF خلفيته فيكتور وجاهز للطباعة. صور الـ PNG للمشاركة على الشاشة.';
  document.querySelectorAll('.card')[2].classList.toggle('done', ready);
}

/* ---------- التقدّم والرسائل ---------- */
function setProg(i, n, label) {
  $('#prog').hidden = false;
  $('#progBar').style.width = Math.round((i / n) * 100) + '%';
  $('#progTxt').textContent = `${label} ${i} من ${n}`;
}
function showResult(kind, title, text) {
  const r = $('#result'); r.hidden = !title; r.className = 'banner ' + kind;
  r.textContent = ''; if (!title) return;
  const b = document.createElement('b'); b.textContent = title; r.appendChild(b);
  if (text) r.appendChild(document.createTextNode(text));
}
function setBusy(on, btn, label) {
  S.busy = on; S.cancel = false;
  [$('#btnPdf'), $('#btnPng')].forEach((b) => { b.disabled = on; });
  if (on) { btn.dataset.html = btn.innerHTML; btn.innerHTML = `<span class="spin"></span><span>${label}</span>`; }
  else { ['#btnPdf', '#btnPng'].forEach((s) => { const b = $(s); if (b.dataset.html) { b.innerHTML = b.dataset.html; delete b.dataset.html; } }); $('#prog').hidden = true; renderButtons(); }
}

/* ---------- PDF للطباعة: خلفية فيكتور مرة وحدة + شريط نص PNG بدقة 600 dpi ---------- */
async function makePdf() {
  const tpl = cur(), rows = S.rows.slice(), id = S.id;
  setBusy(true, $('#btnPdf'), 'جارٍ التجهيز…'); showResult('', '');
  try {
    const bytes = await (await fetch(`templates/${id}/background.pdf`)).arrayBuffer();
    const { PDFDocument } = PDFLib;
    const out = await PDFDocument.create();
    out.setTitle(tpl.title); out.setCreator('IEEE Jadara Certificates');
    const [emb] = await out.embedPdf(bytes, [0]);
    const sx = emb.width / tpl.page.widthMm, sy = emb.height / tpl.page.heightMm;
    const reg = stripRegion(tpl);
    const sc = document.createElement('canvas'); sc.width = Math.ceil(reg.w * K600); sc.height = Math.ceil(reg.h * K600);
    const sg = sc.getContext('2d');
    for (let i = 0; i < rows.length; i++) {
      if (S.cancel) throw new Error('cancelled');
      sg.clearRect(0, 0, sc.width, sc.height);
      drawItems(sg, buildItems(tpl, rows[i]), K600, reg.x0, reg.y0);
      const png = new Uint8Array(await (await new Promise((r) => sc.toBlob(r, 'image/png'))).arrayBuffer());
      const img = await out.embedPng(png);
      const page = out.addPage([emb.width, emb.height]);
      page.drawPage(emb);
      page.drawImage(img, { x: reg.x0 * sx, y: emb.height - (reg.y0 + reg.h) * sy, width: reg.w * sx, height: reg.h * sy });
      setProg(i + 1, rows.length, 'شهادة');
      if (i % 3 === 2) await tick();
    }
    const pdf = await out.save();
    saveBlob(new Blob([pdf], { type: 'application/pdf' }), `${id}_${rows.length}.pdf`);
    showResult('ok', 'تم تجهيز ملف الـ PDF', `${rows.length} شهادة بملف واحد. قص الطباعة على 297×210 مم والـ bleed 3 مم محسوب بالصفحة.`);
  } catch (e) {
    if (e.message === 'cancelled') showResult('warn', 'تم الإلغاء', '');
    else showResult('err', 'صار خطأ أثناء التجهيز', e.message);
  } finally { setBusy(false); }
}

/* ---------- PNG: دقة 300 dpi مع pHYs ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function addPhys(png, dpi) {
  const ppm = Math.round(dpi / 0.0254), ch = new Uint8Array(21), dv = new DataView(ch.buffer);
  dv.setUint32(0, 9); ch.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); ch[16] = 1;
  dv.setUint32(17, crc32(ch.subarray(4, 17)));
  const at = 33, out = new Uint8Array(png.length + 21);      // بعد التوقيع (8) و IHDR (25)
  out.set(png.subarray(0, at)); out.set(ch, at); out.set(png.subarray(at), at + 21);
  return out;
}
async function makePngs() {
  const tpl = cur(), rows = S.rows.slice(), id = S.id;
  setBusy(true, $('#btnPng'), 'جارٍ التجهيز…'); showResult('', '');
  try {
    const bg = await loadImage(`templates/${id}/background.png`);
    const high = $('#pngQ').value === 'high', chunk = high ? ZIP_CHUNK_HIGH : ZIP_CHUNK;
    const cv = document.createElement('canvas');
    cv.width = high ? bg.naturalWidth : Math.min(PNG_SCREEN_W, bg.naturalWidth);
    cv.height = Math.round(cv.width * bg.naturalHeight / bg.naturalWidth);
    const g = cv.getContext('2d'), k = cv.width / tpl.page.widthMm;
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    const dpi = Math.round(k * 25.4);
    let files = {}, part = 0, inPart = 0;
    const flush = () => {
      if (!inPart) return; part++;
      const zip = fflate.zipSync(files);
      saveBlob(new Blob([zip], { type: 'application/zip' }), `${id}_png_${String(part).padStart(2, '0')}.zip`);
      files = {}; inPart = 0;
    };
    for (let i = 0; i < rows.length; i++) {
      if (S.cancel) throw new Error('cancelled');
      g.drawImage(bg, 0, 0, cv.width, cv.height);
      drawItems(g, buildItems(tpl, rows[i]), k, 0, 0);
      const png = addPhys(new Uint8Array(await (await new Promise((r) => cv.toBlob(r, 'image/png'))).arrayBuffer()), dpi);
      const name = `${String(i + 1).padStart(3, '0')} - ${safeName(rows[i].name)}.png`;
      if (rows.length === 1) { saveBlob(new Blob([png], { type: 'image/png' }), `${id} - ${safeName(rows[0].name)}.png`); }
      else { files[name] = [png, { level: 0 }]; inPart++; if (inPart >= chunk) { flush(); await tick(); } }
      setProg(i + 1, rows.length, 'صورة');
      if (i % 2 === 1) await tick();
    }
    flush();
    showResult('ok', 'تم تجهيز صور الـ PNG', rows.length === 1 ? 'صورة وحدة بدقة 300 dpi.' : `${rows.length} صورة بدقة 300 dpi، مقسومة على ${part} ملف zip. إذا المتصفح سأل عن تحميل ملفات متعددة اسمح له.`);
  } catch (e) {
    if (e.message === 'cancelled') showResult('warn', 'تم الإلغاء', '');
    else showResult('err', 'صار خطأ أثناء التجهيز', e.message);
  } finally { setBusy(false); }
}

/* ---------- CSV ---------- */
function csvToTsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const delim = text.split(/\r?\n/, 1)[0].includes(';') && !text.split(/\r?\n/, 1)[0].includes(',') ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim())).map((r) => r.slice(0, 2).map((x) => x.replace(/[\t\r\n]+/g, ' ').trim()).join('\t')).join('\n');
}

/* ---------- ربط الواجهة ---------- */
function bindUI() {
  $('#names').addEventListener('input', () => update());
  $('#defTrack').addEventListener('change', () => update(true));
  $('#btnClear').onclick = () => { $('#names').value = ''; showResult('', ''); update(true); $('#names').focus(); };
  $('#btnDemo').onclick = () => {
    const tpl = cur();
    $('#names').value = tpl.tracks
      ? 'فريق النسور الذكية\t5\nفريق Alpha 3\t1\nنادي الروبوتات\t2\nفريق المبدعون\t3\nفريق Byte Hunters\t4'
      : 'رنا سامي الخطيب\nمحمد أحمد العلي\nMohammad Al-Ali\nد. ليلى عبد الله الخوالدة';
    S.sel = 0; update(true);
  };
  $('#csvFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    $('#names').value = csvToTsv(await f.text()); S.sel = 0; update(true);
  };
  $('#btnPdf').onclick = makePdf;
  $('#btnPng').onclick = makePngs;
  $('#btnCancel').onclick = () => { S.cancel = true; };
}

init();
})();
