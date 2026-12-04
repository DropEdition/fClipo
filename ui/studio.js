/* fClipo studio: subtitle editor, text layers, background music, montage presets, fonts, frame-per-segment,
   jump-cut, H/M/S time inputs, drag & drop of videos. Loaded after app.js (shares its globals). */
'use strict';

const WHISPER_MODELS = [
  ['auto', 'Авто', 'Turbo на видеокарте NVIDIA, Small на процессоре', 'по умолчанию'],
  ['tiny', 'Tiny', 'очень быстро, грубо'], ['base', 'Base', 'быстро'], ['small', 'Small', 'баланс'],
  ['medium', 'Medium', 'точнее, медленнее'], ['large-v3-turbo', 'Turbo', 'точно и быстро', 'лучший выбор'],
  ['large-v3', 'Large v3', 'максимум точности'],
];

/* ------------------------------------------------------------------ helpers */
function activeMoment() { return E && (E.p.moments || []).find(x => x.id === E.active) || null; }
function relTime() { const mm = activeMoment(); return mm ? Math.max(0, E.v.currentTime - mm.start) : E.v.currentTime; }
function clipDur() { const mm = activeMoment(); return mm ? mm.end - mm.start : (E.p.info.duration || 0); }
function rng(r) { const upd = () => r.style.setProperty('--p', (r.value - r.min) / (r.max - r.min) * 100 + '%'); upd(); return upd; }
function slider(key, label, min, max, step, val, fmt) {
  return `<div class="field"><div class="lbl">${label}<span class="v" data-v="${key}">${fmt(val)}</span></div>
    <input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
}
function bindSliders(root, obj, fmts, after) {
  $$('input[type=range][data-k]', root).forEach(r => {
    const upd = rng(r);
    r.oninput = () => {
      obj[r.dataset.k] = +r.value; upd();
      const v = $(`[data-v="${r.dataset.k}"]`, root); if (v && fmts[r.dataset.k]) v.textContent = fmts[r.dataset.k](+r.value);
      after && after(r.dataset.k);
    };
  });
}
const secs = v => (+v).toFixed(1) + ' с';

/* ------------------------------------------------------------------ H / M / S time input */
function hmsField(v, f) {
  v = Math.max(0, +v || 0);
  const h = Math.floor(v / 3600), m = Math.floor(v % 3600 / 60), s = v % 60;
  const ss = (Math.round(s * 10) / 10).toFixed(1).padStart(4, '0');
  return `<span class="hms" data-f="${f}" title="Часы · минуты · секунды — просто вводите цифры"><input data-p="h" value="${h}" maxlength="2" inputmode="numeric"><i>ч</i><input data-p="m" value="${String(m).padStart(2, '0')}" maxlength="2" inputmode="numeric"><i>м</i><input data-p="s" value="${ss}" maxlength="4" inputmode="decimal"><i>с</i></span>`;
}
function hmsValue(el) {
  const g = p => parseFloat(($(`[data-p="${p}"]`, el).value || '0').replace(',', '.')) || 0;
  return g('h') * 3600 + Math.min(59, g('m')) * 60 + Math.min(59.9, g('s'));
}
document.addEventListener('input', e => {
  const i = e.target.closest('.hms input'); if (!i) return;
  const dec = i.dataset.p === 's';
  i.value = i.value.replace(dec ? /[^\d.,]/g : /\D/g, '');
  if (!dec && i.value.length >= 2) { const n = i.parentElement.querySelectorAll('input')[[...i.parentElement.querySelectorAll('input')].indexOf(i) + 1]; if (n) { n.focus(); n.select(); } }
});
document.addEventListener('focusin', e => { const i = e.target.closest('.hms input'); if (i) setTimeout(() => i.select(), 0); });
document.addEventListener('keydown', e => {
  const i = e.target.closest('.hms input'); if (!i) return;
  const all = [...i.parentElement.querySelectorAll('input')], k = all.indexOf(i);
  if (e.key === 'Enter') { i.blur(); }
  if (e.key === 'Backspace' && !i.value && k > 0) { e.preventDefault(); all[k - 1].focus(); }
  if (e.key === 'ArrowRight' && i.selectionStart === i.value.length && all[k + 1]) { e.preventDefault(); all[k + 1].focus(); }
  if (e.key === 'ArrowLeft' && i.selectionStart === 0 && all[k - 1]) { e.preventDefault(); all[k - 1].focus(); }
});

/* ------------------------------------------------------------------ videos: picker + drag & drop */
async function addVideos(paths) {
  paths = (paths || []).filter(Boolean);
  if (!paths.length) return;
  let last = null;
  for (const path of paths) {
    toast('info', `Добавляю: **${path.split(/[\\/]/).pop()}**`, 1600);
    try { last = await api.create_project(path); S.projects.unshift(last); } catch (e) { }
  }
  if (paths.length === 1 && last) openProject(last.id);
  else if (S.page === 'projects') drawProjects(); else go('projects');
}
// any interaction with the editor panel / preview → redraw the preview on the next frame
['input', 'change', 'click', 'keyup', 'mouseup'].forEach(ev => document.addEventListener(ev, () => { if (E) E.dirty = true; }, true));
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => e.preventDefault());
window.onNativeDrop = async paths => {
  if (S.page === 'ads' || S.page === 'tiktok') return; // these pages import dropped files themselves
  const ext = p => (p.split('.').pop() || '').toLowerCase();
  const vids = paths.filter(p => ['mp4', 'mkv', 'mov', 'webm', 'avi', 'flv', 'ts', 'm4v'].includes(ext(p)));
  const auds = paths.filter(p => ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'].includes(ext(p)));
  const fnts = paths.filter(p => ['ttf', 'otf'].includes(ext(p)));
  for (const f of fnts) { S.fonts = await api.font_import(f); registerFonts(); toast('ok', 'Шрифт добавлен: **' + f.split(/[\\/]/).pop() + '**'); }
  if (auds.length) {
    const lib = await api.music_import(auds);
    if (E && lib && lib[0]) { setTrack(lib[0]); E.tab = 'music'; drawPanel(); }
    toast('ok', `Музыка добавлена: **${auds.length}**`);
  }
  if (vids.length) await addVideos(vids);
};

/* ------------------------------------------------------------------ fonts */
const FALLBACK_FONTS = ['Montserrat', 'Montserrat Black', 'Roboto', 'Inter', 'Arial', 'Arial Black', 'Impact', 'Segoe UI Black', 'Verdana', 'Georgia', 'Comic Sans MS'];
async function loadFonts() {
  try { S.fonts = API.fonts_list ? await API.fonts_list() : null; } catch (e) { S.fonts = null; }
  registerFonts();
}
const _faces = new Set();
function registerFonts() {
  (S.fonts || []).forEach(f => {
    if (!f.url || _faces.has(f.name)) return;
    try { const ff = new FontFace(f.name, `url("${f.url}")`, { weight: '100 900' }); document.fonts.add(ff); ff.load().catch(() => { }); _faces.add(f.name); } catch (e) { }
  });
}
function cssFont(name) {
  const f = (S.fonts || []).find(x => x.name === name);
  return f && f.kind === 'system' ? f.family : name;
}
/* visual font picker: a button showing the current font; click → searchable grid of live samples */
function fontSelect(id, cur) {
  cur = cur || 'Montserrat';
  return `<button class="fontpick" id="${id}" data-v="${esc(cur)}" type="button"><span style="font-family:'${esc(cssFont(cur))}'">Аа</span><b>${esc(cur)}</b>${ic('chevron', 14)}</button>`;
}
function bindFontSelect(btn, onPick) {
  const set = name => { btn.dataset.v = name; btn.querySelector('span').style.fontFamily = `'${cssFont(name)}'`; btn.querySelector('b').textContent = name; onPick(name); };
  btn.onclick = () => fontGrid(btn, set);
}
function fontGrid(anchor, onPick) {
  const old = document.querySelector('.fontpop'); if (old) { old.parentNode.removeChild(old); if (old._a === anchor) return; }
  const list = S.fonts && S.fonts.length ? S.fonts : FALLBACK_FONTS.map(n => ({ name: n, kind: 'bundled' }));
  const pop = document.createElement('div');
  pop.className = 'pop fontpop'; pop._a = anchor;
  const r = anchor.getBoundingClientRect(), w = 420;
  pop.style.width = w + 'px';
  pop.style.left = Math.max(10, Math.min(innerWidth - w - 10, r.right - w)) + 'px';
  const below = innerHeight - r.bottom > 380;
  if (below) pop.style.top = (r.bottom + 8) + 'px'; else pop.style.bottom = (innerHeight - r.top + 8) + 'px';
  const cur = anchor.dataset.v;
  const tile = f => `<button class="ftile ${f.name === cur ? 'on' : ''}" data-f="${esc(f.name)}"><span style="font-family:'${esc(cssFont(f.name))}'">Привет!</span><b>${esc(f.name)}</b></button>`;
  const grp = (k, t) => { const it = list.filter(f => f.kind === k); return it.length ? `<div class="fgrp" data-k="${k}"><div class="sec-t">${t}<span class="chip">${it.length}</span></div><div class="fgrid">${it.map(tile).join('')}</div></div>` : ''; };
  pop.innerHTML = `<div class="row" style="gap:6px;margin-bottom:10px"><input class="inp sm" id="fsearch" placeholder="Поиск шрифта…" spellcheck="false">
      <button class="btn sm" id="fadd" title="Добавить свой .ttf / .otf">${ic('plus', 13)}Свой</button></div>
    <div class="fscroll">${grp('bundled', 'Для субтитров')}${grp('custom', 'Мои шрифты')}${grp('system', 'Шрифты Windows')}</div>`;
  document.body.appendChild(pop);
  setTimeout(() => $('#fsearch', pop).focus(), 30);
  const close = () => { if (pop.parentNode) pop.parentNode.removeChild(pop); document.removeEventListener('mousedown', off); };
  const off = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', off), 10);
  $('#fsearch', pop).oninput = e => {
    const q = e.target.value.trim().toLowerCase();
    $$('.ftile', pop).forEach(t => t.classList.toggle('hidden', q && !t.dataset.f.toLowerCase().includes(q)));
  };
  pop.onclick = e => { const t = e.target.closest('.ftile'); if (t) { onPick(t.dataset.f); close(); } };
  $('#fadd', pop).onclick = async () => {
    close();
    const res = await api.font_import();
    if (!res) return;
    const before = new Set((S.fonts || []).map(f => f.file));
    S.fonts = res; registerFonts();
    const added = res.find(f => !before.has(f.file));
    if (added) { onPick(added.name); toast('ok', `Шрифт **${added.name}** добавлен`); }
  };
}

/* ------------------------------------------------------------------ frame per segment + jump-cut */
function curLayout() {
  if (!E) return {};
  const mm = activeMoment();
  if (mm && mm.frames && mm.frames.length) {
    if (E.frameSel < 0 || E.frameSel >= mm.frames.length) E.frameSel = 0;
    return mm.frames[E.frameSel].layout;
  }
  return E.layout;
}
function layoutAt(rel) {
  const mm = activeMoment();
  if (!mm || !mm.frames || mm.frames.length < 2) return mm && mm.frames && mm.frames[0] ? { ...E.layout, ...mm.frames[0].layout } : E.layout;
  let f = mm.frames[0];
  for (const x of mm.frames) if (x.at <= rel + 0.001) f = x;
  return { ...E.layout, ...f.layout };
}
function frameExtras(el) {
  const mm = activeMoment();
  const fr = mm && mm.frames && mm.frames.length ? mm.frames : null;
  const rel = relTime(), dur = clipDur();
  const C = E.cut;
  el.innerHTML = `<div class="sec-t" style="margin-top:22px">${ic('split', 13)}Кадр на отрезок</div>
    ${!mm ? `<p class="hint">Выберите момент во вкладке «Моменты», чтобы разбить его на отрезки.</p>` : `
    <p class="hint" style="margin-bottom:10px">Разбейте клип на отрезки и выставьте свой кадр на каждый: например, сначала правая часть экрана, потом лицо с вебки.</p>
    ${fr ? `<div class="segs">${fr.map((f, i) => { const b = fr[i + 1] ? fr[i + 1].at : dur; return `<button data-fs="${i}" class="${E.frameSel === i ? 'on' : ''}"><b>Отрезок ${i + 1}</b><span>${fmtT(f.at, true)} – ${fmtT(b, true)}</span><i style="left:${f.at / dur * 100}%;width:${(b - f.at) / dur * 100}%"></i></button>`; }).join('')}</div>
      <p class="hint" style="margin:8px 0">Сейчас редактируется <b style="color:var(--tx)">отрезок ${E.frameSel + 1}</b> — раскладка и сдвиг выше применяются только к нему.</p>` : ''}
    <div class="row wrap" style="gap:6px"><button class="btn sm" id="fsplit">${ic('scissors', 13)}Разрезать здесь · ${fmtT(rel, true)}</button>
      ${fr ? `<button class="btn sm ghost" id="fjump">${ic('play', 12)}К началу отрезка</button><button class="btn sm ghost danger" id="fdel">${ic('trash', 13)}Удалить отрезок</button><button class="btn sm ghost" id="fclear">Один кадр на весь клип</button>` : ''}</div>`}
    <div class="sec-t" style="margin-top:22px">${ic('scissors', 13)}Склейка пауз <span class="chip">jump-cut</span></div>
    <div class="stack">
      <label class="tg"><span class="sw"><input type="checkbox" id="cuton" ${C.enabled ? 'checked' : ''}><i></i></span>Вырезать тишину внутри клипов <span class="sub">при рендере</span></label>
      <div class="stack ${C.enabled ? '' : 'hidden'}" id="cutopts">
        ${slider('min_pause', 'Вырезать паузы длиннее', 0.3, 3, 0.1, C.min_pause || 0.7, secs)}
        <div class="field"><label>Порог тишины</label><div class="seg" id="cutthr"><button data-v="auto" class="${C.threshold !== 'manual' ? 'on' : ''}">Авто</button><button data-v="manual" class="${C.threshold === 'manual' ? 'on' : ''}">Вручную</button></div>
          <span class="hint">«Авто» сам подстраивается под шум стрима (игра, музыка на фоне).</span></div>
        <div class="${C.threshold === 'manual' ? '' : 'hidden'}" id="cutdb">${slider('threshold_db', 'Тише чем', -60, -15, 1, C.threshold_db ?? -35, v => v + ' дБ')}</div>
      </div></div>`;
  const redraw = () => { tabFrame(); drawRects(); };
  if (mm) {
    $('#fsplit', el).onclick = () => {
      const t = +relTime().toFixed(2);
      if (t < 0.3 || t > dur - 0.3) return toast('err', 'Поставьте плеер внутрь клипа — минимум 0.3 с от краёв');
      if (!mm.frames || !mm.frames.length) mm.frames = [{ at: 0, layout: JSON.parse(JSON.stringify(E.layout)) }];
      if (mm.frames.some(f => Math.abs(f.at - t) < 0.3)) return toast('err', 'Здесь уже есть разрез');
      const base = layoutAt(t);
      mm.frames.push({ at: t, layout: JSON.parse(JSON.stringify(base)) });
      mm.frames.sort((a, b) => a.at - b.at);
      E.frameSel = mm.frames.findIndex(f => f.at === t);
      saveLook(); redraw();
    };
    $$('[data-fs]', el).forEach(b => b.onclick = () => { E.frameSel = +b.dataset.fs; E.v.currentTime = mm.start + mm.frames[E.frameSel].at + 0.05; redraw(); });
    if ($('#fjump', el)) $('#fjump', el).onclick = () => { E.v.currentTime = mm.start + mm.frames[E.frameSel].at + 0.05; };
    if ($('#fdel', el)) $('#fdel', el).onclick = () => {
      mm.frames.splice(E.frameSel, 1);
      if (mm.frames.length) mm.frames[0].at = 0;
      if (mm.frames.length <= 1) { if (mm.frames[0]) Object.assign(E.layout, mm.frames[0].layout); delete mm.frames; E.frameSel = -1; }
      else E.frameSel = Math.max(0, E.frameSel - 1);
      saveLook(); redraw();
    };
    if ($('#fclear', el)) $('#fclear', el).onclick = () => { Object.assign(E.layout, mm.frames[E.frameSel].layout); delete mm.frames; E.frameSel = -1; saveLook(); redraw(); };
  }
  $('#cuton', el).onchange = e => { C.enabled = e.target.checked; $('#cutopts', el).classList.toggle('hidden', !C.enabled); saveLook(); };
  $$('#cutthr button', el).forEach(b => b.onclick = () => { C.threshold = b.dataset.v; $$('#cutthr button', el).forEach(x => x.classList.toggle('on', x === b)); $('#cutdb', el).classList.toggle('hidden', C.threshold !== 'manual'); saveLook(); });
  bindSliders(el, C, { min_pause: secs, threshold_db: v => v + ' дБ' }, saveLook);
}

/* ------------------------------------------------------------------ live 9:16 preview */
function previewLoop() {
  const cv = $('#pv');
  if (!cv || !E) return;
  const g = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  let lastT = -1, idle = 0;
  // while playing, redraw only when the player actually presented a new frame (30 fps video → 30 redraws, not 60)
  const rvfc = !!E.v.requestVideoFrameCallback;
  if (rvfc) { const vcb = () => { if (!E) return; E._newFrame = true; E.v.requestVideoFrameCallback(vcb); }; E.v.requestVideoFrameCallback(vcb); }
  const tick = () => {
    if (!E || !$('#pv')) return;
    const v = E.v, t = v.currentTime, dur = E.p.info.duration;
    // redraw only when something changed: new video frame / seek, a setting was touched (E.dirty), or ~4×/s idle refresh
    const moving = v.paused ? t !== lastT : (rvfc ? E._newFrame : true);
    E._newFrame = false;
    if (!moving && !E.dirty && ++idle < 8) { E.raf = setTimeout(tick, v.paused ? 33 : 8); return; }
    idle = 0; lastT = t; E.dirty = false;
    $('#tm').textContent = `${fmtT(t)} / ${fmtT(dur)}`;
    const sk = $('#seek'); if (document.activeElement !== sk) sk.value = t;
    $('#tlph').style.left = (t / dur * 100) + '%';
    if (E.loop && t >= E.loop.end) { v.currentTime = E.loop.start; }
    const mm = activeMoment();
    const rel = mm ? t - mm.start : t, cdur = mm ? mm.end - mm.start : dur;
    drawPlayer(v);
    const Lnow = layoutAt(rel);
    drawLayout(g, coverSrc(v, Lnow), W, H, Lnow);
    if (E.renderAds) drawAds(g, W, H, rel, cdur);
    if (E.subs.enabled && E.renderSubs) drawSubs(g, W, H, t);
    if (E.title.enabled) drawTitle(g, W, H, v, mm);
    drawTexts(g, W, H, rel, cdur);
    drawProgress(g, W, H, rel, cdur);
    syncMusic(rel);
    // timer, not rAF: the window runs without a frame-rate cap (see app.py WEBVIEW_ARGS), rAF would spin ~2000×/s
    E.raf = setTimeout(tick, v.paused ? 33 : 8);
  };
  tick();
}

/* 16:9 player drawn on a canvas (letterboxed like object-fit: contain) */
function drawPlayer(v) {
  const c = document.getElementById('pcv'); if (!c) return;
  const w = Math.round(c.clientWidth * (devicePixelRatio || 1)), h = Math.round(c.clientHeight * (devicePixelRatio || 1));
  if (!w || !h) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  const vw = v.videoWidth, vh = v.videoHeight; if (!vw) return;
  const r = Math.min(w / vw, h / vh), dw = vw * r, dh = vh * r;
  g.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/* words for the preview: manual lines of the active moment, else the transcript */
function linesToWords(lines) {
  const out = [];
  [...(lines || [])].sort((a, b) => a.s - b.s).forEach((ln, li) => {
    const toks = String(ln.text || '').split(/\s+/).filter(Boolean);
    if (!toks.length || ln.e <= ln.s) return;
    const total = toks.reduce((a, t) => a + t.length + 2, 0);
    let t = ln.s;
    toks.forEach(tok => { const d = (ln.e - ln.s) * (tok.length + 2) / total; out.push({ w: tok, s: t, e: t + d, ln: li }); t += d; });
  });
  return out;
}
function previewWords() {
  const mm = activeMoment();
  if (mm && mm.subs) {
    const key = JSON.stringify(mm.subs);
    if (E._lwKey !== key) { E._lwKey = key; E._lw = linesToWords(mm.subs); }
    return E._lw;
  }
  return E.words;
}
function wordChunks(ws, per) {
  const out = []; let cur = [];
  ws.forEach((w, i) => {
    if (cur.length && (cur.length >= per || w.ln !== ws[cur[cur.length - 1]].ln || w.s - ws[cur[cur.length - 1]].e > 0.8)) { out.push(cur); cur = []; }
    cur.push(i);
  });
  if (cur.length) out.push(cur);
  return out;
}
// same rule as core/render.py sub_y: «auto» in «Игра + вебка» = the seam, never on the streamer's face
function subY(s, L) {
  const p = s.place || 'auto';
  if (p === 'top') return 0.17;
  if (p === 'middle') return 0.5;
  if (p === 'bottom') return 0.84;
  if (p === 'auto' && L && L.mode === 'split') { const r = clamp(L.split_ratio || 0.62, 0.2, 0.8); return L.cam_top ? 1 - r : r; }
  return +s.position || 0.72;
}
function drawSubs(g, W, H, t) {
  const s = E.subs, ws = previewWords();
  if (!ws || !ws.length) return;
  const per = Math.max(1, s.words | 0);
  const key = ws.length + ':' + per + ':' + (ws[0] && ws[0].s);
  if (E._chKey !== key || E._chWs !== ws) { E._chKey = key; E._chWs = ws; E._ch = wordChunks(ws, per); }
  const chunks = E._ch;
  let idx = ws.findIndex(w => t >= w.s && t < w.e);
  let ci = chunks.findIndex(c => { const a = ws[c[0]].s, last = ws[c[c.length - 1]]; const nxt = chunks[chunks.indexOf(c) + 1]; const end = Math.min(last.e + 0.35, nxt ? ws[nxt[0]].s : 1e9); return t >= a && t < end; });
  if (ci < 0) return;
  const chunk = chunks[ci];
  if (idx < 0 || !chunk.includes(idx)) { idx = -1; for (const j of chunk) if (ws[j].s <= t) idx = j; }
  const k = H / 1920, size = s.size * k, eff = s.effect || (s.pop === false ? 'color' : 'pop');
  g.font = `${s.italic ? 'italic ' : ''}800 ${size}px "${cssFont(s.font)}", Montserrat, sans-serif`;
  g.textAlign = 'left'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  const toks = chunk.map(j => s.uppercase ? ws[j].w.toUpperCase() : ws[j].w);
  const space = g.measureText(' ').width;
  const maxW = W * 0.86, lines = [[]];
  let lw = 0;
  toks.forEach((tk, j) => { const w = g.measureText(tk).width; if (lw + w > maxW && lines[lines.length - 1].length) { lines.push([]); lw = 0; } lines[lines.length - 1].push(j); lw += w + space; });
  const lh = size * 1.18, y0 = subY(s, E.layout) * H - (lines.length - 1) * lh / 2;
  lines.forEach((ln, li) => {
    const tw = ln.reduce((a, j) => a + g.measureText(toks[j]).width, 0) + space * (ln.length - 1);
    let x = (W - tw) / 2;
    ln.forEach(j => {
      const wi = chunk[j], active = wi === idx, w = g.measureText(toks[j]).width, y = y0 + li * lh;
      if (eff === 'reveal' && idx >= 0 && wi > idx) { x += w + space; return; }
      g.save();
      const cx = x + w / 2;
      if (active && (eff === 'pop' || eff === 'box')) { const sc = eff === 'pop' ? 1.1 : 1.05; g.translate(cx, y); g.scale(sc, sc); g.translate(-cx, -y); }
      if (active && eff === 'bounce') { const p = t - ws[wi].s, sy = p < 0.07 ? 1 + 0.22 * p / 0.07 : p < 0.17 ? 1.22 - 0.22 * (p - 0.07) / 0.1 : 1; g.translate(cx, y); g.scale(1 + (sy - 1) * 0.35, sy); g.translate(-cx, -y); }
      if (active && eff === 'box') {
        const pad = Math.max(6 * k * 2, size * 0.16);
        g.fillStyle = s.box_color || '#FF3B6B'; roundRect(g, x - pad, y - size * 0.62, w + pad * 2, size * 1.24, size * 0.18); g.fill();
        g.fillStyle = (s.highlight || '').toLowerCase() === (s.box_color || '').toLowerCase() ? s.color : s.highlight;
        g.fillText(toks[j], x, y);
      } else {
        if (active && eff === 'glow') { g.shadowColor = s.highlight; g.shadowBlur = size * 0.45; g.lineWidth = (s.outline_w * k + 5 * k) * 2; g.strokeStyle = s.highlight; g.strokeText(toks[j], x, y); g.shadowBlur = 0; }
        else if (s.outline_w > 0) { g.lineWidth = s.outline_w * k * 2; g.strokeStyle = s.outline; g.strokeText(toks[j], x, y); }
        g.fillStyle = active && eff !== 'glow' ? s.highlight : s.color;
        g.fillText(toks[j], x, y);
      }
      g.restore();
      x += w + space;
    });
  });
}

/* ------------------------------------------------------------------ montage presets ("красивый монтаж") */
const MONTAGE = [
  ['Классика', { font: 'Montserrat', effect: 'pop', color: '#FFFFFF', highlight: '#FFD43B', outline: '#000000', outline_w: 5, words: 3, size: 74, uppercase: true }],
  ['Хайп-бокс', { font: 'Montserrat Black', effect: 'box', color: '#FFFFFF', highlight: '#FFFFFF', box_color: '#FF3B6B', outline: '#000000', outline_w: 4, words: 2, size: 80, uppercase: true }],
  ['Неон', { font: 'Montserrat', effect: 'glow', color: '#FFFFFF', highlight: '#3DF2FF', outline: '#1A0B3A', outline_w: 4, words: 3, size: 74, uppercase: true }],
  ['Одно слово', { font: 'Impact', effect: 'pop', color: '#FFFFFF', highlight: '#FFE600', outline: '#000000', outline_w: 7, words: 1, size: 112, uppercase: true }],
  ['Караоке', { font: 'Arial Black', effect: 'reveal', color: '#FFFFFF', highlight: '#B6FF3B', outline: '#0A0A0A', outline_w: 5, words: 4, size: 68, uppercase: true }],
  ['Прыжок', { font: 'Roboto', effect: 'bounce', color: '#FFFFFF', highlight: '#FFB020', outline: '#000000', outline_w: 5, words: 3, size: 78, uppercase: true }],
  ['Подкаст', { font: 'Segoe UI Black', effect: 'box', color: '#FFFFFF', highlight: '#0A0A0A', box_color: '#FFFFFF', outline: '#000000', outline_w: 3, words: 4, size: 64, uppercase: false }],
  ['Минимал', { font: 'Inter', effect: 'color', color: '#FFFFFF', highlight: '#9FC3FF', outline: '#000000', outline_w: 3, words: 4, size: 60, uppercase: false }],
];
const EFFECTS = [['color', 'Цвет'], ['pop', 'Пружинка'], ['box', 'Плашка'], ['glow', 'Свечение'], ['bounce', 'Прыжок'], ['reveal', 'Появление']];
function presetCard(p, i) {
  const s = p[1], ff = cssFont(s.font);
  const act = s.effect === 'box' ? `<span style="background:${s.box_color};color:${s.highlight === s.box_color ? s.color : s.highlight};padding:0 5px;border-radius:5px">ГД</span>`
    : s.effect === 'glow' ? `<span style="color:${s.color};text-shadow:0 0 8px ${s.highlight},0 0 3px ${s.highlight}">ГД</span>`
      : `<span style="color:${s.highlight};-webkit-text-stroke:${Math.min(4, s.outline_w * .6)}px ${s.outline};paint-order:stroke">ГД</span>`;
  const rest = s.effect === 'reveal' ? '<span style="opacity:.25">ЕЖ</span>' : '';
  return `<button class="mpreset" data-pr="${i}"><span class="mp-prev" style="font-family:'${esc(ff)}',Montserrat;font-weight:800">
    <span style="color:${s.color};-webkit-text-stroke:${Math.min(4, s.outline_w * .6)}px ${s.outline};paint-order:stroke">${s.uppercase ? 'АБВ' : 'Абв'}</span> ${act} ${rest}</span><b>${p[0]}</b></button>`;
}

/* ------------------------------------------------------------------ subtitles tab */
function tabSubs() {
  const s = E.subs, b = $('#pbody'), mm = activeMoment(), T = E.title, pb = (E.fx.progress_bar = E.fx.progress_bar || { enabled: false, color: '#FFFFFF', height: 10 });
  b.innerHTML = `<label class="tg" style="margin-bottom:4px"><span class="sw"><input type="checkbox" id="sen" ${s.enabled ? 'checked' : ''}><i></i></span>Караоке-субтитры <span class="sub">подсветка текущего слова</span></label>
    <div class="sec-t">${ic('star', 13)}Стили монтажа</div>
    <div class="mpresets">${MONTAGE.map(presetCard).join('')}</div>

    <div class="sec-t">${ic('edit', 13)}Текст субтитров ${mm ? `<span class="chip">${esc((mm.title || 'момент').slice(0, 26))}</span>` : ''}</div>
    <div id="subed"></div>

    <div class="sec-t">${ic('font', 13)}Вид</div>
    <div class="stack">
      <div class="field"><label>Шрифт</label>${fontSelect('sfont', s.font, 'inp')}</div>
      <div class="field"><label>Анимация активного слова</label><div class="seg wrap" id="seff">${EFFECTS.map(x => `<button data-v="${x[0]}" class="${(s.effect || 'pop') === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div>
      <div class="row">${[['color', 'Текст'], ['highlight', 'Активное'], ['outline', 'Обводка'], ['box_color', s.effect === 'glow' ? 'Свечение' : 'Плашка']].map(c =>
    `<div class="field" style="flex:1"><label>${c[1]}</label><input type="color" data-c="${c[0]}" value="${s[c[0]] || '#FF3B6B'}" style="width:100%"></div>`).join('')}</div>
      ${slider('size', 'Размер', 40, 140, 1, s.size, v => v)}
      ${slider('outline_w', 'Толщина обводки', 0, 12, 0.5, s.outline_w, v => v)}
      ${slider('words', 'Слов на экране', 1, 6, 1, s.words, v => v)}
      <div class="field"><label>Где субтитры</label><div class="seg wrap" id="splace">${[['auto', 'Авто'], ['top', 'Сверху'], ['middle', 'По центру'], ['bottom', 'Снизу'], ['custom', 'Своя высота']].map(x =>
        `<button data-v="${x[0]}" class="${(s.place || 'auto') === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
        <span class="hint">«Авто» в раскладке «Игра + вебка» ставит субтитры на стык игры и вебки, чтобы они не закрывали лицо.</span></div>
      <div class="${(s.place || 'auto') === 'custom' || ((s.place || 'auto') === 'auto' && E.layout.mode !== 'split') ? '' : 'hidden'}" id="sposf">${slider('position', 'Высота', 0.15, 0.92, 0.01, s.position, v => Math.round(v * 100) + '%')}</div>
      <div class="row wrap" style="gap:14px"><label class="tg"><span class="sw"><input type="checkbox" id="sup" ${s.uppercase ? 'checked' : ''}><i></i></span>ЗАГЛАВНЫЕ</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="sit" ${s.italic ? 'checked' : ''}><i></i></span><i>Курсив</i></label></div>
    </div>

    <div class="sec-t" style="margin-top:22px">${ic('bolt', 13)}Эффекты</div>
    <div class="stack">
      <label class="tg"><span class="sw"><input type="checkbox" id="pbon" ${pb.enabled ? 'checked' : ''}><i></i></span>Полоса прогресса <span class="sub">держит досмотр</span>
        <input type="color" id="pbcol" value="${pb.color || '#FFFFFF'}" style="width:28px;height:24px;margin-left:auto"></label>
    </div>

    <div class="sec-t" style="margin-top:22px">${ic('type', 13)}Заголовок на видео</div>
    <div class="stack" id="ttlbox">
      <label class="tg"><span class="sw"><input type="checkbox" id="ten" ${T.enabled ? 'checked' : ''}><i></i></span>Показывать заголовок <span class="sub">в размытой зоне</span></label>
      <div class="field"><label>Текст</label><div class="seg" id="tsrc">${[['clip', 'Тема фрагмента'], ['video', 'Название видео'], ['custom', 'Свой']].map(x => `<button data-v="${x[0]}" class="${(T.source || 'clip') === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
        <span class="hint">«Тема фрагмента» — заголовок момента (его можно переписать во вкладке «Моменты»). Если его нет — название видео.</span></div>
      <input class="inp ${T.source === 'custom' ? '' : 'hidden'}" id="tcustom" value="${esc(T.custom || '{video}')}" placeholder="{video} — {clip}">
      ${mm ? `<div class="field"><label>${ic('edit', 12)}Свой заголовок этого клипа <span class="muted">— пусто = как выбрано выше</span></label>
        <textarea class="inp" id="tclip" rows="2" placeholder="${esc(titleText({ ...mm, title_text: '' }) || 'Например: ОН НЕ ОЖИДАЛ ТАКОГО 😱')}">${esc(mm.title_text || '')}</textarea></div>` : ''}
      <div class="field"><label>Шрифт заголовка</label>${fontSelect('tfont', T.font || 'Montserrat')}</div>
      <div class="row"><div class="seg" id="tpos"><button data-v="bottom" class="${T.position !== 'top' ? 'on' : ''}">Снизу</button><button data-v="top" class="${T.position === 'top' ? 'on' : ''}">Сверху</button></div>
        <div class="seg" id="tsty">${[['shadow', 'Тень'], ['box', 'Плашка'], ['outline', 'Обводка']].map(x => `<button data-v="${x[0]}" class="${(T.style || 'shadow') === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
        <input type="color" id="tcol" value="${T.color || '#FFFFFF'}" style="width:30px;height:28px"></div>
      <div id="tsz">${slider('size', 'Размер', 32, 110, 1, T.size || 72, v => v)}</div>
      <label class="tg"><span class="sw"><input type="checkbox" id="tup" ${T.uppercase ? 'checked' : ''}><i></i></span>ЗАГЛАВНЫЕ</label>
    </div>`;
  // style
  $$('[data-pr]', b).forEach(x => x.onclick = () => { Object.assign(s, MONTAGE[+x.dataset.pr][1]); saveLook(); tabSubs(); });
  $('#sen').onchange = e => { s.enabled = e.target.checked; saveLook(); };
  bindFontSelect($('#sfont'), v => { s.font = v; saveLook(); });
  $$('#seff button', b).forEach(x => x.onclick = () => { s.effect = x.dataset.v; s.pop = s.effect === 'pop'; saveLook(); tabSubs(); });
  $$('[data-c]', b).forEach(c => c.oninput = () => { s[c.dataset.c] = c.value; saveLook(); });
  bindSliders(b, s,{ size: v => v, outline_w: v => v, words: v => v, position: v => Math.round(v * 100) + '%' }, saveLook);
  $('#sup').onchange = e => { s.uppercase = e.target.checked; saveLook(); };
  $('#sit').onchange = e => { s.italic = e.target.checked; saveLook(); };
  $('#pbon').onchange = e => { pb.enabled = e.target.checked; saveLook(); };
  $('#pbcol').oninput = e => { pb.color = e.target.value; saveLook(); };
  // title (its size slider is bound separately: it must not write into the subtitle style)
  bindSliders($('#tsz'), T, { size: v => v }, saveLook);
  $('#ten').onchange = e => { T.enabled = e.target.checked; saveLook(); };
  $$('#tsrc button').forEach(x => x.onclick = () => { T.source = x.dataset.v; $$('#tsrc button').forEach(q => q.classList.toggle('on', q === x)); $('#tcustom').classList.toggle('hidden', T.source !== 'custom'); saveLook(); });
  $('#tcustom').oninput = e => { T.custom = e.target.value; saveLook(); };
  if ($('#tclip')) $('#tclip').oninput = e => { mm.title_text = e.target.value; if (e.target.value.trim() && !T.enabled) { T.enabled = true; $('#ten').checked = true; } saveLook(); };
  bindFontSelect($('#tfont'), v => { T.font = v; saveLook(); });
  $$('#splace button').forEach(x => x.onclick = () => {
    s.place = x.dataset.v; $$('#splace button').forEach(q => q.classList.toggle('on', q === x));
    $('#sposf').classList.toggle('hidden', !(s.place === 'custom' || (s.place === 'auto' && E.layout.mode !== 'split')));
    E.dirty = true; saveLook();
  });
  $$('#tpos button').forEach(x => x.onclick = () => { T.position = x.dataset.v; $$('#tpos button').forEach(q => q.classList.toggle('on', q === x)); saveLook(); });
  $$('#tsty button').forEach(x => x.onclick = () => { T.style = x.dataset.v; $$('#tsty button').forEach(q => q.classList.toggle('on', q === x)); saveLook(); });
  $('#tcol').oninput = e => { T.color = e.target.value; saveLook(); };
  $('#tup').onchange = e => { T.uppercase = e.target.checked; saveLook(); };
  subEditor($('#subed'));
  if (mm) loadWords(mm);
}

/* manual subtitle editor for the active moment */
function subEditor(el) {
  const mm = activeMoment();
  if (!mm) { el.innerHTML = `<p class="hint">Выберите момент во вкладке «Моменты» — здесь появится его текст.</p>`; return; }
  const running = S.jobs.find(j => j.meta?.retranscribe && j.project_id === E.p.id && (j.status === 'running' || j.status === 'queued'));
  const models = `<select class="inp sm" id="rtm" style="width:auto">${WHISPER_MODELS.filter(m => ['medium', 'large-v3-turbo', 'large-v3'].includes(m[0])).map(m => `<option value="${m[0]}" ${m[0] === 'large-v3-turbo' ? 'selected' : ''}>${m[1]}</option>`).join('')}</select>`;
  const retr = `<div class="row" style="gap:6px">${models}<button class="btn sm" id="rtgo" ${running ? 'disabled' : ''}>${running ? '<span class="spin"></span>' + Math.round(running.progress * 100) + '%' : ic('mic', 13) + 'Распознать точнее'}</button></div>`;
  if (!mm.subs) {
    const n = E.words.length;
    el.innerHTML = `<div class="subinfo">${ic('mic', 15)}<div style="flex:1"><b>${n ? `Распознано слов: ${n}` : E.p.has_transcript ? 'В этом месте речи нет' : 'Речь ещё не распознана'}</b>
      <span class="hint">${n ? 'Субтитры берутся из распознавания. Исправьте ошибки вручную или распознайте этот кусок более точной моделью.' : 'Распознайте речь этого клипа или напишите текст сами.'}</span></div></div>
      <div class="row wrap" style="gap:6px;margin-top:8px">${n ? `<button class="btn sm pri" id="sedit">${ic('edit', 13)}Редактировать текст</button>` : ''}
      <button class="btn sm" id="snew">${ic('plus', 13)}Написать с нуля</button></div>
      <div class="row" style="margin-top:8px;justify-content:space-between"><span class="hint">Модель для этого клипа:</span>${retr}</div>`;
    if ($('#sedit', el)) $('#sedit', el).onclick = async () => {
      const lines = await api.lines_from_transcript(E.p.id, mm.start, mm.end, Math.max(2, E.subs.words + 1));
      mm.subs = lines.length ? lines : [{ s: mm.start, e: Math.min(mm.end, mm.start + 2), text: '' }];
      saveMoments(); subEditor(el);
    };
    $('#snew', el).onclick = () => { const t = clamp(E.v.currentTime, mm.start, mm.end - 0.5); mm.subs = [{ s: +t.toFixed(2), e: +Math.min(mm.end, t + 2).toFixed(2), text: '' }]; saveMoments(); subEditor(el); setTimeout(() => $('.sline textarea', el)?.focus(), 30); };
  } else {
    mm.subs.sort((a, b) => a.s - b.s);
    el.innerHTML = `<div class="slines">${mm.subs.map((l, i) => `<div class="sline" data-i="${i}">
        <div class="st"><button class="btn sm icon ghost" data-a="go" title="Перейти">${ic('play', 11)}</button><input class="inp sm" data-k="s" value="${fmtT(l.s, true)}"><input class="inp sm" data-k="e" value="${fmtT(l.e, true)}"></div>
        <textarea class="inp" rows="1" data-k="text" placeholder="Текст строки…">${esc(l.text)}</textarea>
        <div class="sa"><button class="btn sm icon ghost" data-a="here" title="Начало строки = текущее место">[</button><button class="btn sm icon ghost" data-a="split" title="Разделить строку пополам">${ic('split', 12)}</button><button class="btn sm icon ghost danger" data-a="del" title="Удалить строку">${ic('x', 12)}</button></div></div>`).join('')}</div>
      <div class="row wrap" style="gap:6px;margin-top:8px"><button class="btn sm" id="sadd">${ic('plus', 13)}Строка здесь</button>
        <div class="seg"><button id="sm2" title="Все строки раньше на 0.2 с">−0.2 с</button><button id="sp2" title="Все строки позже на 0.2 с">+0.2 с</button></div>
        <div style="flex:1"></div><button class="btn sm ghost danger" id="sreset" title="Вернуть распознанный текст">${ic('refresh', 13)}Сбросить</button></div>
      <p class="hint" style="margin-top:6px">${ic('info', 11)} Свой текст идёт в рендер вместо распознанного. Время строк — от начала видео.</p>
      <div class="row" style="margin-top:8px;justify-content:space-between"><span class="hint">Перераспознать кусок:</span>${retr}</div>`;
    const L = mm.subs;
    el.querySelectorAll('textarea').forEach(t => { const fit = () => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }; fit(); t.addEventListener('input', fit); });
    el.oninput = e => { const r = e.target.closest('.sline'); if (!r || e.target.dataset.k !== 'text') return; L[+r.dataset.i].text = e.target.value; saveMoments(); };
    el.onchange = e => {
      const r = e.target.closest('.sline'); if (!r) return; const k = e.target.dataset.k; if (k !== 's' && k !== 'e') return;
      const v = parseT(e.target.value); if (v == null) return;
      L[+r.dataset.i][k] = +v.toFixed(2); saveMoments(); subEditor(el);
    };
    el.onclick = e => {
      const r = e.target.closest('.sline'); const a = e.target.closest('[data-a]')?.dataset.a; if (!r || !a) return;
      const i = +r.dataset.i, l = L[i];
      if (a === 'go') { E.v.currentTime = l.s; }
      if (a === 'here') { l.s = +E.v.currentTime.toFixed(2); if (l.e <= l.s) l.e = +(l.s + 1.5).toFixed(2); saveMoments(); subEditor(el); }
      if (a === 'del') { L.splice(i, 1); if (!L.length) delete mm.subs; saveMoments(); subEditor(el); }
      if (a === 'split') {
        const ws = l.text.split(/\s+/).filter(Boolean); if (ws.length < 2) return;
        const h = Math.ceil(ws.length / 2), mid = +(l.s + (l.e - l.s) * h / ws.length).toFixed(2);
        L.splice(i, 1, { s: l.s, e: mid, text: ws.slice(0, h).join(' ') }, { s: mid, e: l.e, text: ws.slice(h).join(' ') });
        saveMoments(); subEditor(el);
      }
    };
    $('#sadd', el).onclick = () => {
      const t = +clamp(E.v.currentTime, mm.start, mm.end - 0.3).toFixed(2);
      const nxt = L.find(x => x.s > t);
      L.push({ s: t, e: +Math.min(mm.end, nxt ? nxt.s : t + 2, t + 2).toFixed(2), text: '' });
      saveMoments(); subEditor(el);
      const i = L.sort((a, b) => a.s - b.s).findIndex(x => x.s === t); setTimeout(() => el.querySelectorAll('.sline textarea')[i]?.focus(), 30);
    };
    const shift = d => { L.forEach(x => { x.s = +Math.max(0, x.s + d).toFixed(2); x.e = +Math.max(x.s + 0.1, x.e + d).toFixed(2); }); saveMoments(); subEditor(el); };
    $('#sm2', el).onclick = () => shift(-0.2);
    $('#sp2', el).onclick = () => shift(0.2);
    $('#sreset', el).onclick = async () => { if (await confirmBox('Сбросить свой текст?', 'Субтитры снова будут браться из распознавания речи.', 'Сбросить')) { delete mm.subs; saveMoments(); subEditor(el); } };
  }
  const go = $('#rtgo', el);
  if (go) go.onclick = async () => {
    if (S.settings.whisper_engine !== 'api' && !S.boot.whisper) return toast('err', 'Whisper не установлен — включите «Через API» в Настройках');
    await api.retranscribe(E.p.id, mm.start, mm.end, $('#rtm', el).value);
    toast('info', 'Распознаю речь клипа — модель скачается при первом запуске'); pollJobs();
    setTimeout(() => E && E.tab === 'subs' && subEditor(el), 700);
  };
}

/* ------------------------------------------------------------------ text layers */
const TEXT_STYLES = [['outline', 'Обводка'], ['box', 'Плашка'], ['shadow', 'Тень'], ['glow', 'Свечение'], ['plain', 'Без']];
const TEXT_ANIMS = [['none', 'Нет'], ['fade', 'Плавно'], ['pop', 'Pop'], ['slide', 'Снизу'], ['type', 'Печать']];
const TEXT_PRESETS = [
  ['Хук сверху', { text: 'ДОСМОТРИ ДО КОНЦА', y: 0.13, size: 76, style: 'box', box_color: '#FF3B6B', anim: 'pop', start: 0, end: 3.5 }],
  ['Подпишись', { text: 'Подпишись 👉', y: 0.86, size: 64, style: 'glow', box_color: '#3B82F6', anim: 'slide', start: -6, end: 0, uppercase: false }],
  ['Часть N', { text: 'ЧАСТЬ 1', x: 0.5, y: 0.08, size: 58, style: 'box', box_color: '#000000', anim: 'fade', start: 0, end: 0 }],
  ['Вопрос в чат', { text: 'А ты бы как поступил?', y: 0.8, size: 62, style: 'shadow', anim: 'type', start: -5, end: 0, uppercase: false }],
];
function newText(o = {}) {
  return { id: uid(), text: 'Ваш текст', x: 0.5, y: 0.2, size: 84, font: 'Montserrat Black', color: '#FFFFFF', outline_color: '#000000', box_color: '#3B82F6', style: 'outline', anim: 'pop', start: 0, end: 0, uppercase: true, ...o };
}
function allTexts() {
  const mm = activeMoment();
  return [...((mm && mm.texts) || []).map(t => ({ t, all: false })), ...(E.texts || []).map(t => ({ t, all: true }))];
}
function textVisible(t, rel, dur) {
  const a = Math.max(0, +t.start || 0), b = +t.end > a ? Math.min(+t.end, dur) : dur;
  return rel >= a && rel < b ? { a, b } : null;
}
function drawTexts(g, W, H, rel, dur) {
  E.textBoxes = [];
  const k = H / 1920;
  for (const { t } of allTexts()) {
    const raw = String(t.text || '').trim(); if (!raw) continue;
    const vis = textVisible(t, rel, dur); if (!vis) continue;
    const lt = rel - vis.a, left = vis.b - rel;
    let alpha = 1, sc = 1, dy = 0, shown = t.uppercase ? raw.toUpperCase() : raw;
    if (t.anim === 'fade' || t.anim === 'slide') alpha = Math.min(1, lt / 0.25, left / 0.25);
    if (t.anim === 'slide') dy = (1 - Math.min(1, lt / 0.26)) * H * 0.05;
    if (t.anim === 'pop') { alpha = Math.min(1, lt / 0.12, left / 0.2); sc = lt < 0.18 ? 0.4 + 0.72 * lt / 0.18 : lt < 0.28 ? 1.12 - 0.12 * (lt - 0.18) / 0.1 : 1; }
    if (t.anim === 'type') { const ws = shown.split(' '); const step = Math.min(0.18, Math.max(0.06, 1.2 / ws.length)); shown = ws.slice(0, Math.min(ws.length, Math.floor(lt / step) + 1)).join(' '); }
    const size = (+t.size || 80) * k, x = (+t.x || 0.5) * W, y = (t.y ?? 0.2) * H + dy;
    g.save(); g.globalAlpha = clamp(alpha, 0, 1);
    g.font = `${t.italic ? 'italic ' : ''}800 ${size}px "${cssFont(t.font)}", Montserrat, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const lines = shown.split('\n'), lh = size * 1.15, full = (t.uppercase ? raw.toUpperCase() : raw).split('\n');
    const bw = Math.max(...full.map(l => g.measureText(l).width)), bh = lh * full.length;
    if (sc !== 1) { g.translate(x, y); g.scale(sc, sc); g.translate(-x, -y); }
    lines.forEach((ln, i) => {
      const yy = y - (lines.length - 1) * lh / 2 + i * lh, w = g.measureText(ln).width;
      if (t.style === 'box') { const p = Math.max(10 * k, size * 0.22); g.fillStyle = t.box_color || '#000'; roundRect(g, x - w / 2 - p, yy - lh / 2 - p * 0.35, w + p * 2, lh + p * 0.7, size * 0.16); g.fill(); }
      if (t.style === 'shadow') { g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = size * 0.2; g.shadowOffsetY = size * 0.07; }
      if (t.style === 'glow') { g.shadowColor = t.box_color || '#3B82F6'; g.shadowBlur = size * 0.5; g.lineWidth = size * 0.15; g.strokeStyle = t.box_color || '#3B82F6'; g.strokeText(ln, x, yy); g.shadowBlur = 0; }
      if (t.style === 'outline' || t.style === 'glow') { g.lineWidth = size * 0.15; g.strokeStyle = t.outline_color || '#000'; if (t.style === 'outline') g.strokeText(ln, x, yy); }
      g.fillStyle = t.color || '#fff'; g.fillText(ln, x, yy);
    });
    g.restore();
    E.textBoxes.push({ t, x: x - bw / 2 - 10, y: y - bh / 2 - 10, w: bw + 20, h: bh + 20 });
    if (E.tab === 'text' && E.textSel === t.id) { g.save(); g.strokeStyle = '#3B82F6'; g.setLineDash([6, 4]); g.lineWidth = 2; g.strokeRect(x - bw / 2 - 10, y - bh / 2 - 10, bw + 20, bh + 20); g.restore(); }
  }
}
function drawProgress(g, W, H, rel, dur) {
  const pb = E.fx && E.fx.progress_bar;
  if (!pb || !pb.enabled || !dur) return;
  const h = Math.max(2, (pb.height || 10) * H / 1920);
  g.fillStyle = pb.color || '#fff'; g.fillRect(0, pb.position === 'top' ? 0 : H - h, W * clamp(rel / dur, 0, 1), h);
}
function bindPreviewDrag() {
  const cv = $('#pv'); if (!cv) return;
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * cv.width, (e.clientY - r.top) / r.height * cv.height]; };
  cv.addEventListener('mousemove', e => { const [x, y] = pos(e); cv.style.cursor = (E && E.textBoxes || []).some(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) ? 'move' : ''; });
  cv.addEventListener('mousedown', e => {
    if (!E) return;
    const [x0, y0] = pos(e);
    const hit = [...(E.textBoxes || [])].reverse().find(b => x0 >= b.x && x0 <= b.x + b.w && y0 >= b.y && y0 <= b.y + b.h);
    if (!hit) return;
    e.preventDefault();
    const t = hit.t, sx = t.x, sy = t.y;
    if (E.textSel !== t.id || E.tab !== 'text') { E.textSel = t.id; E.tab = 'text'; drawPanel(); }
    const mv = ev => { E.dirty = true; const [x, y] = pos(ev); t.x = +clamp(sx + (x - x0) / cv.width, 0.05, 0.95).toFixed(3); t.y = +clamp(sy + (y - y0) / cv.height, 0.03, 0.97).toFixed(3); };
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); saveLook(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}
function tabText() {
  const b = $('#pbody'), mm = activeMoment(), items = allTexts();
  const sel = items.find(x => x.t.id === E.textSel) || null;
  b.innerHTML = `<div class="row" style="margin-bottom:10px"><b style="font-weight:600">Текст на видео</b><div style="flex:1"></div><button class="btn sm pri" id="tadd">${ic('plus', 13)}Текст</button></div>
    <div class="row wrap" style="gap:5px;margin-bottom:12px">${TEXT_PRESETS.map((p, i) => `<button class="chip btnchip" data-tp="${i}">${ic('plus', 10)}${p[0]}</button>`).join('')}</div>
    ${items.length ? `<div class="txlist">${items.map(({ t, all }) => `<div class="txitem ${t.id === E.textSel ? 'on' : ''}" data-id="${t.id}">
      <span class="txprev" style="font-family:'${esc(cssFont(t.font))}';color:${esc(t.color)};${t.style === 'box' ? `background:${esc(t.box_color)}` : ''}">Aa</span>
      <div style="flex:1;min-width:0"><b>${esc(String(t.text || '').split('\n')[0] || '(пусто)')}</b><span class="hint">${all ? 'на все клипы' : 'этот клип'} · ${fmtT(t.start || 0, true)} – ${+t.end > 0 ? fmtT(t.end, true) : 'конец'}</span></div>
      <button class="btn sm icon ghost danger" data-del="${t.id}" title="Удалить">${ic('trash', 13)}</button></div>`).join('')}</div>`
      : `<div class="empty" style="padding:30px 10px"><div class="art">${ic('text', 26)}</div><b>Текста пока нет</b>Добавьте заголовок-хук, призыв подписаться или любую надпись.<br>Её можно двигать мышкой прямо на превью.</div>`}
    <div id="txed"></div>`;
  const add = o => {
    const t = newText(o);
    if (t.start < 0) { t.start = Math.max(0, clipDur() + t.start); }
    if (!mm) E.texts.push(t); else (mm.texts = mm.texts || []).push(t);
    E.textSel = t.id; saveLook(); tabText();
  };
  $('#tadd').onclick = () => add({ start: +relTime().toFixed(1) });
  $$('[data-tp]', b).forEach(x => x.onclick = () => add(TEXT_PRESETS[+x.dataset.tp][1]));
  $$('.txitem', b).forEach(x => x.onclick = e => {
    const d = e.target.closest('[data-del]');
    if (d) { const mm2 = activeMoment(); if (mm2 && mm2.texts) mm2.texts = mm2.texts.filter(q => q.id !== d.dataset.del); E.texts = E.texts.filter(q => q.id !== d.dataset.del); if (E.textSel === d.dataset.del) E.textSel = null; saveLook(); tabText(); return; }
    E.textSel = x.dataset.id; const it = allTexts().find(q => q.t.id === x.dataset.id); if (it && mm) E.v.currentTime = mm.start + (+it.t.start || 0) + 0.05; tabText();
  });
  if (sel) textEditor($('#txed'), sel.t, sel.all);
}
function textEditor(el, t, all) {
  const mm = activeMoment();
  el.innerHTML = `<div class="card tight" style="margin-top:12px"><div class="stack">
    <textarea class="inp" id="xtext" rows="2" placeholder="Текст (Enter — новая строка)">${esc(t.text)}</textarea>
    <div class="grid2"><div class="field"><label>Шрифт</label>${fontSelect('xfont', t.font)}</div>
      <div class="field"><label>Цвета</label><div class="row" style="gap:5px"><input type="color" id="xcol" value="${t.color}" title="Текст"><input type="color" id="xoc" value="${t.outline_color || '#000000'}" title="Обводка"><input type="color" id="xbc" value="${t.box_color || '#3B82F6'}" title="Плашка / свечение"></div></div></div>
    <div class="field"><label>Оформление</label><div class="seg wrap" id="xsty">${TEXT_STYLES.map(x => `<button data-v="${x[0]}" class="${t.style === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div>
    <div class="field"><label>Появление</label><div class="seg wrap" id="xan">${TEXT_ANIMS.map(x => `<button data-v="${x[0]}" class="${t.anim === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div>
    ${slider('size', 'Размер', 30, 180, 1, t.size, v => v)}
    <div class="row" style="align-items:flex-start;gap:14px"><div class="field"><label>Позиция</label><div class="pos9" id="xpos">${[[.5, .1], [.5, .2], [.5, .3], [.25, .5], [.5, .5], [.75, .5], [.5, .7], [.5, .8], [.5, .9]].map(p => `<button data-p="${p}" class="${Math.abs(t.x - p[0]) < .05 && Math.abs(t.y - p[1]) < .05 ? 'on' : ''}"></button>`).join('')}</div></div>
      <p class="hint" style="margin-top:22px">Или перетащите текст мышкой прямо на превью телефона.</p></div>
    <div class="grid2"><div class="field"><label>Появляется, с</label><div class="row" style="gap:4px"><input class="inp sm" id="xs" type="number" step="0.1" min="0" value="${+t.start || 0}"><button class="btn sm icon ghost" id="xsn" title="= текущее место">[</button></div></div>
      <div class="field"><label>Исчезает, с <span class="muted">(0 = до конца)</span></label><div class="row" style="gap:4px"><input class="inp sm" id="xe" type="number" step="0.1" min="0" value="${+t.end || 0}"><button class="btn sm icon ghost" id="xen" title="= текущее место">]</button></div></div></div>
    <div class="row wrap" style="gap:14px"><label class="tg"><span class="sw"><input type="checkbox" id="xup" ${t.uppercase ? 'checked' : ''}><i></i></span>ЗАГЛАВНЫЕ</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="xall" ${all ? 'checked' : ''}><i></i></span>На все клипы проекта</label></div>
    <button class="btn sm ghost" id="xdup">${ic('copy', 13)}Дублировать</button>
  </div></div>`;
  const upd = () => { saveLook(); const it = $(`.txitem[data-id="${t.id}"] b`); if (it) it.textContent = String(t.text || '').split('\n')[0] || '(пусто)'; };
  $('#xtext').oninput = e => { t.text = e.target.value; upd(); };
  bindFontSelect($('#xfont'), v => { t.font = v; upd(); });
  $('#xcol').oninput = e => { t.color = e.target.value; upd(); };
  $('#xoc').oninput = e => { t.outline_color = e.target.value; upd(); };
  $('#xbc').oninput = e => { t.box_color = e.target.value; upd(); };
  $$('#xsty button').forEach(x => x.onclick = () => { t.style = x.dataset.v; $$('#xsty button').forEach(q => q.classList.toggle('on', q === x)); upd(); });
  $$('#xan button').forEach(x => x.onclick = () => { t.anim = x.dataset.v; $$('#xan button').forEach(q => q.classList.toggle('on', q === x)); upd(); if (mm) E.v.currentTime = mm.start + (+t.start || 0); });
  bindSliders(el, t, { size: v => v }, upd);
  $$('#xpos button').forEach(x => x.onclick = () => { const [px, py] = x.dataset.p.split(',').map(Number); t.x = px; t.y = py; $$('#xpos button').forEach(q => q.classList.toggle('on', q === x)); upd(); });
  $('#xs').onchange = e => { t.start = Math.max(0, +e.target.value || 0); upd(); tabText(); };
  $('#xe').onchange = e => { t.end = Math.max(0, +e.target.value || 0); upd(); tabText(); };
  $('#xsn').onclick = () => { t.start = +relTime().toFixed(1); upd(); tabText(); };
  $('#xen').onclick = () => { t.end = +relTime().toFixed(1); upd(); tabText(); };
  $('#xup').onchange = e => { t.uppercase = e.target.checked; upd(); };
  $('#xall').onchange = e => {
    const m = activeMoment();
    if (e.target.checked) { if (m && m.texts) m.texts = m.texts.filter(q => q !== t); if (!E.texts.includes(t)) E.texts.push(t); }
    else { E.texts = E.texts.filter(q => q !== t); if (m) (m.texts = m.texts || []).push(t); else E.texts.push(t); }
    saveLook(); tabText();
  };
  $('#xdup').onclick = () => {
    const c = { ...JSON.parse(JSON.stringify(t)), id: uid(), y: Math.min(0.95, (t.y || 0.2) + 0.08) };
    const m = activeMoment();
    if (all || !m) E.texts.push(c); else m.texts.push(c);
    E.textSel = c.id; saveLook(); tabText();
  };
}

/* ------------------------------------------------------------------ background music */
const MUSIC_LINKS = [
  ['TikTok Commercial Music Library', 'https://ads.tiktok.com/business/creativecenter/music/pc/en', 'Треки, разрешённые для TikTok, в том числе для бизнес-аккаунтов', 'для TikTok'],
  ['YouTube Audio Library', 'https://www.youtube.com/audiolibrary', 'Бесплатная фонотека YouTube Studio. У части треков нужна подпись автора', 'бесплатно'],
  ['Pixabay Music', 'https://pixabay.com/music/', 'Бесплатно, указывать автора не нужно', 'без указания автора'],
  ['Mixkit', 'https://mixkit.co/free-stock-music/', 'Бесплатные треки по лицензии Mixkit', 'бесплатно'],
  ['Uppbeat', 'https://uppbeat.io/', 'Бесплатный тариф с кредитом автору, музыка для блогеров', 'бесплатно с подписью'],
  ['NoCopyrightSounds (NCS)', 'https://ncs.io/', 'Электроника для роликов — нужна подпись трека в описании', 'с подписью'],
  ['Free Music Archive', 'https://freemusicarchive.org/', 'Creative Commons — смотрите лицензию каждого трека', 'CC'],
  ['Incompetech', 'https://incompetech.com/music/royalty-free/music.html', 'Kevin MacLeod, CC BY — укажите автора', 'CC BY'],
  ['Bensound', 'https://www.bensound.com/free-music-for-videos', 'Бесплатно с указанием Bensound', 'с подписью'],
];
function musicTarget() { const mm = activeMoment(); return mm && mm.music ? mm.music : E.music; }
function setTrack(tr) {
  const m = musicTarget();
  m.file = tr.file; m.name = tr.name; m.start = 0;
  if (m.auto == null) m.auto = true;
  saveLook(); initMusicPreview();
}
function initMusicPreview() {
  if (!E) return;
  const m = musicTarget();
  if (!m.file) { if (E.audio) { E.audio.pause(); E.audio = null; } return; }
  if (E.audio && E.audioFile === m.file) return;
  if (E.audio) E.audio.pause();
  E.audio = new Audio(); E.audio.preload = 'auto'; E.audioFile = m.file; E.audio.loop = true;
  api.media(m.file).then(u => { if (E && E.audioFile === m.file) E.audio.src = u; });
}
function syncMusic(rel) {
  const m = musicTarget();
  if (E.v) E.v.volume = clamp(m.video_volume ?? 1, 0, 1);
  if (!E.audio || !m.file) return;
  if (E.audioFile !== m.file) { initMusicPreview(); return; }
  const a = E.audio;
  if (E.v.paused || E.musicMute) { if (!a.paused) a.pause(); return; }
  const d = a.duration || 0;
  if (d) {
    const target = ((+m.start || 0) + rel) % d;
    if (Math.abs(a.currentTime - target) > 0.35) a.currentTime = target;
  }
  // rough preview of the render mix: auto ≈ 18 dB under the voice, then the user's ± dB
  a.volume = clamp((m.auto !== false ? 0.16 : 0.6) * Math.pow(10, (+m.volume_db || 0) / 20), 0, 1);
  if (a.paused && a.src) a.play().catch(() => { });
}
async function tabMusic() {
  const b = $('#pbody'), mm = activeMoment(), m = musicTarget(), own = !!(mm && mm.music);
  const db = v => (v > 0 ? '+' : '') + (+v).toFixed(0) + ' дБ';
  b.innerHTML = `<div class="musiccard ${m.file ? '' : 'empty-m'}">
      <div class="mic">${ic('music', 20)}</div>
      <div style="flex:1;min-width:0"><b>${m.file ? esc(m.name || m.file.split(/[\\/]/).pop()) : 'Музыка не выбрана'}</b>
        <span class="hint">${m.file ? (own ? 'только для этого клипа' : 'для всех клипов проекта') : 'Добавьте свой трек или возьмите из фонотеки ниже'}</span></div>
      ${m.file ? `<button class="btn sm icon ghost" id="mmute" title="${E.musicMute ? 'Включить в превью' : 'Выключить в превью'}">${ic(E.musicMute ? 'x' : 'volume', 14)}</button><button class="btn sm icon ghost danger" id="mrm" title="Убрать музыку">${ic('trash', 14)}</button>` : ''}
    </div>
    <div class="row" style="gap:6px;margin-top:8px"><button class="btn sm pri" id="madd" style="flex:1">${ic('upload', 13)}Загрузить свой трек</button>
      ${mm ? `<div class="seg" id="mscope"><button data-v="all" class="${own ? '' : 'on'}">Все клипы</button><button data-v="one" class="${own ? 'on' : ''}">Этот клип</button></div>` : ''}</div>
    <p class="hint" style="margin-top:6px">MP3, WAV, M4A, OGG, FLAC. Можно просто перетащить файл в окно.</p>

    ${m.file ? `<div class="sec-t">${ic('volume', 13)}Громкость</div><div class="stack">
      <label class="tg"><span class="sw"><input type="checkbox" id="mauto" ${m.auto !== false ? 'checked' : ''}><i></i></span>Авто-уровень <span class="sub">−18 дБ под голосом</span></label>
      <div class="field"><div class="lbl">${m.auto !== false ? 'Поправка к авто-уровню' : 'Громкость музыки'}<span class="v" data-v="volume_db">${db(m.volume_db || 0)}</span></div>
        <div class="row" style="gap:6px"><button class="btn sm icon" id="mvm" title="Тише на 1 дБ">${ic('minus', 13)}</button><input type="range" data-k="volume_db" min="-20" max="20" step="1" value="${m.volume_db || 0}" style="flex:1"><button class="btn sm icon" id="mvp" title="Громче на 1 дБ">${ic('plus', 13)}</button></div></div>
      ${slider('video_volume', 'Звук видео (голос, игра)', 0, 2, 0.05, m.video_volume ?? 1, v => Math.round(v * 100) + '%')}
      <label class="tg"><span class="sw"><input type="checkbox" id="mduck" ${m.duck !== false ? 'checked' : ''}><i></i></span>Приглушать музыку, когда говорят</label>
      <div class="grid2">${slider('fade_in', 'Плавное начало', 0, 5, 0.5, m.fade_in ?? 1, secs)}${slider('fade_out', 'Плавный конец', 0, 5, 0.5, m.fade_out ?? 1.5, secs)}</div>
      <div class="field"><label>Начать трек с, сек</label><div class="row" style="gap:6px"><input class="inp sm" id="mstart" type="number" min="0" step="1" value="${+m.start || 0}"><span class="hint">чтобы пропустить вступление</span></div></div>
      <p class="hint">${ic('info', 11)} В превью громкость примерная. Точное сведение: голос −14 LUFS, музыка на 18 дБ тише, затем лимитер.</p>
    </div>` : ''}

    <div class="sec-t">${ic('folder', 13)}Мои треки</div><div id="mlib" class="mlib"><span class="hint">Загрузка…</span></div>

    <div class="sec-t">${ic('link', 13)}Где взять музыку без АП</div>
    <div class="links">${MUSIC_LINKS.map((l, i) => `<button class="lnk" data-url="${i}"><div style="flex:1;min-width:0"><b>${esc(l[0])}</b><span>${esc(l[2])}</span></div><em>${esc(l[3])}</em>${ic('ext', 13)}</button>`).join('')}</div>
    <p class="hint" style="margin-top:8px">${ic('alert', 11)} Перед публикацией проверьте лицензию трека. Для TikTok надёжнее всего Commercial Music Library или звук, добавленный в самом TikTok при загрузке.</p>`;
  $('#madd').onclick = async () => { const lib = await api.music_import(); if (lib && lib.length) { const before = new Set(E._mlib || []); const nw = lib.find(x => !before.has(x.file)) || lib[0]; setTrack(nw); tabMusic(); toast('ok', `Трек: **${nw.name}**`); } };
  if ($('#mrm')) $('#mrm').onclick = () => { const t = musicTarget(); t.file = ''; t.name = ''; saveLook(); initMusicPreview(); drawPanel(); };
  if ($('#mmute')) $('#mmute').onclick = () => { E.musicMute = !E.musicMute; tabMusic(); };
  if ($('#mscope')) $$('#mscope button').forEach(x => x.onclick = () => {
    if (x.dataset.v === 'one' && !mm.music) mm.music = JSON.parse(JSON.stringify(E.music));
    if (x.dataset.v === 'all') delete mm.music;
    saveLook(); initMusicPreview(); tabMusic();
  });
  if (m.file) {
    const vfmt = { volume_db: db, video_volume: v => Math.round(v * 100) + '%', fade_in: secs, fade_out: secs };
    bindSliders(b, m, vfmt, saveLook);
    const step = d => { m.volume_db = clamp((+m.volume_db || 0) + d, -20, 20); const r = $('[data-k=volume_db]', b); r.value = m.volume_db; r.oninput(); };
    $('#mvm').onclick = () => step(-1); $('#mvp').onclick = () => step(1);
    $('#mauto').onchange = e => { m.auto = e.target.checked; saveLook(); tabMusic(); };
    $('#mduck').onchange = e => { m.duck = e.target.checked; saveLook(); };
    $('#mstart').onchange = e => { m.start = Math.max(0, +e.target.value || 0); saveLook(); };
  }
  $$('[data-url]', b).forEach(x => x.onclick = () => api.open_url(MUSIC_LINKS[+x.dataset.url][1]));
  const lib = API.music_list ? await api.music_list() : [];
  E._mlib = lib.map(x => x.file);
  const el = $('#mlib'); if (!el) return;
  el.innerHTML = lib.length ? lib.map((t, i) => `<div class="mtrack ${t.file === m.file ? 'on' : ''}" data-i="${i}"><button class="btn sm icon ghost" data-a="play" title="Прослушать">${ic('play', 11)}</button>
      <div style="flex:1;min-width:0"><b>${esc(t.name)}</b><span class="hint">${fmtT(t.duration)}</span></div>
      ${t.file === m.file ? `<span class="chip hot">выбран</span>` : `<button class="btn sm" data-a="use">Выбрать</button>`}
      <button class="btn sm icon ghost danger" data-a="del" title="Удалить из библиотеки">${ic('x', 12)}</button></div>`).join('')
    : `<p class="hint">Здесь будут ваши треки. Загруженные файлы копируются в библиотеку fClipo.</p>`;
  el.onclick = async e => {
    const r = e.target.closest('.mtrack'); const a = e.target.closest('[data-a]')?.dataset.a; if (!r || !a) return;
    const t = lib[+r.dataset.i];
    if (a === 'use') { setTrack(t); tabMusic(); }
    if (a === 'play') { if (E._prev && !E._prev.paused) { E._prev.pause(); E._prev = null; return; } E._prev = new Audio(t.url); E._prev.volume = 0.6; E._prev.play().catch(() => { }); setTimeout(() => E && E._prev && E._prev.pause(), 15000); }
    if (a === 'del') { if (await confirmBox('Удалить трек?', `«${t.name}» удалится из библиотеки fClipo.`)) { await api.music_delete(t.file); if (m.file === t.file) { m.file = ''; m.name = ''; saveLook(); initMusicPreview(); } tabMusic(); } }
  };
}

/* ------------------------------------------------------------------ rendered clips tab */
function tabDone() {
  const b = $('#pbody');
  const cl = (E.p.clips || []).filter(c => c.output).slice().reverse();
  if (!cl.length) { b.innerHTML = `<div class="empty" style="padding:50px 10px"><div class="art">${ic('film', 34)}</div><b>Готовых клипов нет</b>Выберите моменты и нажмите «Рендер»</div>`; return; }
  b.innerHTML = cl.map(c => `<div class="clipout"><video src="${c.output_url}" muted preload="metadata" onmouseenter="this.play()" onmouseleave="this.pause()"></video>
    <div style="flex:1;min-width:0"><b>${esc(c.title)}</b><span class="muted" style="font-size:12px">${fmtT(c.start)} → ${fmtT(c.end)}${c.account ? ' · ' + esc(c.account) : ''}</span>
    <div class="row" style="margin-top:7px;gap:5px"><button class="btn sm" data-open="${esc(c.output)}">${ic('play', 13)}Открыть</button>
    <button class="btn sm ghost" data-rev="${esc(c.output)}">${ic('folder', 14)}Папка</button>
    <button class="btn sm icon ghost danger" data-del="${esc(c.id)}" title="Удалить клип с диска">${ic('trash', 14)}</button></div></div></div>`).join('');
  b.onclick = async e => {
    const o = e.target.closest('[data-open]'); if (o) api.open_path(o.dataset.open);
    const r = e.target.closest('[data-rev]'); if (r) api.reveal(r.dataset.rev);
    const d = e.target.closest('[data-del]');
    if (d && await confirmBox('Удалить клип?', 'Файл клипа удалится с диска насовсем.')) {
      await api.delete_clip(E.p.id, d.dataset.del, true);
      E.p = await api.get_project(E.p.id); drawPanel(); toast('ok', 'Клип удалён');
    }
  };
}

/* ------------------------------------------------------------------ themes */
// [id, name, description, preview colours: bg, rail, surface, accent-from, accent-to, corner radius]
const THEMES = [
  ['modern', 'Современная', 'Минимализм: плоско, тонкие линии, спокойный акцент', ['#0B0B0C', '#0D0D0F', '#17171A', '#6E79F0', '#6E79F0', 5]],
  ['nord', 'Норд', 'Холодный серо-синий, пастельный голубой', ['#1B1F27', '#1E232C', '#2A303B', '#8FBCBB', '#81A1C1', 6]],
  ['forest', 'Лес', 'Тёмно-зелёный с изумрудным акцентом', ['#0A100D', '#0C1310', '#16211B', '#7BE495', '#2BB0A6', 6]],
  ['rose', 'Роза', 'Светлая тёплая, коралловый акцент', ['#FBF6F4', '#FFFFFF', '#FFFFFF', '#F08A5D', '#E8567A', 8]],
  ['studio', 'Студия', 'Фиолетово-синий, мягкое свечение', ['#08090D', '#0C0E13', '#161922', '#8B5CFF', '#3E8BFF', 6]],
  ['neon', 'Неон', 'Киберпанк: чёрный, розовый и голубой, острые углы', ['#030305', '#06060A', '#0F0F17', '#FF2E88', '#00E5FF', 1]],
  ['sunset', 'Закат', 'Тёплый оранжево-розовый, круглые формы', ['#110B0A', '#160F0D', '#231916', '#FFB13D', '#FF3D6E', 12]],
  ['ocean', 'Океан', 'Глубокий синий и бирюза, «стеклянные» карточки', ['#04101A', '#061521', '#12324A', '#14D2B8', '#2E8BFF', 7]],
  ['mono', 'Минимал', 'Строгий графит без цвета и свечения', ['#0A0A0A', '#0C0C0C', '#1D1D1D', '#EDEDED', '#BDBDBD', 4]],
  ['light', 'Светлая', 'Белые карточки, индиго, для дня', ['#F3F4F8', '#FFFFFF', '#FFFFFF', '#6D5CFF', '#3E8BFF', 6]],
];
function currentTheme() { return document.documentElement.dataset.theme || 'modern'; }
function applyTheme(id, save = true) {
  if (!THEMES.find(t => t[0] === id)) id = 'modern';
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem('fc_theme', id); } catch (e) { }
  if (save && S.settings) { S.settings.ui_theme = id; API.save_settings(S.settings).catch(() => { }); }
  applyDesign(UI(), false); // re-apply a custom accent on top of the new theme
  if (E) { E.dirty = true; drawTimeline(); }
  $$('.theme').forEach(x => x.classList.toggle('on', x.dataset.th === id));
}

/* ---- design settings: accent, corners, scale, motion, glow, menu labels (settings.ui + localStorage fc_ui) */
const ACCENTS = ['#6E79F0', '#8B5CFF', '#3E8BFF', '#14D2B8', '#3DDC97', '#F5B83D', '#FF6A3D', '#FF2E88', '#E8567A', '#EDEDED'];
function UI() { return (S.settings && S.settings.ui) || window.__UI || {}; }
function hexRgb(h) { h = h.replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); }
function rgbHex(r) { return '#' + r.map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join(''); }
function hueShift([r, g, b], deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const m = [.213 + c * .787 - s * .213, .715 - c * .715 - s * .715, .072 - c * .072 + s * .928,
    .213 - c * .213 + s * .143, .715 + c * .285 + s * .140, .072 - c * .072 - s * .283,
    .213 - c * .213 - s * .787, .715 - c * .715 + s * .715, .072 + c * .928 + s * .072];
  return [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
}
function applyDesign(u, save = true) {
  const el = document.documentElement, st = el.style;
  ['corners', 'motion', 'glow', 'labels'].forEach(k => { if (u[k] && u[k] !== 'theme' && u[k] !== 'on') el.dataset[k] = u[k]; else delete el.dataset[k]; });
  ['--hot', '--hot2', '--hotl', '--hots', '--hotb', '--hrgb', '--h2rgb', '--grad', '--ongrad'].forEach(v => st.removeProperty(v));
  if (u.accent) {
    const c = hexRgb(u.accent), c2 = hueShift(c, 32), lum = (c[0] * .299 + c[1] * .587 + c[2] * .114);
    const h2 = rgbHex(c2), light = rgbHex(c.map(v => v + (255 - v) * .45));
    st.setProperty('--hot', u.accent); st.setProperty('--hot2', h2); st.setProperty('--hotl', light);
    st.setProperty('--hrgb', c.join(',')); st.setProperty('--h2rgb', c2.map(Math.round).join(','));
    st.setProperty('--hots', `rgba(${c.join(',')},.13)`); st.setProperty('--hotb', `rgba(${c.join(',')},.45)`);
    st.setProperty('--grad', currentTheme() === 'modern' ? `linear-gradient(${u.accent},${u.accent})` : `linear-gradient(135deg,${u.accent},${h2})`);
    st.setProperty('--ongrad', lum > 170 ? '#0A0A0A' : '#fff');
  }
  const app = document.getElementById('app'); if (app) app.style.zoom = u.scale && u.scale !== 100 ? u.scale / 100 : '';
  try { localStorage.setItem('fc_ui', JSON.stringify(u)); } catch (e) { }
  if (save && S.settings) { S.settings.ui = u; API.save_settings(S.settings).catch(() => { }); }
  if (E) { E.dirty = true; drawTimeline(); }
}
function designPanel() {
  const u = UI();
  const seg = (k, opts, def) => `<div class="seg" data-dk="${k}">${opts.map(o => `<button data-v="${o[0]}" class="${(u[k] ?? def) == o[0] ? 'on' : ''}">${o[1]}</button>`).join('')}</div>`;
  return `${themeCards()}
    <div class="dsgn">
      <div class="field"><label>Цвет акцента</label><div class="swatches" id="accents">
        <button class="swatch2 auto ${!u.accent ? 'on' : ''}" data-ac="" title="Как в теме"></button>
        ${ACCENTS.map(c => `<button class="swatch2 ${u.accent === c ? 'on' : ''}" data-ac="${c}" style="background:${c}" title="${c}"></button>`).join('')}
        <input type="color" id="accpick" value="${u.accent || '#6E79F0'}" title="Свой цвет"></div></div>
      <div class="field"><label>Углы</label>${seg('corners', [['theme', 'Тема'], ['sharp', 'Острые'], ['soft', 'Мягкие'], ['round', 'Круглые']], 'theme')}</div>
      <div class="field"><label>Масштаб интерфейса</label>${seg('scale', [[90, '90%'], [100, '100%'], [110, '110%'], [125, '125%']], 100)}</div>
      <div class="field"><label>Анимации</label>${seg('motion', [['on', 'Полные'], ['calm', 'Спокойные'], ['off', 'Выключить']], 'on')}</div>
      <div class="field"><label>Тени и свечение</label>${seg('glow', [['on', 'Как в теме'], ['off', 'Плоско']], 'on')}</div>
      <div class="field"><label>Подписи в меню слева</label>${seg('labels', [['on', 'Иконки + текст'], ['off', 'Только иконки']], 'on')}</div>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn sm ghost" id="dreset">${ic('refresh', 13)}Сбросить настройки дизайна</button></div>`;
}
function bindDesign(root) {
  const u = () => ({ ...UI() });
  bindThemeCards(root);
  $$('[data-ac]', root).forEach(b => b.onclick = () => { const x = u(); x.accent = b.dataset.ac || ''; applyDesign(x); $$('[data-ac]', root).forEach(q => q.classList.toggle('on', q === b)); });
  $('#accpick', root).oninput = debounce(e => { const x = u(); x.accent = e.target.value; applyDesign(x); $$('[data-ac]', root).forEach(q => q.classList.remove('on')); }, 60);
  $$('[data-dk]', root).forEach(sg => $$('button', sg).forEach(b => b.onclick = () => {
    const x = u(), k = sg.dataset.dk; x[k] = k === 'scale' ? +b.dataset.v : b.dataset.v; applyDesign(x);
    $$('button', sg).forEach(q => q.classList.toggle('on', q === b));
    setTimeout(() => { const n = $('#nav'); if (n) n._h = null; renderNav(); }, 60); // re-measure the sliding indicator
  }));
  $('#dreset', root).onclick = () => { applyDesign({}); root.innerHTML = designPanel(); bindDesign(root); };
}
function themeCards() {
  const cur = currentTheme();
  const edge = 'box-shadow:inset 0 0 0 1px rgba(127,127,127,.15)';
  return `<div class="themes">${THEMES.map(([id, name, desc, c]) => `<button class="theme ${id === cur ? 'on' : ''}" data-th="${id}">
    <span class="ck2">${ic('check', 11)}</span>
    <div class="tp" style="background:${c[0]};border-radius:${c[5] + 3}px"><i style="background:${c[1]};border-radius:${c[5]}px;${edge}"></i>
      <div class="r"><i class="a" style="background:linear-gradient(90deg,${c[3]},${c[4]});border-radius:${c[5] > 10 ? 99 : c[5]}px"></i>
      <i style="background:${c[2]};border-radius:${c[5]}px;${edge}"></i><i style="background:${c[2]};border-radius:${c[5]}px;${edge}"></i></div></div>
    <b>${name}</b><span>${desc}</span></button>`).join('')}</div>`;
}
function bindThemeCards(root) { $$('.theme', root).forEach(b => b.onclick = () => applyTheme(b.dataset.th)); }
function themePop(anchor) {
  const old = document.querySelector('.themepop');
  if (old) { old.parentNode.removeChild(old); return; }
  const pop = document.createElement('div');
  pop.className = 'pop themepop';
  const r = anchor.getBoundingClientRect();
  pop.style.left = (r.right + 12) + 'px';
  pop.style.bottom = Math.max(10, innerHeight - r.bottom) + 'px';
  pop.style.transformOrigin = 'bottom left';
  pop.innerHTML = `<div class="sec-t" style="margin-top:0">${ic('palette', 13)}Оформление</div>${themeCards()}`;
  document.body.appendChild(pop);
  bindThemeCards(pop);
  const off = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) { if (pop.parentNode) pop.parentNode.removeChild(pop); document.removeEventListener('mousedown', off); } };
  setTimeout(() => document.addEventListener('mousedown', off), 10);
}
