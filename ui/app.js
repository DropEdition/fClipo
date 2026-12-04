/* fClipo UI */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const debounce = (fn, ms = 400) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const uid = () => Math.random().toString(16).slice(2, 14);
function fmtT(sec, ms = false) {
  sec = Math.max(0, +sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  const ss = ms ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}
function parseT(v) {
  if (typeof v === 'number') return v;
  const p = String(v || '').trim().replace(',', '.').split(':').map(Number);
  if (p.some(isNaN)) return null;
  return p.reduce((a, b) => a * 60 + b, 0);
}
function fmtDur(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
  return h ? `${h} ч ${m} мин` : m ? `${m} мин ${sec % 60} с` : `${sec} с`;
}
function scoreColor(s) {
  s = +s || 0;
  if (s >= 8) return ['rgba(61,220,151,.14)', '#7BEBB8'];
  if (s >= 6) return ['rgba(139,108,255,.16)', '#CDBEFF'];
  if (s >= 4) return ['rgba(255,181,71,.13)', '#FFCB7A'];
  return ['rgba(255,255,255,.06)', '#A2A8B5'];
}
function md(t) {
  return esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/_(.+?)_/g, '<i>$1</i>');
}

/* sliding active indicator (nav rail / editor tabs): jump to the old spot, then animate to the new one */
function slideInd(box, ind, target, axis, from) {
  if (!ind || !target) { if (ind) ind.style.opacity = 0; return; }
  const pos = axis === 'y' ? { p: 'top', s: 'height', o: target.offsetTop, l: target.offsetHeight } : { p: 'left', s: 'width', o: target.offsetLeft, l: target.offsetWidth };
  ind.style.transition = 'none';
  ind.style[pos.p] = (from ?? pos.o) + 'px'; ind.style[pos.s] = pos.l + 'px'; ind.style.opacity = 1;
  void ind.offsetWidth;
  ind.style.transition = '';
  requestAnimationFrame(() => { ind.style[pos.p] = pos.o + 'px'; });
}

/* ------------------------------------------------------------------ API bridge */
let API = null;
const api = new Proxy({}, {
  get: (_, k) => async (...a) => {
    try { return await API[k](...a); }
    catch (e) { const m = (e && (e.message || e)) + ''; toast('err', m.slice(0, 400)); throw e; }
  }
});

/* ------------------------------------------------------------------ state */
const S = {
  boot: null, settings: null, page: 'projects', projects: [], ads: [], jobs: [], seenDone: new Set(),
  chat: JSON.parse(localStorage.getItem('fc_chat') || '[]'), adSel: null,
};
let E = null; // editor state

/* ------------------------------------------------------------------ toasts & modals */
function toast(type, text, ms = 4200) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = ic(type === 'ok' ? 'check' : type === 'err' ? 'alert' : 'info', 18) + `<div>${md(text)}</div>`;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, ms);
}
function modal({ title, body, ok = 'OK', cancel = 'Отмена', danger = false, onOk }) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><div class="mh">${esc(title)}</div><div class="mb">${body}</div>
    <div class="mf">${cancel ? `<button class="btn ghost" data-x>${esc(cancel)}</button>` : ''}
    <button class="btn ${danger ? 'danger' : 'pri'}" data-ok>${esc(ok)}</button></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('mousedown', e => { if (e.target === bg) close(); });
  $('[data-x]', bg)?.addEventListener('click', close);
  $('[data-ok]', bg).addEventListener('click', async () => { if (onOk && (await onOk(bg)) === false) return; close(); });
  setTimeout(() => $('input,textarea', bg)?.focus(), 50);
  return bg;
}
function confirmBox(title, text, ok = 'Удалить') {
  return new Promise(res => modal({ title, body: `<p class="muted">${esc(text)}</p>`, ok, danger: true, onOk: () => res(true) }));
}

/* ------------------------------------------------------------------ shell */
const NAV = [
  ['projects', 'grid', 'Проекты', 'Ваши видео: открыть, нарезать, найти лучшие моменты'], ['download', 'download', 'Скачать', 'Скачать стрим или видео по ссылке (Twitch, YouTube, Kick)'],
  ['auto', 'wand', 'Автоклипы', 'Ссылка на канал → ИИ выберет лучшие клипы и сделает готовые ролики'],
  ['ads', 'ad', 'Баннеры', 'Реклама и баннеры: PNG, GIF, видео, удаление фона, пауза ролика'],
  ['tiktok', 'users', 'TikTok', 'Аккаунты TikTok, оформление и расписание публикаций'], ['jobs', 'tasks', 'Задачи', 'Что сейчас скачивается и рендерится'], ['sep'],
  ['settings', 'settings', 'Настройки', 'Нейросеть, распознавание речи, видеокарта, тема оформления'],
];
function renderNav() {
  const active = S.jobs.filter(j => j.status === 'running' || j.status === 'queued').length;
  const html = NAV.map(n => n[0] === 'sep' ? '<div class="sep"></div>' :
    `<a data-go="${n[0]}" title="${n[3] || ''}" class="${S.page === n[0] || (n[0] === 'projects' && S.page === 'editor') ? 'on' : ''}">${ic(n[1], 21)}<span>${n[2]}</span>
     ${n[0] === 'jobs' && active ? `<span class="badge">${active}</span>` : ''}</a>`).join('') + '<i class="nav-ind"></i>';
  const nav = $('#nav');
  if (nav._h !== html) { const y = nav._y; nav.innerHTML = html; nav._h = html; slideInd(nav, $('.nav-ind', nav), $('a.on', nav), 'y', y); nav._y = $('a.on', nav)?.offsetTop; }
}
function renderSys() {
  const b = S.boot || {};
  const enc = b.encoders || {};
  const g0 = (S.gpus || []).find(g => g.encoder && enc[g.encoder]);
  const gpu = g0 ? g0.name.replace(/^(NVIDIA GeForce|AMD Radeon|Intel\(R\))\s*/i, '').slice(0, 14) : enc.nvenc ? 'NVIDIA' : enc.amf ? 'AMD' : enc.qsv ? 'Intel' : enc.cpu ? 'CPU' : '…';
  const aiOk = S.settings && (S.settings.ai.api_key || (b.providers?.[S.settings.ai.provider] || {}).nokey) && S.settings.ai.model;
  const rows = [
    ['FFmpeg', b.ffmpeg ? 'ok' : 'err', b.ffmpeg ? 'готов' : 'нет'],
    ['Видеокарта', enc.nvenc || enc.amf || enc.qsv ? 'ok' : 'warn', gpu],
    ['Whisper', b.whisper ? 'ok' : (S.settings?.whisper_engine === 'api' ? 'ok' : 'warn'), b.whisper ? (b.cuda ? 'CUDA' : 'CPU') : 'API'],
    ['Нейросеть', aiOk ? 'ok' : 'warn', aiOk ? (b.providers?.[S.settings.ai.provider]?.name || '').split(' ')[0] : 'нет'],
  ];
  $('#sys').innerHTML = `<b>Система</b>` + rows.map(r => `<div class="sys-row"><span><i class="dot ${r[1]}"></i>${r[0]}</span><span>${esc(r[2])}</span></div>`).join('');
  const worst = rows.some(r => r[1] === 'err') ? 'err' : rows.some(r => r[1] === 'warn') ? 'warn' : 'ok';
  $('#sysdot').className = 'dot ' + worst;
  $('#ver').innerHTML = `<a id="themebtn" title="Оформление — выбрать тему">${ic('palette', 19)}</a><a id="tourlink" title="Туториал">${ic('help', 18)}</a><span>v${esc(b.version || '')}</span>`;
  $('#themebtn').onclick = e => themePop(e.currentTarget);
  $('#tourlink').onclick = () => startTour(true);
}
function encOptions(cur) {
  const enc = (S.boot && S.boot.encoders) || {};
  const opts = [['auto', 'GPU: авто']];
  (S.gpus || []).forEach(g => { if (g.encoder) opts.push([g.encoder, g.name.replace(/^(NVIDIA|AMD|Intel\(R\))\s*/i, '') + (enc[g.encoder] === false ? ' (нет кодировщика)' : '')]); });
  ['nvenc', 'amf', 'qsv'].forEach(k => { if (enc[k] && !opts.find(o => o[0] === k)) opts.push([k, { nvenc: 'NVIDIA', amf: 'AMD', qsv: 'Intel' }[k]]); });
  opts.push(['cpu', 'Процессор']);
  return opts.map(o => `<option value="${o[0]}" ${o[0] === cur ? 'selected' : ''}>${esc(o[1])}</option>`).join('');
}
function initTitlebar() {
  const call = (m, ...a) => { try { return API[m] ? API[m](...a) : null; } catch (e) { return null; } };
  $('#tbmin').onclick = () => call('win_min');
  $('#tbmax').onclick = async () => { const m = await call('win_max'); document.body.classList.toggle('maxed', !!m); };
  $('#tbclose').onclick = () => call('win_close');
  $('.tb-l').ondblclick = () => $('#tbmax').click();
  $$('.grip').forEach(g => g.onpointerdown = e => {
    e.preventDefault(); g.setPointerCapture(e.pointerId);
    const sx = e.screenX, sy = e.screenY, w0 = window.outerWidth, h0 = window.outerHeight, k = g.dataset.g;
    let last = 0;
    g.onpointermove = ev => {
      const now = performance.now(); if (now - last < 35) return; last = now;
      call('win_resize', k.includes('r') ? w0 + ev.screenX - sx : w0, k.includes('b') ? h0 + ev.screenY - sy : h0);
    };
    g.onpointerup = () => { g.onpointermove = null; };
  });
}
function go(page, arg) {
  if (E && page !== 'editor') stopEditor();
  S.page = page;
  document.body.classList.toggle('edmode', page === 'editor');
  const tbp = $('#tbpage'); if (tbp) tbp.textContent = { projects: 'Проекты', editor: 'Редактор', download: 'Загрузка', ads: 'Реклама', tiktok: 'TikTok', jobs: 'Задачи', settings: 'Настройки' }[page] || '';
  renderNav();
  const m = $('#main');
  m.innerHTML = '';
  ({ projects: pageProjects, editor: pageEditor, download: pageDownload, auto: pageAuto, ads: pageAds, tiktok: pageTikTok, jobs: pageJobs, settings: pageSettings })[page](m, arg);
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) go(g.dataset.go);
});

/* ------------------------------------------------------------------ projects */
async function pageProjects(m) {
  S.projects = await api.list_projects();
  const n = S.projects.length;
  m.innerHTML = `<div class="page"><div class="pwrap">
    <div class="welcome-hero"><div><span class="eyebrow">${ic('spark', 13)}Stream → Shorts · TikTok · Reels</span>
      <h1>Что нарежем <em>сегодня?</em></h1>
      <p>${n ? `${n} ${n === 1 ? 'проект' : n < 5 ? 'проекта' : 'проектов'} в работе. Перетащите новое видео в окно или вставьте ссылку.` : 'Перетащите запись стрима в окно или вставьте ссылку — fClipo сам найдёт лучшие моменты.'}</p></div></div>
    <div class="urlcard" data-tour="url"><span class="uicon">${ic('link', 18)}</span>
      <input class="inp" id="qurl" placeholder="Вставьте ссылку на стрим Twitch, YouTube или Kick…" spellcheck="false">
      <select class="inp" id="qact"><option value="analyze">Лучшие моменты</option><option value="m1">Нарезать по 1 мин</option>
        <option value="m2">Нарезать по 2 мин</option><option value="rnd">Нарезать по 1–2 мин</option></select>
      <button class="btn pri lg" id="qgo">${ic('download', 16)}Обработать</button></div>
    <div class="hero">
      <div class="hact" id="h_slice" data-tour="slice" style="--i:0"><div class="ic">${ic('slice', 22)}</div><b>Нарезать видео</b>
        <p>Части по 1 мин, 2 мин или случайно 1–2 мин. Режет в паузах, баннеры ставит сам.</p>
        <span class="arrow">${ic('arrow', 18)}</span></div>
      <div class="hact alt" id="h_best" style="--i:1"><div class="ic">${ic('spark', 22)}</div><b>Лучшие моменты</b>
        <p>Громкость, чат и речь + нейросеть. Готовые клипы по 20–60 секунд с субтитрами.</p>
        <span class="arrow">${ic('arrow', 18)}</span></div>
      <div class="hact up" id="vdrop" style="--i:2"><div class="ic">${ic('upload', 22)}</div><b>Загрузить видео</b>
        <p>Перетащите файлы сюда или нажмите. MP4, MKV, MOV, WEBM — можно несколько сразу.</p>
        <span class="arrow">${ic('plus', 18)}</span></div>
    </div>
    <div id="plist"></div></div></div>`;
  $('#qgo').onclick = async () => {
    const url = $('#qurl').value.trim();
    if (!/^https?:\/\//i.test(url)) return toast('err', 'Вставьте ссылку, например https://www.twitch.tv/videos/…');
    const act = $('#qact').value;
    const sliceOpts = { m1: { mode: 'fixed', length: 60 }, m2: { mode: 'fixed', length: 120 }, rnd: { mode: 'random', min: 60, max: 120 } }[act];
    const after = act === 'analyze' ? { type: 'analyze', opts: {} } : { type: 'slice', opts: { ...sliceOpts, snap: true, render: true, render_opts: { subs: false, ads: true, rotate: 'rotate' } } };
    await api.download([url], { create_project: true, chat: true, after });
    $('#qurl').value = '';
    toast('ok', 'Скачиваю и обрабатываю — прогресс в **Задачах**');
    pollJobs(); go('jobs');
  };
  $('#qurl').onkeydown = e => { if (e.key === 'Enter') $('#qgo').click(); };
  $('#h_slice').onclick = () => sliceModal();
  const pickVideos = async () => addVideos(await api.pick_files('video', true));
  $('#h_best').onclick = pickVideos;
  $('#vdrop').onclick = pickVideos;
  ['dragenter', 'dragover'].forEach(ev => $('#vdrop').addEventListener(ev, () => $('#vdrop').classList.add('over')));
  ['dragleave', 'drop'].forEach(ev => $('#vdrop').addEventListener(ev, () => $('#vdrop').classList.remove('over')));
  drawProjects();
}
function drawProjects() {
  const el = $('#plist');
  if (!el) return;
  if (!S.projects.length) {
    el.innerHTML = `<div class="empty"><div class="art">${ic('film', 26)}</div><b>Проектов пока нет</b>Нажмите «Нарезать видео» или «Найти лучшие моменты»</div>`;
    return;
  }
  const sel = S.psel; // Set of ids while «Выбрать» is on
  el.innerHTML = `<div class="row" style="gap:8px;margin-bottom:10px;flex-wrap:wrap"><div class="sec-t" style="margin:0">Недавние проекты <span class="chip">${S.projects.length}</span></div><div style="flex:1"></div>
    ${sel ? `<span class="hint">Выбрано: <b>${sel.size}</b></span>
      <button class="btn sm" id="pselall">${sel.size === S.projects.length ? 'Снять все' : 'Выбрать все'}</button>
      <button class="btn sm danger" id="pseldel" ${sel.size ? '' : 'disabled'}>${ic('trash', 13)}Удалить выбранные</button>
      <button class="btn sm ghost" id="pselx">Готово</button>`
      : `<button class="btn sm" id="pselon">${ic('check', 13)}Выбрать</button><button class="btn sm danger" id="pdelall">${ic('trash', 13)}Удалить все</button>`}</div>
    <div class="pgrid ${sel ? 'selecting' : ''}">${S.projects.map((p, i) => {
    const st = p.status === 'analyzed' ? `<span class="chip">${p.n_moments} ${p.engine === 'slice' ? 'частей' : 'моментов'}</span>` : `<span class="chip">Новый</span>`;
    return `<div class="pcard ${sel && sel.has(p.id) ? 'picked' : ''}" data-open="${p.id}" style="--i:${Math.min(i, 12)}"><div class="th" style="background-image:url('${p.thumb_url}')">
      <span class="play">${ic('play', 18)}</span><span class="st">${st}</span><span class="dur">${fmtT(p.info?.duration)}</span>${sel ? `<i class="pck">${ic('check', 14)}</i>` : ''}</div>
      ${sel ? '' : `<button class="btn sm icon ghost danger del" data-del="${p.id}" title="Удалить">${ic('trash', 15)}</button>`}
      <div class="bd"><b>${esc(p.name)}</b><div class="meta"><span>${ic('film', 13)}${p.info?.height || '?'}p · ${Math.round(p.info?.fps || 0)} fps</span>
      <span>${ic('scissors', 13)}${p.n_clips} клипов</span></div></div></div>`;
  }).join('')}</div>`;
  const b = id => $('#' + id, el);
  if (b('pselon')) b('pselon').onclick = () => { S.psel = new Set(); drawProjects(); };
  if (b('pselx')) b('pselx').onclick = () => { S.psel = null; drawProjects(); };
  if (b('pselall')) b('pselall').onclick = () => { S.psel = sel.size === S.projects.length ? new Set() : new Set(S.projects.map(p => p.id)); drawProjects(); };
  if (b('pseldel')) b('pseldel').onclick = () => deleteProjectsModal([...sel]);
  if (b('pdelall')) b('pdelall').onclick = () => deleteProjectsModal(null);
  el.onclick = async e => {
    if (e.target.closest('button') && !e.target.closest('[data-del]')) return;
    const d = e.target.closest('[data-del]');
    if (d) { e.stopPropagation(); deleteProjectsModal([d.dataset.del]); return; }
    const o = e.target.closest('[data-open]');
    if (!o) return;
    if (S.psel) { S.psel.has(o.dataset.open) ? S.psel.delete(o.dataset.open) : S.psel.add(o.dataset.open); drawProjects(); return; }
    openProject(o.dataset.open);
  };
}
// one dialog for one, several or all projects: choose what exactly goes
function deleteProjectsModal(ids) {
  const list = ids ? S.projects.filter(p => ids.includes(p.id)) : S.projects;
  if (!list.length) return;
  const one = list.length === 1, nClips = list.reduce((a, p) => a + (p.n_clips || 0), 0);
  const what = one ? `«${esc(list[0].name)}»` : ids ? `${list.length} ${list.length < 5 ? 'проекта' : 'проектов'}` : `все проекты (${list.length})`;
  const bg = modal({
    title: one ? 'Удалить проект?' : ids ? 'Удалить выбранные проекты?' : 'Удалить всё?', ok: 'Удалить', danger: true,
    body: `<div class="stack"><p class="muted">Что удалить — ${what}:</p>
      <label class="tg"><span class="sw"><input type="checkbox" id="dproj" checked><i></i></span>Проект из списка <span class="sub">моменты, настройки, превью</span></label>
      <label class="tg"><span class="sw"><input type="checkbox" id="dclips"><i></i></span>Готовые клипы <span class="sub">${nClips} ${nClips === 1 ? 'файл' : 'файлов'} в папке Видео\\fClipo</span></label>
      <label class="tg"><span class="sw"><input type="checkbox" id="dsrc"><i></i></span>Скачанное видео <span class="sub">исходники с диска — без них проект не откроется</span></label>
      <div class="row" style="gap:6px;flex-wrap:wrap"><button class="btn sm" data-pre="proj">Только проект</button><button class="btn sm" data-pre="clips">Только клипы</button>
        <button class="btn sm" data-pre="src">Проект + видео</button><button class="btn sm danger" data-pre="all">Всё под чистую</button></div>
      <p class="hint" id="dsum"></p>
      <p class="hint">${ic('alert', 12)} Файлы удаляются насовсем, без корзины.</p></div>`,
    onOk: async bg => {
      const project = $('#dproj', bg).checked, clips = $('#dclips', bg).checked, source = $('#dsrc', bg).checked;
      if (!project && !clips && !source) { toast('err', 'Отметьте, что удалить'); return false; }
      const r = await api.delete_projects(ids, project, clips, source);
      S.psel = null;
      S.projects = await api.list_projects();
      drawProjects();
      toast('ok', `Удалено: проектов **${r.projects}**, файлов **${r.files}**${r.freed_mb ? ` · освобождено **${r.freed_mb >= 1024 ? (r.freed_mb / 1024).toFixed(1) + ' ГБ' : r.freed_mb + ' МБ'}**` : ''}`);
    },
  });
  const sync = () => {
    const P = $('#dproj', bg), C = $('#dclips', bg), V = $('#dsrc', bg);
    if (V.checked) P.checked = true; // a project without its video cannot be opened
    P.disabled = V.checked;
    $('#dsum', bg).textContent = [P.checked && 'проект из списка', C.checked && 'готовые клипы', V.checked && 'скачанное видео'].filter(Boolean).join(' + ') || 'ничего не выбрано';
  };
  ['#dproj', '#dclips', '#dsrc'].forEach(s => $(s, bg).onchange = sync);
  $$('[data-pre]', bg).forEach(x => x.onclick = () => {
    const v = { proj: [1, 0, 0], clips: [0, 1, 0], src: [1, 0, 1], all: [1, 1, 1] }[x.dataset.pre];
    $('#dproj', bg).checked = !!v[0]; $('#dclips', bg).checked = !!v[1]; $('#dsrc', bg).checked = !!v[2]; sync();
  });
  sync();
}
function openProject(id) { go('editor', id); }

/* ------------------------------------------------------------------ editor */
async function pageEditor(m, pid) {
  const p = await api.get_project(pid);
  const st = S.settings;
  E = {
    p, tab: 'moments', active: null, sel: new Set((p.moments || []).slice(0, 5).map(x => x.id)),
    layout: JSON.parse(JSON.stringify(p.layout || st.layout)), subs: JSON.parse(JSON.stringify(p.subtitles || st.subtitles)),
    title: JSON.parse(JSON.stringify({ ...(st.title_overlay || {}), ...(p.title_overlay || {}) })), enc: st.encoder,
    words: [], wordsFor: null, loop: null, raf: 0, adMedia: {}, renderSubs: true, renderAds: true,
    music: JSON.parse(JSON.stringify({ ...(st.music || {}), ...(p.music || {}) })),
    texts: JSON.parse(JSON.stringify(p.texts || [])), cut: JSON.parse(JSON.stringify({ ...(st.cut || {}), ...(p.cut || {}) })),
    fx: JSON.parse(JSON.stringify(p.fx || st.fx || { progress_bar: { enabled: false } })), frameSel: -1, textSel: null,
  };
  if (E.subs.effect == null) E.subs.effect = E.subs.pop === false ? 'color' : 'pop';
  delete E.subs.undefined;
  m.innerHTML = `<div class="ed">
    <div class="ed-main">
      <div class="ed-top">
        <button class="btn icon ghost" data-go="projects" title="Назад">${ic('back', 18)}</button>
        <input class="name" id="pname" value="${esc(p.name)}">
        <span class="chip" id="engchip"></span>
        <button class="btn" id="slbtn">${ic('slice', 15)}Нарезать</button>
        <button class="btn pri" id="anbtn">${ic('spark', 15)}Найти моменты</button>
      </div>
      <div class="stage">
        <div class="player" id="player">
          <video id="vid" src="${p.source_url}" preload="auto" crossorigin="anonymous"></video><canvas id="pcv"></canvas>
          <div id="rects"></div>
          <div class="pctl">
            <button class="btn sm icon" id="pp">${ic('play', 15)}</button>
            <span class="tm" id="tm">00:00 / ${fmtT(p.info.duration)}</span>
            <input type="range" id="seek" min="0" max="${p.info.duration}" step="0.1" value="0" style="flex:1">
            <button class="btn sm" id="addm" title="Добавить момент с текущего места">${ic('plus', 14)}Момент</button>
          </div>
        </div>
        <div><div class="phone"><canvas id="pv" width="540" height="960"></canvas></div><div class="phone-cap">Предпросмотр 9:16</div></div>
      </div>
      <div class="tl"><div class="tl-head">${ic('bolt', 15)}<b style="color:var(--tx)">Активность стрима</b>
        <span class="muted">— громкость, чат и речь. Клик — перемотка</span><span style="margin-left:auto" id="tlinfo"></span></div>
        <div class="tl-wrap" id="tlw"><canvas id="tlc"></canvas><div class="tl-ph" id="tlph"></div></div></div>
      <div id="vidwarn"></div>
    </div>
    <div class="panel">
      <div class="ptabs" id="ptabs"></div>
      <div class="pbody" id="pbody"></div>
      <div class="pfoot" id="pfoot"></div>
    </div></div>`;
  const v = $('#vid');
  E.v = v;
  v.addEventListener('error', () => {
    $('#vidwarn').innerHTML = `<div class="card" style="border-color:rgba(255,181,71,.3)"><h3>${ic('alert', 16)}Предпросмотр недоступен</h3>
      <div class="desc" style="margin:0">Встроенный плеер не открывает этот формат. Поиск моментов и рендер всё равно работают.</div></div>`;
  });
  v.addEventListener('loadedmetadata', () => { if (curLayout().mode === 'split') drawRects(); });
  $('#pp').onclick = () => v.paused ? v.play() : v.pause();
  v.addEventListener('play', () => $('#pp').innerHTML = ic('pause', 15));
  v.addEventListener('pause', () => $('#pp').innerHTML = ic('play', 15));
  $('#seek').oninput = e => { v.currentTime = +e.target.value; E.loop = null; };
  $('#pname').onchange = e => api.save_project(pid, { name: e.target.value });
  $('#addm').onclick = () => {
    const t = v.currentTime;
    const mm = { id: uid(), start: +t.toFixed(1), end: +Math.min(p.info.duration, t + 30).toFixed(1), title: 'Мой момент', score: 0, source: 'manual' };
    E.p.moments.unshift(mm);
    E.sel.add(mm.id);
    E.active = mm.id;
    saveMoments();
    E.tab = 'moments';
    drawPanel();
  };
  $('#anbtn').onclick = e => analyzePop(e.currentTarget);
  $('#slbtn').onclick = () => sliceModal(E.p);
  $('#tlw').onclick = e => {
    const r = e.currentTarget.getBoundingClientRect();
    v.currentTime = (e.clientX - r.left) / r.width * p.info.duration;
    E.loop = null;
  };
  new ResizeObserver(() => drawTimeline()).observe($('#tlw'));
  updEngChip();
  if (p.moments?.length) { E.active = p.moments[0].id; loadWords(p.moments[0]); v.addEventListener('loadedmetadata', () => { if (E && E.active === p.moments[0].id && v.currentTime < 0.1) v.currentTime = p.moments[0].start; }, { once: true }); }
  drawPanel();
  drawTimeline();
  loadAdMedia();
  initMusicPreview();
  bindPreviewDrag();
  previewLoop();
  if (p.needs_proxy) {
    api.make_proxy(pid).then(async jid => {
      // wait for THIS job (a short one can finish between two polls of the job list)
      for (let i = 0; i < 3600 && E && E.p.id === pid; i++) {
        const j = (await API.jobs_list()).find(x => x.id === jid);
        const pb = $('#proxybar'); if (j && pb) pb.style.width = j.progress * 100 + '%';
        if (!j || j.status === 'error' || j.status === 'cancelled') { $('#proxywarn')?.parentNode.removeChild($('#proxywarn')); return; }
        if (j.status === 'done') { S.seenDone.add(jid); onJobFinished(j); return; }
        await new Promise(r => setTimeout(r, 1000));
      }
    });
    const i = p.info || {};
    $('#vidwarn').innerHTML = `<div class="card tight" id="proxywarn">${ic('film', 15)} <b>Готовлю плавное превью</b> <span class="hint">исходник ${esc((i.vcodec || '').toUpperCase())} ${i.height || ''}p ${Math.round(i.fps || 0)} fps тяжело играть в плеере — делаю лёгкую копию только для просмотра, рендер будет из оригинала</span><div class="bar"><i id="proxybar" style="width:0%"></i></div></div>`;
  }
}
function stopEditor() {
  if (!E) return;
  clearTimeout(E.raf);
  try { E.audio && E.audio.pause(); } catch (e) { }
  try { E.v.pause(); E.v.removeAttribute('src'); E.v.load(); } catch (e) { }
  Object.values(E.adMedia).forEach(x => { try { x.el.pause && x.el.pause(); } catch (e) { } });
  E = null;
}
function updEngChip() {
  const c = $('#engchip');
  if (!c) return;
  const e = E.p.engine;
  c.className = 'chip ' + (e === 'ai' ? 'ac' : e ? 'ok' : '');
  c.innerHTML = e === 'ai' ? ic('spark', 12) + 'Выбрано ИИ' : e === 'slice' ? ic('slice', 12) + 'Нарезка' : e ? ic('bolt', 12) + 'Алгоритм' : 'Не проанализирован';
}
const saveMoments = debounce(() => E && api.save_project(E.p.id, { moments: E.p.moments }), 500);
const saveLook = debounce(() => E && api.save_project(E.p.id, {
  layout: E.layout, subtitles: E.subs, title_overlay: E.title, music: E.music, texts: E.texts, cut: E.cut, fx: E.fx, moments: E.p.moments,
}), 500);

function analyzePop(anchor) {
  document.querySelector('.pop')?.remove();
  const h = S.settings.highlights;
  const hasAI = !!(S.settings.ai.api_key || (S.boot.providers[S.settings.ai.provider] || {}).nokey);
  const pop = document.createElement('div');
  pop.className = 'pop';
  const r = anchor.getBoundingClientRect();
  pop.style.top = (r.bottom + 8) + 'px';
  pop.style.left = Math.max(10, r.right - 320) + 'px';
  pop.style.position = 'fixed';
  pop.innerHTML = `<div class="stack">
    <div class="field"><label>Как искать</label><div class="seg" id="amode">
      <button data-v="auto">Авто</button><button data-v="heuristic">Без ИИ</button><button data-v="ai">Нейросеть</button></div>
      <span class="hint">${hasAI ? 'Нейросеть подключена' : 'Нейросеть не подключена — будет работать алгоритм'}</span></div>
    <div class="grid3"><div class="field"><label>Клипов</label><input class="inp sm" id="acnt" type="number" min="1" max="100" value="${h.count}"></div>
      <div class="field"><label>Мин, с</label><input class="inp sm" id="amin" type="number" value="${h.min_len}"></div>
      <div class="field"><label>Макс, с</label><input class="inp sm" id="amax" type="number" value="${h.max_len}"></div></div>
    <div class="stack" style="gap:9px">
      <label class="tg"><span class="sw"><input type="checkbox" id="aspeech" checked><i></i></span>Распознать речь${E.p.has_transcript ? ' <span class="sub">(уже есть)</span>' : ''}</label>
      ${E.p.has_transcript ? `<label class="tg"><span class="sw"><input type="checkbox" id="aretr"><i></i></span>Распознать заново</label>` : ''}
      <label class="tg"><span class="sw"><input type="checkbox" id="achat" ${h.use_chat ? 'checked' : ''}><i></i></span>Учитывать чат${E.p.chat ? '' : ' <span class="sub">(нет файла чата)</span>'}</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="ascene" ${h.use_scenes ? 'checked' : ''}><i></i></span>Динамика кадра <span class="sub">медленнее</span></label>
      <label class="tg"><span class="sw"><input type="checkbox" id="avis" ${S.settings.ai.vision ? 'checked' : ''}><i></i></span>ИИ смотрит кадры <span class="sub">нужна vision-модель</span></label>
    </div>
    <button class="btn pri" id="ago">${ic('spark', 16)}Запустить анализ</button></div>`;
  document.body.appendChild(pop);
  let mode = h.mode;
  const segs = $$('#amode button', pop);
  const upd = () => segs.forEach(b => b.classList.toggle('on', b.dataset.v === mode));
  segs.forEach(b => b.onclick = () => { mode = b.dataset.v; upd(); });
  upd();
  const off = e => { if (!pop.contains(e.target) && e.target !== anchor) { pop.remove(); document.removeEventListener('mousedown', off); } };
  setTimeout(() => document.addEventListener('mousedown', off), 10);
  $('#ago', pop).onclick = async () => {
    const opts = {
      mode, count: +$('#acnt', pop).value, min_len: +$('#amin', pop).value, max_len: +$('#amax', pop).value,
      speech: $('#aspeech', pop).checked, retranscribe: $('#aretr', pop)?.checked, use_chat: $('#achat', pop).checked,
      use_scenes: $('#ascene', pop).checked, vision: $('#avis', pop).checked,
    };
    pop.remove();
    await api.analyze(E.p.id, opts);
    toast('info', 'Анализ запущен — прогресс в **Задачах** и здесь');
    pollJobs();
  };
}

/* ---- timeline */
function drawTimeline() {
  if (!E) return;
  const c = $('#tlc'), w = $('#tlw');
  if (!c || !w) return;
  const dpr = devicePixelRatio || 1, W = w.clientWidth, H = w.clientHeight;
  c.width = W * dpr; c.height = H * dpr;
  const g = c.getContext('2d');
  const FG = CSSV('--fgrgb') || '255,255,255';
  g.scale(dpr, dpr);
  g.clearRect(0, 0, W, H);
  const dur = E.p.info.duration || 1;
  // grid
  g.strokeStyle = `rgba(${FG},.05)`;
  g.fillStyle = `rgba(${FG},.28)`;
  g.font = '10px Inter';
  const step = [60, 300, 600, 1800, 3600].find(s => dur / s < 12) || 7200;
  for (let t = 0; t < dur; t += step) {
    const x = t / dur * W;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H - 14); g.stroke();
    g.fillText(fmtT(t), x + 3, H - 3);
  }
  // curve
  const cv = E.p.curve || [];
  if (cv.length) {
    const mx = Math.max(...cv, 0.001);
    const grad = `rgba(${FG},.55)`;
    g.beginPath(); g.moveTo(0, H - 16);
    cv.forEach((v, i) => g.lineTo(i / (cv.length - 1) * W, H - 16 - v / mx * (H - 34)));
    g.lineTo(W, H - 16); g.closePath();
    const fill = g.createLinearGradient(0, 0, 0, H);
    fill.addColorStop(0, `rgba(${FG},.18)`); fill.addColorStop(1, `rgba(${FG},0)`);
    g.fillStyle = fill; g.fill();
    g.strokeStyle = grad; g.lineWidth = 1.5; g.stroke();
  } else {
    g.fillStyle = `rgba(${FG},.25)`; g.font = '12px Inter';
    g.fillText('Нажмите «Найти моменты», чтобы построить график активности', 12, H / 2);
  }
  // moments
  (E.p.moments || []).forEach(mm => {
    const x = mm.start / dur * W, w2 = Math.max(4, (mm.end - mm.start) / dur * W);
    const on = mm.id === E.active, sel = E.sel.has(mm.id);
    g.fillStyle = on ? CSSV('--hot') : sel ? `rgba(${FG},.9)` : `rgba(${FG},.22)`;
    roundRect(g, x, 2, w2, 8, 3); g.fill();
    if (on) { g.fillStyle = 'rgba(59,130,246,.12)'; g.fillRect(x, 10, w2, H - 26); }
  });
  $('#tlinfo').innerHTML = `<span class="muted">${(E.p.moments || []).length} моментов · выбрано ${E.sel.size}</span>`;
}
const CSSV = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/* ---- right panel */
function drawPanel() {
  const tabs = [['moments', 'Моменты', 'spark'], ['frame', 'Кадр', 'crop'], ['subs', 'Субтитры', 'sub'], ['text', 'Текст', 'text'],
    ['music', 'Музыка', 'music'], ['done', 'Готовые', 'film']];
  const nDone = (E.p.clips || []).filter(c => c.output).length;
  const pt = $('#ptabs'), fromX = pt._x, prevTab = pt._tab;
  pt.innerHTML = tabs.map(t => `<button data-t="${t[0]}" class="${E.tab === t[0] ? 'on' : ''}" title="${t[1]}">${ic(t[2], 16)}<span>${t[1]}</span>${t[0] === 'done' && nDone ? `<em>${nDone}</em>` : ''}${t[0] === 'music' && E.music.file ? '<em class="dotm"></em>' : ''}</button>`).join('') + '<i class="tab-ind"></i>';
  slideInd(pt, $('.tab-ind', pt), $('button.on', pt), 'x', fromX);
  pt._x = $('button.on', pt)?.offsetLeft; pt._tab = E.tab;
  pt.onclick = e => { const b = e.target.closest('[data-t]'); if (b && b.dataset.t !== E.tab) { E.tab = b.dataset.t; drawPanel(); } };
  if (prevTab !== E.tab) { const pb = $('#pbody'); pb.classList.remove('swap'); void pb.offsetWidth; pb.classList.add('swap'); pb.scrollTop = 0; }
  ({ moments: tabMoments, frame: tabFrame, subs: tabSubs, text: tabText, music: tabMusic, done: tabDone })[E.tab]();
  drawFoot();
  drawRects();
}
function drawFoot() {
  const n = E.sel.size;
  E.accs = E.accs || new Set();
  const accs = (S.accounts || []).filter(a => a.enabled !== false);
  $('#pfoot').innerHTML = `${accs.length ? `<div class="row wrap" style="gap:5px"><span class="hint" style="margin-right:2px">Аккаунты:</span>${accs.map(a =>
    `<button class="btn sm ${E.accs.has(a.id) ? 'on' : ''}" data-acc="${a.id}"><span class="ava" style="width:14px;height:14px;font-size:8px;background:${esc(a.color)}">${esc((a.name || '?')[0])}</span>${esc(a.name)}</button>`).join('')}</div>` : ''}
    <div class="row" style="gap:6px"><select class="inp sm" id="fenc" title="Видеокарта для рендера" style="width:auto;max-width:120px">${encOptions(E.enc)}</select>
    <button class="btn sm ${E.renderSubs ? 'on' : ''}" id="fsubs" title="Субтитры">${ic('type', 14)}</button>
    <button class="btn sm ${E.renderAds ? 'on' : ''}" id="fads" title="Реклама (ротация баннеров)">${ic('ad', 14)}</button>
    <button class="btn pri" style="flex:1" id="rnd" ${n ? '' : 'disabled'}>${ic('scissors', 15)}Рендер выбранных (${n})</button></div>`;
  $$('[data-acc]', $('#pfoot')).forEach(b => b.onclick = () => { E.accs.has(b.dataset.acc) ? E.accs.delete(b.dataset.acc) : E.accs.add(b.dataset.acc); drawFoot(); });
  $('#fsubs').onclick = () => { E.renderSubs = !E.renderSubs; drawFoot(); };
  $('#fenc').onchange = e => { E.enc = e.target.value; };
  $('#fads').onclick = () => { E.renderAds = !E.renderAds; drawFoot(); };
  $('#rnd').onclick = () => renderMoments(E.p.moments.filter(x => E.sel.has(x.id)));
}
async function renderMoments(list) {
  if (!list.length) return;
  await api.save_project(E.p.id, { moments: E.p.moments, layout: E.layout, subtitles: E.subs, music: E.music, texts: E.texts, cut: E.cut, fx: E.fx });
  const accs = [...(E.accs || [])];
  await api.render(E.p.id, list, { layout: E.layout, subtitles: E.subs, subs: E.renderSubs, ads: E.renderAds, accounts: accs, title_overlay: E.title, encoder: E.enc,
    music: E.music, texts: E.texts, cut: E.cut, fx: E.fx });
  toast('ok', `В очереди рендера: **${list.length}**${accs.length ? ` · разные клипы по ${accs.length} аккаунтам` : ''}`);
  pollJobs();
}

function tabMoments() {
  const b = $('#pbody');
  const ms = E.p.moments || [];
  if (!ms.length) {
    b.innerHTML = `<div class="empty" style="padding:50px 10px"><div class="art">${ic('spark', 34)}</div><b>Моментов пока нет</b>
      Нажмите «Найти моменты» — fClipo проанализирует стрим.<br>Или добавьте свой кнопкой «+ Момент».</div>`;
    return;
  }
  const runningAn = S.jobs.find(j => j.project_id === E.p.id && j.kind === 'analyze' && j.status === 'running');
  b.innerHTML = `${runningAn ? `<div class="card" style="margin-bottom:10px;padding:12px">${ic('spark', 15)} ${esc(runningAn.message)}<div class="bar"><i style="width:${runningAn.progress * 100}%"></i></div></div>` : ''}
    <div class="row" style="margin-bottom:10px"><span class="ck ${E.sel.size === ms.length ? 'on' : ''}" id="selall"></span>
    <span class="muted" style="font-size:12.5px">Выбрать все</span><div style="flex:1"></div>
    <button class="btn sm" id="aititles" title="ИИ придумает заголовок по теме каждого выбранного фрагмента">${ic('spark', 13)}Заголовки</button>
    <div class="seg"><button data-sort="score">По силе</button><button data-sort="time">По времени</button></div></div>
    <div id="mlist">${ms.map(momCard).join('')}</div>`;
  $('#aititles').onclick = async () => {
    if (!E.sel.size) return toast('err', 'Выберите моменты');
    await api.ai_titles(E.p.id, [...E.sel]); toast('info', 'ИИ придумывает заголовки по теме фрагментов…'); pollJobs();
  };
  $('#selall').onclick = () => { if (E.sel.size === ms.length) E.sel.clear(); else ms.forEach(x => E.sel.add(x.id)); drawPanel(); drawTimeline(); };
  $$('[data-sort]', b).forEach(x => x.onclick = () => {
    ms.sort(x.dataset.sort === 'time' ? (a, c) => a.start - c.start : (a, c) => (c.score || 0) - (a.score || 0));
    saveMoments(); drawPanel();
  });
  const list = $('#mlist');
  list.onclick = e => {
    const card = e.target.closest('.mom'); if (!card) return;
    const mm = ms.find(x => x.id === card.dataset.id);
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (e.target.closest('.ck')) { E.sel.has(mm.id) ? E.sel.delete(mm.id) : E.sel.add(mm.id); drawFoot(); e.target.closest('.ck').classList.toggle('on'); drawTimeline(); return; }
    if (a === 'play') { playMoment(mm); }
    else if (a === 'in') { mm.start = +E.v.currentTime.toFixed(1); if (mm.end <= mm.start) mm.end = mm.start + 15; saveMoments(); refreshCard(mm); }
    else if (a === 'out') { mm.end = +E.v.currentTime.toFixed(1); if (mm.end <= mm.start) mm.start = Math.max(0, mm.end - 15); saveMoments(); refreshCard(mm); }
    else if (a === 'render') { renderMoments([mm]); }
    else if (a === 'del') { E.p.moments = ms.filter(x => x !== mm); E.sel.delete(mm.id); saveMoments(); drawPanel(); drawTimeline(); }
    else if (!e.target.closest('input')) { setActive(mm); }
  };
  list.onchange = e => {
    const card = e.target.closest('.mom'); if (!card) return;
    const mm = ms.find(x => x.id === card.dataset.id);
    const hms = e.target.closest('.hms');
    const f = hms ? hms.dataset.f : e.target.dataset.f;
    if (f === 'title') mm.title = e.target.value;
    else { const v = hms ? hmsValue(hms) : parseT(e.target.value); if (v != null) mm[f] = clamp(v, 0, E.p.info.duration); refreshCard(mm); }
    saveMoments(); drawTimeline();
  };
}
function momCard(mm, i) {
  const [bg, fg] = scoreColor(mm.score);
  const job = S.jobs.find(j => j.meta?.clip_id === mm.id && (j.status === 'running' || j.status === 'queued'));
  return `<div class="mom ${mm.id === E.active ? 'act' : ''} ${i !== undefined ? 'enter' : ''}" data-id="${mm.id}" style="--i:${Math.min(i || 0, 10)}">
    <div class="top"><span class="ck ${E.sel.has(mm.id) ? 'on' : ''}"></span>
      <input class="t" data-f="title" value="${esc(mm.title)}">
      ${mm.score ? `<span class="score" style="background:${bg};color:${fg}">${(+mm.score).toFixed(1)}</span>` : ''}</div>
    <div class="times">
      <button class="btn sm icon" data-a="play" title="Смотреть">${ic('play', 13)}</button>
      ${hmsField(mm.start, 'start')}<span class="muted">→</span>
      ${hmsField(mm.end, 'end')}<span class="len">${Math.round(mm.end - mm.start)}с</span>
      <div class="acts">
        <button class="btn sm icon ghost" data-a="in" title="Начало = текущее место">[</button>
        <button class="btn sm icon ghost" data-a="out" title="Конец = текущее место">]</button>
        <button class="btn sm icon ghost" data-a="render" title="Рендер только этого">${ic('scissors', 14)}</button>
        <button class="btn sm icon ghost danger" data-a="del" title="Удалить">${ic('trash', 14)}</button></div></div>
    ${mm.reason ? `<div class="why">${mm.source?.startsWith('ai') ? ic('spark', 12) + ' ' : ''}${esc(mm.reason)}</div>` : ''}
    ${job ? `<div class="prog"><i style="width:${job.progress * 100}%"></i></div>` : ''}</div>`;
}
function refreshCard(mm) {
  const el = $(`.mom[data-id="${mm.id}"]`);
  if (el) { el.outerHTML = momCard(mm); }
  drawTimeline();
}
function setActive(mm) {
  const changed = E.active !== mm.id;
  E.active = mm.id;
  if (changed) { E.frameSel = -1; E.textSel = null; if (['frame', 'subs', 'text', 'music'].includes(E.tab)) setTimeout(drawPanel, 0); }
  $$('.mom').forEach(x => x.classList.toggle('act', x.dataset.id === mm.id));
  E.v.currentTime = mm.start;
  loadWords(mm);
  drawTimeline();
}
function playMoment(mm) {
  setActive(mm);
  E.loop = mm;
  E.v.play();
}
async function loadWords(mm) {
  if (!E || E.wordsFor === mm.id) return;
  E.wordsFor = mm.id;
  E.words = [];
  const w = await api.words(E.p.id, mm.start, mm.end);
  if (E && E.wordsFor === mm.id) E.words = (w || []).map(x => ({ ...x, s: x.s + mm.start, e: x.e + mm.start }));
}

/* ---- frame / layout tab */
function tabFrame() {
  const L = curLayout();
  const mini = {
    blur: '<i style="position:absolute;inset:0;background:linear-gradient(#3a3a3a,#222);filter:blur(1px)"></i><i style="position:absolute;left:0;right:0;top:15px;height:14px;background:#bdbdbd"></i>',
    crop: '<i style="position:absolute;inset:0;background:#bdbdbd"></i>',
    split: '<i style="position:absolute;left:0;right:0;top:0;height:60%;background:#e5e5e5"></i><i style="position:absolute;left:0;right:0;bottom:0;height:40%;background:#3B82F6"></i>',
    original: '<i style="position:absolute;left:-6px;right:-6px;top:15px;height:14px;background:#bdbdbd"></i>',
  };
  const b = $('#pbody');
  b.innerHTML = `<div class="sec-t">Раскладка</div>
    <div class="lay">${[['blur', 'Размытый фон'], ['crop', 'Кроп'], ['split', 'Игра + вебка'], ['original', 'Оригинал']].map(x =>
    `<button data-l="${x[0]}" class="${L.mode === x[0] ? 'on' : ''}"><span class="mini">${mini[x[0]]}</span>${x[1]}</button>`).join('')}</div>
    <div class="stack" style="margin-top:16px" id="lopts"></div>
    <div class="sec-t" style="margin-top:20px">${ic('eye', 13)}Скрыть надписи на видео</div>
    <div class="stack" id="covbox"></div><div id="fextra"></div>`;
  drawCoverBox(L);
  frameExtras($('#fextra'));
  $$('[data-l]', b).forEach(x => x.onclick = () => { L.mode = x.dataset.l; saveLook(); tabFrame(); drawRects(); });
  const o = $('#lopts');
  const sl = (key, label, min, max, step, val, fmt = v => v) => `<div class="field"><div class="lbl">${label}<span class="v" id="v_${key}">${fmt(val)}</span></div>
    <input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
  if (L.mode === 'blur') o.innerHTML = sl('zoom', 'Приближение', 1, 1.8, 0.01, L.zoom || 1, v => (+v).toFixed(2) + '×') +
    `<p class="hint">Видео по центру, сверху и снизу — размытая копия. Хорошо для любых стримов.</p>`;
  if (L.mode === 'crop') o.innerHTML = sl('crop_x', 'Сдвиг по горизонтали', 0, 1, 0.01, L.crop_x ?? 0.5, v => Math.round(v * 100) + '%') +
    sl('zoom', 'Приближение', 1, 2, 0.01, L.zoom || 1, v => (+v).toFixed(2) + '×');
  if (L.mode === 'split') o.innerHTML = `<div class="row" style="gap:6px;flex-wrap:wrap"><button class="btn pri" id="fcam">${ic('target', 15)}Найти вебку автоматически</button>
    <button class="btn" id="fcam2" ${E.camOpts?.length > 1 ? '' : 'hidden'}>${ic('refresh', 15)}Другая вебка</button></div>
    <p class="hint">Программа ищет лицо стримера и ставит рамку <b style="color:var(--hot)">ВЕБКА</b> по краям окна камеры. Рамки можно поправить вручную: перетащите на видео слева, уголок — размер.</p>
    <label class="tg"><span class="sw"><input type="checkbox" id="camauto" ${L.cam_auto ? 'checked' : ''}><i></i></span>Искать вебку в каждом клипе <span class="sub">и следить за ней, если камера двигается</span></label>` +
    `<div class="field"><label>Вебка в ролике</label><div class="seg" id="camtopv"><button data-v="0" class="${!L.cam_top ? 'on' : ''}">Снизу</button><button data-v="1" class="${L.cam_top ? 'on' : ''}">Сверху</button></div></div>` +
    sl('split_ratio', 'Высота игры', 0.3, 0.75, 0.01, L.split_ratio || 0.62, v => Math.round(v * 100) + '%') +
    `<button class="btn sm" id="rstr">${ic('refresh', 14)}Сбросить рамки</button>`;
  if (L.mode === 'original') o.innerHTML = `<p class="hint">Клип сохранится в исходном формате (горизонтально). Реклама и субтитры применяются.</p>`;
  $$('input[type=range]', o).forEach(r => {
    const upd = () => { r.style.setProperty('--p', (r.value - r.min) / (r.max - r.min) * 100 + '%'); };
    upd();
    r.oninput = () => { L[r.dataset.k] = +r.value; $('#v_' + r.dataset.k).textContent = r.dataset.k === 'zoom' ? (+r.value).toFixed(2) + '×' : Math.round(r.value * 100) + '%'; upd(); saveLook(); };
  });
  $$('#camtopv button').forEach(b => b.onclick = () => { L.cam_top = b.dataset.v === '1'; $$('#camtopv button').forEach(q => q.classList.toggle('on', q === b)); E.dirty = true; saveLook(); });
  if ($('#camauto')) $('#camauto').onchange = e => { L.cam_auto = e.target.checked; saveLook(); };
  if ($('#fcam')) $('#fcam').onclick = () => findCam(false);
  if ($('#fcam2')) $('#fcam2').onclick = nextCam;
  if ($('#rstr')) $('#rstr').onclick = () => {
    L.game = { x: 0, y: 0, w: 1, h: 1 }; L.cam = { x: 0, y: 0.62, w: 0.27, h: 0.38 }; L.cam_auto = false; saveLook(); drawRects(); tabFrame();
  };
  // first time «Игра + вебка»: the default corner box is almost never the webcam — look for it right away
  if (L.mode === 'split' && !L.cam_found && L.cam_auto === undefined) findCam(true);
}
// «Скрыть надписи»: a box on the source video that is blurred before the 9:16 layout (streamer's own captions…)
const COVER_PRESETS = { bottom: { x: 0.1, y: 0.8, w: 0.8, h: 0.15 }, top: { x: 0.1, y: 0.04, w: 0.8, h: 0.14 } };
function drawCoverBox(L) {
  const el = $('#covbox'); if (!el) return;
  const c = L.cover || {};
  el.innerHTML = `<label class="tg"><span class="sw"><input type="checkbox" id="coven" ${c.enabled ? 'checked' : ''}><i></i></span>Размыть область <span class="sub">субтитры стримера, чат, донаты</span></label>
    ${c.enabled ? `<div class="row" style="gap:6px;flex-wrap:wrap"><button class="btn sm" data-cp="bottom">${ic('minus', 13)}Внизу кадра</button><button class="btn sm" data-cp="top">${ic('minus', 13)}Вверху кадра</button></div>
    <p class="hint">Рамку <b style="color:#FFCB7A">СКРЫТЬ</b> можно двигать и тянуть за уголок прямо на видео слева.</p>` : ''}`;
  $('#coven').onchange = e => {
    L.cover = Object.assign({ ...COVER_PRESETS.bottom }, L.cover || {}, { enabled: e.target.checked });
    saveLook(); drawRects(); drawCoverBox(L); E.dirty = true;
  };
  $$('[data-cp]', el).forEach(b => b.onclick = () => { L.cover = { ...COVER_PRESETS[b.dataset.cp], enabled: true }; saveLook(); drawRects(); E.dirty = true; });
}
async function findCam(silent) {
  const L = curLayout(), b = $('#fcam');
  if (!E?.p?.id) return;
  L.cam_found = true;
  if (b) { b.disabled = true; b.innerHTML = `${ic('refresh', 15)}Ищу вебку…`; }
  let r;
  try { r = await api.detect_cam(E.p.id, null, null); } catch (e) { r = { ok: false, error: String(e.message || e) }; }
  if (b && b.isConnected) { b.disabled = false; b.innerHTML = `${ic('target', 15)}Найти вебку автоматически`; }
  if (r.ok && r.cam) {
    E.camOpts = [r.cam, ...(r.alts || [])]; E.camIdx = 0;
    const b2 = $('#fcam2'); if (b2) b2.hidden = E.camOpts.length < 2;
    L.cam = r.cam; L.cam_auto = true; saveLook(); drawRects(); E.dirty = true;
    const c = $('#camauto'); if (c) c.checked = true;
    toast('ok', 'Вебка найдена — рамка поставлена по краям камеры');
  } else if (r.fullcam) {
    toast('warn', 'Камера на весь экран — для такого видео лучше «Кроп» или «Размытый фон»');
  } else if (!silent) {
    toast('err', `Вебку не нашёл${r.error ? ': ' + r.error : ''}. Поставьте рамку вручную.`);
  }
}
// «Другая вебка»: the next place that also looks like a webcam (second camera, a face in the game…)
function nextCam() {
  const L = curLayout(), o = E.camOpts || [];
  if (o.length < 2) return;
  E.camIdx = ((E.camIdx || 0) + 1) % o.length;
  L.cam = { ...o[E.camIdx] }; L.cam_auto = false;  // the chosen box is kept for every clip
  const c = $('#camauto'); if (c) c.checked = false;
  saveLook(); drawRects(); E.dirty = true;
  toast('ok', `Вебка ${E.camIdx + 1} из ${o.length} — рамка закреплена для всех клипов`);
}
function drawRects() {
  const box = $('#rects');
  if (!box || !E) return;
  const Lc = curLayout(), split = Lc.mode === 'split', cov = Lc.cover?.enabled;
  // projects made by Autoclips / older versions may lack a box — never let a missing one break the editor
  if (!Lc.game) Lc.game = { x: 0, y: 0, w: 1, h: 1 };
  if (!Lc.cam) Lc.cam = { x: 0, y: 0.62, w: 0.27, h: 0.38 };
  if (cov && Lc.cover.w == null) Object.assign(Lc.cover, COVER_PRESETS.bottom, { enabled: true });
  if (!split && !cov) { box.innerHTML = ''; return; }
  const v = E.v;
  const pr = $('#player').getBoundingClientRect(), vr = v.getBoundingClientRect();
  const ox = vr.left - pr.left, oy = vr.top - pr.top, W = vr.width, H = vr.height;
  const mk = (k, cls, label) => {
    const R = curLayout()[k];
    return `<div class="rect ${cls}" data-k="${k}" style="left:${ox + R.x * W}px;top:${oy + R.y * H}px;width:${R.w * W}px;height:${R.h * H}px"><span>${label}</span><i class="hd"></i></div>`;
  };
  box.innerHTML = (split ? mk('game', 'g', 'ИГРА') + mk('cam', 'c', 'ВЕБКА') : '') + (cov ? mk('cover', 'k', 'СКРЫТЬ') : '');
  $$('.rect', box).forEach(el => el.onmousedown = e => {
    e.preventDefault();
    const R = curLayout()[el.dataset.k], sx = e.clientX, sy = e.clientY, o = { ...R }, rs = e.target.classList.contains('hd');
    const mv = ev => {
      const dx = (ev.clientX - sx) / W, dy = (ev.clientY - sy) / H;
      if (rs) { R.w = clamp(o.w + dx, 0.05, 1 - R.x); R.h = clamp(o.h + dy, 0.05, 1 - R.y); }
      else { R.x = clamp(o.x + dx, 0, 1 - R.w); R.y = clamp(o.y + dy, 0, 1 - R.h); }
      E.dirty = true; el.style.left = ox + R.x * W + 'px'; el.style.top = oy + R.y * H + 'px'; el.style.width = R.w * W + 'px'; el.style.height = R.h * H + 'px';
    };
    const up = () => {
      removeEventListener('mousemove', mv); removeEventListener('mouseup', up);
      if (el.dataset.k === 'cam') { curLayout().cam_auto = false; const c = $('#camauto'); if (c) c.checked = false; } // a hand-placed box wins
      saveLook();
    };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}

/* ---- live 9:16 preview */
// «Скрыть надписи»: the same area the renderer blurs (core/render.py, cover) — returns a canvas to draw from
function coverSrc(v, L) {
  const c0 = L && L.cover;
  if (!c0 || !c0.enabled || !v.videoWidth) return v;
  const sc = Math.min(1, 960 / v.videoWidth), w = Math.round(v.videoWidth * sc), h = Math.round(v.videoHeight * sc);
  const c = coverSrc._c || (coverSrc._c = document.createElement('canvas'));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  g.filter = 'none'; g.drawImage(v, 0, 0, w, h);
  const x = c0.x * w, y = c0.y * h, cw = c0.w * w, ch = c0.h * h;
  g.save(); g.beginPath(); g.rect(x, y, cw, ch); g.clip(); g.filter = 'blur(16px) brightness(0.96)';
  g.drawImage(v, 0, 0, w, h); g.restore();
  return c;
}
function drawLayout(g, v, W, H, L) {
  g.fillStyle = '#050608'; g.fillRect(0, 0, W, H);
  const vw = v.videoWidth || v.width || 0, vh = v.videoHeight || v.height || 0;
  if (!vw) { g.fillStyle = 'rgba(255,255,255,.2)'; g.font = '600 22px Inter'; g.textAlign = 'center'; g.fillText('Загрузка видео…', W / 2, H / 2); g.textAlign = 'start'; return; }
  const cover = (sx, sy, sw, sh, dx, dy, dw, dh) => {
    const r = Math.max(dw / sw, dh / sh), cw = dw / r, ch = dh / r;
    g.drawImage(v, sx + (sw - cw) / 2, sy + (sh - ch) / 2, cw, ch, dx, dy, dw, dh);
  };
  if (L.mode === 'original') {
    const r = Math.min(W / vw, H / vh); const dw = vw * r, dh = vh * r;
    g.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } else if (L.mode === 'crop') {
    const z = L.zoom || 1, cw = Math.min(vw, vh * W / H) / z, ch = vh / z;
    g.drawImage(v, (vw - cw) * (L.crop_x ?? .5), (vh - ch) / 2, cw, ch, 0, 0, W, H);
  } else if (L.mode === 'split') {
    const r = clamp(L.split_ratio || .62, .2, .8), gh = H * r, ch = H - gh;
    const parts = L.cam_top ? [['cam', 0, ch], ['game', ch, gh]] : [['game', 0, gh], ['cam', gh, ch]];
    const DEF = { game: { x: 0, y: 0, w: 1, h: 1 }, cam: { x: 0, y: 0.62, w: 0.27, h: 0.38 } };
    parts.forEach(([k, y, h]) => { const R = L[k] || DEF[k]; cover(R.x * vw, R.y * vh, R.w * vw, R.h * vh, 0, y, W, h); });
  } else {
    // blurred background: draw into a tiny canvas and upscale — same look, ~40× cheaper than blur() at full size
    const bw = 68, bh = Math.round(bw * H / W);
    const bc = drawLayout._bg || (drawLayout._bg = document.createElement('canvas'));
    if (bc.width !== bw) { bc.width = bw; bc.height = bh; }
    const bg = bc.getContext('2d');
    bg.filter = 'blur(2px) brightness(.82) saturate(1.15)';
    const r = Math.max(bw / vw, bh / vh), cw = bw / r, ch = bh / r;
    bg.drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, -4, -4, bw + 8, bh + 8);
    g.save(); g.imageSmoothingQuality = 'high'; g.drawImage(bc, 0, 0, W, H); g.restore();
    const z = L.zoom || 1, dw = W * z, dh = dw * vh / vw;
    g.save(); g.beginPath(); g.rect(0, 0, W, H); g.clip();
    g.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh); g.restore();
  }
}
function titleText(mm) {
  const T = E.title, video = E.p.name || '', clip = mm ? mm.title || '' : '';
  const generic = !clip || /^(Часть|Момент|Мой момент)\s*[\d:]*$/.test(clip.trim());
  if (mm && (mm.title_text || '').trim()) return mm.title_text; // own title typed for this clip wins
  if (T.source === 'video') return video;
  if (T.source === 'custom') return (T.custom || '{video}').replace('{video}', video).replace('{clip}', clip).replace('{n}', '1');
  return generic ? video : clip;
}
function drawTitle(g, W, H, v, mm) {
  const T = E.title, text0 = titleText(mm); if (!text0) return;
  const text = T.uppercase ? text0.toUpperCase() : text0;
  let seams = [];
  const L = E.layout;
  if (L.mode === 'blur' && v.videoWidth) { const fh = Math.min(H, W * (L.zoom || 1) * v.videoHeight / v.videoWidth), top = (H - fh) / 2; if (top > 4) seams = [top, top + fh]; }
  let y = T.position === 'top' ? (seams.length ? seams[0] / 2 : H * 0.12) : (seams.length ? seams[1] + (H - seams[1]) * 0.62 : H * 0.88);
  if (L.mode === 'split') y = L.cam_top ? H * 0.93 : H * 0.07; // in the game part, not over the webcam (core/render.py split_title_y)
  const size = (T.size || 72) * H / 1920;
  // the shadowed text is rasterised once into a buffer and only copied per frame (shadowBlur is costly on the GPU)
  const key = [text, T.style, T.color, T.font, size, W].join('|');
  if (drawTitle._key !== key) {
    const c = drawTitle._c || (drawTitle._c = document.createElement('canvas'));
    const m = c.getContext('2d');
    m.font = `800 ${size}px "${cssFont(T.font || 'Montserrat')}", Montserrat`;
    const words = text.split(/\s+/), maxW = W * 0.84, lines = [''];
    words.forEach(w => { const t = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w; if (m.measureText(t).width > maxW && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = t; });
    const lh = size * 1.18, pad = size * 0.5;
    c.width = W; c.height = Math.ceil(lines.length * lh + pad * 2);
    m.font = `800 ${size}px "${cssFont(T.font || 'Montserrat')}", Montserrat`; m.textAlign = 'center'; m.textBaseline = 'middle';
    lines.forEach((ln, i) => {
      const yy = pad + lh / 2 + i * lh;
      if (T.style === 'box') { const w = m.measureText(ln).width + size * 0.6; m.fillStyle = 'rgba(0,0,0,.8)'; m.fillRect(W / 2 - w / 2, yy - lh / 2, w, lh); }
      if (T.style === 'outline') { m.lineWidth = size * 0.16; m.strokeStyle = '#000'; m.lineJoin = 'round'; m.strokeText(ln, W / 2, yy); }
      if (T.style !== 'box' && T.style !== 'outline') { m.shadowColor = 'rgba(0,0,0,.75)'; m.shadowBlur = size * 0.25; m.shadowOffsetY = size * 0.05; }
      m.fillStyle = T.color || '#fff'; m.fillText(ln, W / 2, yy);
    });
    drawTitle._key = key; drawTitle._h = c.height;
    // fonts may still be loading: rebuild once they are ready
    document.fonts && document.fonts.ready.then(() => { if (drawTitle._key === key && !drawTitle._fontsOk) { drawTitle._fontsOk = true; drawTitle._key = ''; } });
  }
  g.drawImage(drawTitle._c, 0, y - drawTitle._h / 2);
}

/* ---- ads in editor preview */
async function loadAdMedia() {
  S.ads = await api.ads_list();
  if (!E) return;
  for (const a of S.ads) {
    if (!a.file_url || E.adMedia[a.id]) continue;
    E.adMedia[a.id] = mediaFor(a);
  }
}
function mediaFor(a) {
  const isImg = /\.(png|jpe?g|webp|bmp|gif)$/i.test(a.file || '');
  const el = isImg ? new Image() : document.createElement('video');
  el.crossOrigin = 'anonymous';
  el.src = a.file_url;
  if (!isImg) { el.muted = true; el.loop = true; el.playsInline = true; el.play().catch(() => { }); }
  return { el, img: isImg, cache: null, cacheKey: '' };
}
// same rules as core/render.py ad_occurrences / plan_ads — keep them in step
function adOccurrences(a, dur, len) {
  if (a.enabled === false) return [];
  if (a.mode === 'insert' && a.anchor === 'end') return [dur];
  if (a.whole && a.mode !== 'insert') return [0];
  const L = Math.min(dur, Math.max(0.1, len ?? (+a.duration || 5))), last = Math.max(0, dur - L);
  const when = a.when || 'time';
  const st = when === 'start' ? Math.min(0.3, last) : when === 'middle' ? last / 2 : when === 'end' ? Math.max(0, last - 0.3) : Math.max(0, +a.start || 0);
  const out = [];
  if (a.repeat && (when === 'time' || when === 'start')) {
    const step = Math.max(1, +a.interval || 60), n = +a.max_count || 0;
    for (let t = st; t < dur - 0.05 && (!n || out.length < n) && out.length < 500; t += step) out.push(t);
  } else if (st < dur - 0.05) out.push(st);
  if (!out.length && a.mode !== 'insert') out.push(last); // short clip: show it at the end instead of never
  return out;
}
function adHeight(a, media, W, H) {
  const el = media?.el; const nw = media ? (media.img ? el.naturalWidth : el.videoWidth) : 0, nh = media ? (media.img ? el.naturalHeight : el.videoHeight) : 0;
  return nw && nh ? Math.min(1, (a.scale || 0.62) * W * nh / nw / H) : 0.12;
}
function planAds(list, dur, lenOf, hOf) {
  const out = {}, busy = [];
  const first = a => adOccurrences(a, dur, lenOf(a))[0] ?? 1e9;
  for (const a of [...list].sort((p, q) => first(p) - first(q))) {
    const L = lenOf(a) || 5, h = hOf(a) || 0.12;
    let y = a.y ?? 0.15, times = adOccurrences(a, dur, L);
    if (a.whole) { out[a.id] = { times, y }; busy.push([0, dur, y - h / 2, y + h / 2]); continue; }
    const clash = (t, yy) => busy.filter(b => t < b[1] - 0.05 && t + L > b[0] + 0.05 && yy - h / 2 < b[3] && yy + h / 2 > b[2]);
    const hit = times.length ? clash(times[0], y) : [];
    if (hit.length) {
      const t2 = Math.max(...hit.map(b => b[1])) + 0.3;
      if (t2 + L <= dur + 0.05 && !clash(t2, y).length) { const d = t2 - times[0]; times = times.map(t => t + d).filter(t => t < dur - 0.05); }
      else {
        const cand = [...new Set([...hit.map(b => Math.min(0.95 - h / 2, Math.max(b[3] + h / 2 + 0.01, 0.05 + h / 2))),
          ...hit.map(b => Math.max(0.05 + h / 2, Math.min(b[2] - h / 2 - 0.01, 0.95 - h / 2)))])].sort((p, q) => Math.abs(p - y) - Math.abs(q - y));
        const ok = cand.find(yy => !clash(times[0], yy).length); if (ok != null) y = ok;
      }
    }
    times.forEach(t => busy.push([t, t + L, y - h / 2, y + h / 2]));
    out[a.id] = { times, y };
  }
  return out;
}
function adLen(a, media, dur) {
  if (a.whole) return dur;
  const d = +a.duration || 0;
  if (media && !media.img && media.el.duration) return d > 0 ? Math.min(d, media.el.duration) : media.el.duration;
  return d > 0 ? d : 5;
}
function adAlpha(a, rel, dur, media, times) {
  const len = adLen(a, media, dur);
  const occ = times || (a.whole ? [0] : adOccurrences(a, dur, len));
  for (const t of occ) {
    if (rel >= t && rel < t + len) {
      const lt = rel - t, fi = a.static ? 0 : (+a.fade_in || 0), fo = a.static ? 0 : (+a.fade_out || 0);
      let al = 1;
      if (fi > 0 && lt < fi) al = lt / fi;
      if (fo > 0 && len - lt < fo) al = Math.min(al, (len - lt) / fo);
      return { al: al * (a.opacity ?? 1), lt };
    }
  }
  return null;
}
function keyCanvas(src, w, h, key) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0, c.width, c.height);
  if (key && key.enabled) {
    try {
      const d = g.getImageData(0, 0, c.width, c.height);
      applyKey(d.data, key);
      g.putImageData(d, 0, 0);
    } catch (e) { /* tainted */ }
  }
  return c;
}
function applyKey(px, key) {
  const hx = (key.color || '#00FF00').replace('#', '');
  const kr = parseInt(hx.slice(0, 2), 16), kg = parseInt(hx.slice(2, 4), 16), kb = parseInt(hx.slice(4, 6), 16);
  const sim = Math.max(0.01, +key.similarity || 0.3), bl = +key.blend || 0;
  const greenish = kg >= kb && kg > kr, blueish = kb > kg && kb > kr;
  for (let i = 0; i < px.length; i += 4) {
    const dr = px[i] - kr, dg = px[i + 1] - kg, db = px[i + 2] - kb;
    const diff = Math.sqrt((dr * dr + dg * dg + db * db) / 195075);
    let a = bl > 0 ? clamp((diff - sim) / bl, 0, 1) : (diff > sim ? 1 : 0);
    px[i + 3] = px[i + 3] * a;
    if (key.despill && a > 0) {
      if (greenish) px[i + 1] = Math.min(px[i + 1], Math.max(px[i], px[i + 2]));
      else if (blueish) px[i + 2] = Math.min(px[i + 2], Math.max(px[i], px[i + 1]));
    }
  }
}
function drawAdOn(g, a, media, W, H, al) {
  const el = media.el;
  const nw = media.img ? el.naturalWidth : el.videoWidth, nh = media.img ? el.naturalHeight : el.videoHeight;
  if (!nw || !nh) return null;
  const w = (a.scale || 0.4) * W, h = w * nh / nw;
  const x = (a.x ?? 0.5) * W - w / 2, y = (a.y ?? 0.15) * H - h / 2;
  let src = el;
  if (a.key?.enabled) {
    const ck = JSON.stringify(a.key) + w;
    if (media.img) {
      if (media.cacheKey !== ck) { media.cache = keyCanvas(el, w, h, a.key); media.cacheKey = ck; }
      src = media.cache;
    } else {
      // keying a video frame is CPU work: reuse the result for ~80 ms instead of every animation frame
      const now = performance.now();
      if (!media.cache || now - (media.keyAt || 0) > 80 || media.cacheKey !== ck) { media.cache = keyCanvas(el, Math.min(w, 360), Math.min(w, 360) * h / w, a.key); media.keyAt = now; media.cacheKey = ck; }
      src = media.cache;
    }
  }
  g.save(); g.globalAlpha = clamp(al, 0, 1); g.drawImage(src, x, y, w, h); g.restore();
  return { x, y, w, h };
}
function drawAds(g, W, H, rel, dur) {
  const list = S.ads.filter(a => a.enabled !== false && a.mode !== 'insert' && E.adMedia[a.id]);
  const plan = planAds(list, dur, a => adLen(a, E.adMedia[a.id], dur), a => adHeight(a, E.adMedia[a.id], W, H));
  for (const a of list) {
    const media = E.adMedia[a.id], p = plan[a.id];
    const r = adAlpha(a, rel, dur, media, p.times);
    if (r) drawAdOn(g, p.y !== (a.y ?? 0.15) ? { ...a, y: p.y } : a, media, W, H, r.al);
  }
}

/* ------------------------------------------------------------------ download page */
function pageDownload(m) {
  const d = S.settings.download;
  m.innerHTML = `<div class="page"><div class="ph"><div><h1>Загрузка</h1><p>VOD и клипы по ссылке — многопоточно, с чатом для поиска хайлайтов</p></div></div>
    <div class="dl"><div class="card"><div class="plats">
      <span class="plat"><i style="background:#9146FF">T</i>Twitch</span><span class="plat"><i style="background:#FF0033">▶</i>YouTube</span>
      <span class="plat"><i style="background:#53FC18;color:#000">K</i>Kick</span><span class="plat"><i style="background:#3a3f4b">+</i>и ещё 1000+ сайтов</span></div>
      <textarea class="inp mono" id="urls" rows="8" placeholder="https://www.twitch.tv/videos/123456789&#10;https://youtu.be/...&#10;Каждая ссылка с новой строки"></textarea>
      <div class="row" style="margin-top:12px"><span class="hint" id="ucount">0 ссылок</span><div style="flex:1"></div>
      <button class="btn pri" id="dlgo">${ic('download', 16)}Скачать</button></div></div>
    <div class="card"><h3>${ic('settings', 16)}Параметры</h3><div class="desc">Применяются к этой загрузке</div><div class="stack">
      <div class="field"><label>Качество</label><select class="inp" id="dq">${[['best', 'Максимальное'], ['1080', '1080p'], ['720', '720p'], ['480', '480p']].map(q => `<option value="${q[0]}" ${d.quality == q[0] ? 'selected' : ''}>${q[1]}</option>`).join('')}</select></div>
      <div class="field"><label>Что скачать</label><div class="seg wrap" id="drange">${[['all', 'Весь стрим'], ['start', 'Начало'], ['end', 'Конец'], ['custom', 'Свой отрезок']].map(r =>
        `<button data-r="${r[0]}" class="${(d.range || 'all') === r[0] ? 'on' : ''}">${r[1]}</button>`).join('')}</div></div>
      <div id="drbox"></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="dchat" ${d.chat ? 'checked' : ''}><i></i></span>Скачать чат <span class="sub">точнее хайлайты</span></label>
      <label class="tg"><span class="sw"><input type="checkbox" id="dproj" checked><i></i></span>Создать проект</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="dan"><i></i></span>Сразу найти моменты</label>
      <p class="hint">Потоков: ${d.threads} · фрагментов: ${d.fragments}${d.proxy ? ' · прокси' : ''} — меняется в Настройках</p></div></div></div>
    <div id="dlinfo"></div>
    <div class="sec-t" style="margin-top:26px">Загрузки</div><div id="dljobs"></div></div>`;
  // range: whole VOD / first N hours / last N hours / custom from–to (H:M:S). Long VODs (marathons of 10–20 h)
  // are 40–80 GB, so the piece is picked before downloading; the info card shows the piece on the VOD and its size.
  const R = { mode: d.range || 'all', hours: d.hours || 5, a: 0, b: 5 * 3600, info: null, url: '' };
  const span = () => {
    const dur = R.info?.duration || 0, h = R.hours * 3600;
    if (R.mode === 'start') return [0, dur ? Math.min(h, dur) : h];
    if (R.mode === 'end') return dur ? [Math.max(0, dur - h), dur] : [null, null];
    if (R.mode === 'custom') return [R.a, dur ? Math.min(R.b, dur) : R.b];
    return [0, dur];
  };
  const drawRange = () => {
    const box = $('#drbox');
    box.innerHTML = R.mode === 'start' || R.mode === 'end'
      ? `<div class="row" style="gap:8px;flex-wrap:wrap"><span class="hint">${R.mode === 'start' ? 'Первые' : 'Последние'}</span>
         <input class="inp" id="dhours" type="number" min="0.5" max="48" step="0.5" value="${R.hours}" style="width:74px"><span class="hint">ч</span>
         ${[1, 3, 5, 8].map(h => `<button class="btn sm ${R.hours == h ? 'pri' : ''}" data-h="${h}">${h} ч</button>`).join('')}</div>`
      : R.mode === 'custom'
        ? `<div class="grid2"><div class="field"><label>С</label>${hmsField(R.a, 'a')}</div><div class="field"><label>До</label>${hmsField(R.b, 'b')}</div></div>`
        : '';
    const hi = $('#dhours');
    if (hi) hi.oninput = () => { R.hours = Math.max(0.5, +hi.value || 5); $$('[data-h]', box).forEach(b => b.classList.toggle('pri', b.dataset.h == R.hours)); drawInfo(); };
    $$('[data-h]', box).forEach(b => b.onclick = () => { R.hours = +b.dataset.h; drawRange(); });
    $$('.hms', box).forEach(el => el.addEventListener('input', () => { R[el.dataset.f] = hmsValue(el); drawInfo(); }));
    drawInfo();
  };
  const drawInfo = () => {
    const el = $('#dlinfo'), I = R.info;
    if (!I) {
      el.innerHTML = R.loading ? `<div class="card dlinfo"><span class="hint">Получаю данные о видео…</span></div>`
        : R.err ? `<div class="card dlinfo"><span class="hint" style="color:#ff7a7a">${esc(R.err)}</span></div>` : '';
      return;
    }
    const dur = I.duration || 0, [a, b] = span(), q = $('#dq').value;
    const hs = Object.keys(I.rates || {}).map(Number).sort((x, y) => y - x);
    const h = q === 'best' ? hs[0] : hs.find(x => x <= +q) || hs[hs.length - 1];
    const len = a == null ? 0 : (b || dur) - a, mb = h ? I.rates[h] * len / 8 / 1024 : 0;
    const pct = v => dur ? (100 * v / dur).toFixed(3) : 0;
    el.innerHTML = `<div class="card dlinfo">${I.thumbnail ? `<img src="${esc(I.thumbnail)}" alt="">` : ''}<div class="grow">
      <b>${esc(I.title || 'Видео')}</b><div class="hint">${esc(I.uploader || '')} · ${dur ? fmtDur(dur) : 'длина неизвестна'}${I.is_live ? ' · идёт эфир' : ''}</div>
      ${dur ? `<div class="dlbar ${R.mode === 'custom' ? 'drag' : ''}" id="dlbar" title="${R.mode === 'custom' ? 'Протяните мышью, чтобы выбрать отрезок' : ''}"><i style="left:${pct(a || 0)}%;width:${pct(len)}%"></i></div>
        <div class="row hint" style="justify-content:space-between"><span>0:00</span><span>${fmtT(dur)}</span></div>` : ''}
      <div class="hint">Будет скачано: <b>${a == null ? '—' : fmtT(a) + ' – ' + fmtT(b || dur)}</b> (${fmtDur(len)})${mb ? ` · ≈ ${mb > 1024 ? (mb / 1024).toFixed(1) + ' ГБ' : Math.round(mb) + ' МБ'} в ${h}p` : ''}</div>
      ${R.mode === 'all' && dur > 6 * 3600 ? `<div class="hint" style="color:#FFCB7A">Стрим длинный — лучше выбрать «Начало», «Конец» или «Свой отрезок».</div>` : ''}</div></div>`;
    const bar = $('#dlbar');
    if (bar && R.mode === 'custom') {
      const at = e => { const r = bar.getBoundingClientRect(); return Math.round(clamp((e.clientX - r.left) / r.width, 0, 1) * dur / 60) * 60; };
      bar.onpointerdown = e => {
        const t0 = at(e); R.a = t0; R.b = Math.min(dur, t0 + 60); bar.setPointerCapture(e.pointerId);
        const move = ev => {
          const t = at(ev); R.a = Math.min(t0, t); R.b = Math.max(t0, t, R.a + 60);
          const i = $('i', bar); i.style.left = pct(R.a) + '%'; i.style.width = pct(R.b - R.a) + '%';
        };
        bar.onpointermove = move;
        bar.onpointerup = () => { bar.onpointermove = null; drawRange(); };
        move(e);
      };
    }
  };
  let infoT;
  const cnt = () => {
    const list = $('#urls').value.split('\n').map(x => x.trim()).filter(Boolean), n = list.length;
    $('#ucount').textContent = `${n} ${n === 1 ? 'ссылка' : 'ссылок'}`;
    const u = n === 1 && /^https?:\/\//.test(list[0]) ? list[0] : '';
    if (u === R.url) return;
    R.url = u; R.info = null; R.err = ''; R.loading = !!u; drawInfo(); clearTimeout(infoT);
    if (u) infoT = setTimeout(async () => {
      const r = await api.url_info(u); if (R.url !== u) return;
      R.loading = false;
      if (r.ok) R.info = r; else R.err = 'Не удалось открыть ссылку: ' + r.error;
      if (r.ok && R.mode === 'custom' && r.duration && R.b > r.duration) R.b = r.duration;
      drawRange();
    }, 500);
  };
  $('#urls').oninput = cnt;
  $$('#drange button').forEach(b => b.onclick = () => { R.mode = b.dataset.r; $$('#drange button').forEach(x => x.classList.toggle('on', x === b)); drawRange(); });
  $('#dq').onchange = drawInfo;
  drawRange();
  $('#dlgo').onclick = async () => {
    const urls = $('#urls').value.split('\n').map(x => x.trim()).filter(Boolean);
    if (!urls.length) return toast('err', 'Вставьте хотя бы одну ссылку');
    if (R.mode === 'custom' && R.b <= R.a) return toast('err', 'Конец отрезка должен быть позже начала');
    Object.assign(S.settings.download, { range: R.mode, hours: R.hours });
    API.save_settings(S.settings).catch(() => { });
    await api.download(urls, {
      quality: $('#dq').value, range: R.mode, hours: R.hours, from: R.mode === 'custom' ? R.a : null, to: R.mode === 'custom' ? R.b : null, chat: $('#dchat').checked,
      create_project: $('#dproj').checked, auto_analyze: $('#dan').checked,
    });
    $('#urls').value = ''; cnt();
    toast('ok', `Загрузка началась: **${urls.length}**`);
    pollJobs();
  };
  drawJobList($('#dljobs'), j => j.kind === 'download');
}

/* ------------------------------------------------------------------ «Автоклипы» */
// channel link → AI picks the best clips of a period (no repeats) → download, cut, title, subtitles, banners, render
function pageAuto(m) {
  const A = S.auto || (S.auto = { url: '', period: 'month', count: 5, max: 60, subs: true, title: true, ads: true, layout: S.settings.layout?.mode || 'blur',
    accounts: new Set(), scan: null, sel: new Set(), cam_top: false, sub_place: 'auto', cover: false, cover_at: 'bottom', review: true, face: null });
  const accs = (S.accounts || []).filter(a => a.enabled !== false);
  const adsOn = (S.ads || []).filter(a => a.enabled !== false).length;
  const PER = [['day', 'День'], ['week', 'Неделя'], ['month', 'Месяц'], ['6m', '6 месяцев'], ['year', 'Год'], ['all', 'Всё время']];
  m.innerHTML = `<div class="page"><div class="ph"><div><h1>Автоклипы</h1><p>Вставьте ссылку на канал — ИИ выберет самые интересные и смешные клипы и сделает готовые вертикальные ролики</p></div></div>
    <div class="dl"><div class="card"><div class="plats">
      <span class="plat"><i style="background:#9146FF">T</i>Twitch — клипы канала</span><span class="plat"><i style="background:#53FC18;color:#000">K</i>Kick — клипы канала</span>
      <span class="plat"><i style="background:#FF0033">▶</i>YouTube — видео канала или одно видео</span></div>
      <input class="inp" id="aurl" placeholder="https://www.twitch.tv/канал  ·  https://kick.com/канал  ·  https://www.youtube.com/@канал" value="${esc(A.url)}">
      <p class="hint" id="akind" style="margin-top:8px"></p>
      <div class="field" id="aperw" style="margin-top:10px"><label>За какой период</label><div class="seg wrap" id="aper">${PER.map(x => `<button data-v="${x[0]}" class="${A.period === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div>
      <div class="grid2" style="margin-top:12px">
        <div class="field"><label>Сколько роликов сделать</label><div class="row" style="gap:6px;flex-wrap:wrap"><input class="inp" id="acnt" type="number" min="1" max="50" value="${A.count}" style="width:74px">
          ${[3, 5, 10, 20].map(n => `<button class="btn sm ${A.count == n ? 'pri' : ''}" data-n="${n}">${n}</button>`).join('')}</div></div>
        <div class="field"><label>Макс. длина ролика</label><div class="seg" id="amax">${[30, 45, 60, 90].map(n => `<button data-v="${n}" class="${A.max == n ? 'on' : ''}">${n} с</button>`).join('')}</div></div></div>
      <div class="row" style="margin-top:14px;gap:10px"><button class="btn pri" id="ascan">${ic('spark', 16)}Найти лучшие</button>
        <span class="hint" id="ast"></span><div style="flex:1"></div>
        <button class="btn sm ghost" id="ahist" title="Программа помнит, какие клипы уже сделаны, и не берёт их снова">${ic('refresh', 13)}Забыть сделанные</button></div></div>
    <div class="card"><h3>${ic('wand', 16)}Оформление</h3><div class="desc">Как будут выглядеть ролики</div><div class="stack">
      <div class="field"><label>Кадр 9:16</label><select class="inp" id="alay">${[['blur', 'Размытый фон'], ['crop', 'Кроп по центру'], ['split', 'Игра + вебка'], ['original', 'Оригинал']].map(x => `<option value="${x[0]}" ${A.layout === x[0] ? 'selected' : ''}>${x[1]}</option>`).join('')}</select></div>
      <div id="asplit" class="stack ${A.layout === 'split' ? '' : 'hidden'}">
        <div class="field"><label>Вебка в ролике</label><div class="seg" id="acamtop"><button data-v="0" class="${!A.cam_top ? 'on' : ''}">Снизу</button><button data-v="1" class="${A.cam_top ? 'on' : ''}">Сверху</button></div></div>
        <div class="field"><label>Лицо стримера <span class="muted">— чтобы точно найти его вебку</span></label>
          <div class="facez ${A.face ? 'has' : ''}" id="aface" tabindex="0" title="Кликните и нажмите Ctrl+V, перетащите картинку или нажмите +">
            ${A.face ? `<img src="${esc(A.face.url)}" alt=""><button class="btn sm icon" id="afacex" title="Убрать">${ic('x', 13)}</button>` : `<button class="btn sm icon" id="afaceadd" title="Выбрать файл">${ic('plus', 15)}</button><span>Скриншот с лицом: кликните сюда и нажмите <b>Ctrl+V</b>, перетащите картинку или нажмите <b>+</b></span>`}</div></div>
      </div>
      <label class="tg"><span class="sw"><input type="checkbox" id="asubs" ${A.subs ? 'checked' : ''}><i></i></span>Субтитры <span class="sub">распознает речь</span></label>
      <div class="field ${A.subs ? '' : 'hidden'}" id="asubpw"><label>Где субтитры</label><div class="seg wrap" id="asubp">${[['auto', 'Авто'], ['top', 'Сверху'], ['middle', 'По центру'], ['bottom', 'Снизу']].map(x =>
        `<button data-v="${x[0]}" class="${A.sub_place === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
        <span class="hint">«Авто» в «Игра + вебка» — на стыке игры и вебки, не на лице.</span></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="acov" ${A.cover ? 'checked' : ''}><i></i></span>Скрыть субтитры с видео <span class="sub">размыть надписи стримера</span></label>
      <div class="seg ${A.cover ? '' : 'hidden'}" id="acovat"><button data-v="bottom" class="${A.cover_at === 'bottom' ? 'on' : ''}">Внизу кадра</button><button data-v="top" class="${A.cover_at === 'top' ? 'on' : ''}">Вверху кадра</button></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="attl" ${A.title ? 'checked' : ''}><i></i></span>Заголовок от ИИ <span class="sub">о чём клип</span></label>
      <label class="tg"><span class="sw"><input type="checkbox" id="aads" ${A.ads ? 'checked' : ''}><i></i></span>Баннеры <span class="sub">${adsOn ? `включено: ${adsOn}` : 'нет включённых'}</span></label>
      ${adsOn ? '' : `<p class="hint" style="color:#FFCB7A">${ic('alert', 12)} Все баннеры выключены — включите нужные в разделе «Баннеры».</p>`}
      ${accs.length ? `<div class="field"><label>Раскидать по аккаунтам</label><div class="row wrap" style="gap:5px" id="aacc">
        ${accs.map(a => `<button class="btn sm ${A.accounts.has(a.id) ? 'pri' : ''}" data-a="${a.id}">${esc(a.name)}</button>`).join('')}</div></div>` : ''}
      <label class="tg"><span class="sw"><input type="checkbox" id="arev" ${A.review ? 'checked' : ''}><i></i></span>Проверить перед рендером <span class="sub">поправить заголовки и субтитры</span></label>
    </div></div></div>
    <div id="apend"></div>
    <div id="ares"></div>
    <div class="sec-t" style="margin-top:26px">Задачи</div><div id="ajobs"></div></div>`;

  const kindOf = u => {
    u = u.trim().toLowerCase();
    if (!u) return ['', 'none'];
    if (/twitch\.tv\/[^/]+\/clip\/|clips\.twitch\.tv|twitch\.tv\/videos\/|kick\.com\/[^/]+\/(clips|videos)\/|youtube\.com\/(watch|shorts|live)|youtu\.be\//.test(u))
      return ['Одно видео — программа найдёт в нём лучшие моменты (у популярных YouTube-видео — по графику «часто пересматривают»).', 'video'];
    if (/twitch\.tv\//.test(u)) return ['Twitch-канал — возьмём клипы, которые сделали зрители, отсортированные по просмотрам.', 'clips'];
    if (/kick\.com\//.test(u)) return ['Kick-канал — возьмём клипы канала по просмотрам.', 'clips'];
    if (/youtube\.com\/(@|channel\/|c\/|user\/)/.test(u)) return ['YouTube-канал — в каждом видео ИИ найдёт самый интересный момент.', 'channel'];
    return ['Ссылка на видео — найдём лучшие моменты.', 'video'];
  };
  const upd = () => {
    const [txt, kind] = kindOf($('#aurl').value);
    $('#akind').textContent = txt;
    $('#aperw').style.display = kind === 'video' ? 'none' : '';
    $('#ascan').innerHTML = kind === 'video' ? `${ic('wand', 16)}Сделать ${A.count} ${plural(A.count)}` : `${ic('spark', 16)}Найти лучшие`;
    return kind;
  };
  const plural = n => n % 10 === 1 && n % 100 !== 11 ? 'ролик' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'ролика' : 'роликов';
  const opts = () => ({ count: A.count, max_len: A.max, min_len: 8, subs: A.subs, title: A.title, ads: A.ads, accounts: [...A.accounts],
    sub_place: A.sub_place, review: A.review,
    layout: { ...(S.settings.layout || {}), mode: A.layout, cam_auto: A.layout === 'split', cam_top: A.cam_top, cam_ref: A.face?.path || null,
      cover: A.cover ? { ...COVER_PRESETS[A.cover_at], enabled: true } : { enabled: false } },
    quality: S.settings.download?.quality || '1080' });

  // ---- face screenshot: Ctrl+V, drag & drop or «+»
  const setFace = async file => {
    if (!file || !/^image\//.test(file.type)) return toast('err', 'Нужна картинка (скриншот с лицом стримера)');
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const r = await api.face_ref_save(b64, file.name || 'face.png');
    if (!r.ok) return toast('err', r.error || 'Не получилось');
    A.face = r; drawFace(); toast('ok', 'Лицо добавлено — вебку будем искать по нему');
  };
  const drawFace = () => {
    const z = $('#aface'); if (!z) return;
    z.classList.toggle('has', !!A.face);
    z.innerHTML = A.face ? `<img src="${esc(A.face.url)}" alt=""><button class="btn sm icon" id="afacex" title="Убрать">${ic('x', 13)}</button>`
      : `<button class="btn sm icon" id="afaceadd" title="Выбрать файл">${ic('plus', 15)}</button><span>Скриншот с лицом: кликните сюда и нажмите <b>Ctrl+V</b>, перетащите картинку или нажмите <b>+</b></span>`;
    const add = $('#afaceadd'); if (add) add.onclick = e => { e.stopPropagation(); const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.onchange = () => setFace(i.files[0]); i.click(); };
    const x = $('#afacex'); if (x) x.onclick = e => { e.stopPropagation(); A.face = null; drawFace(); };
  };
  const fz = $('#aface');
  fz.addEventListener('paste', e => { const it = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/')); if (it) { e.preventDefault(); setFace(it.getAsFile()); } });
  ['dragenter', 'dragover'].forEach(ev => fz.addEventListener(ev, e => { e.preventDefault(); fz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => fz.addEventListener(ev, e => { e.preventDefault(); fz.classList.remove('over'); }));
  fz.addEventListener('drop', e => setFace(e.dataTransfer?.files?.[0]));
  fz.onclick = () => fz.focus();
  drawFace();
  // Ctrl+V anywhere on the page while «Игра + вебка» is chosen also works (focus does not have to be in the box)
  if (pageAuto._paste) document.removeEventListener('paste', pageAuto._paste);
  pageAuto._paste = e => {
    if (!$('#aface') || A.layout !== 'split' || e.target.closest?.('input,textarea,#aface')) return;
    const it = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/')); if (it) { e.preventDefault(); setFace(it.getAsFile()); }
  };
  document.addEventListener('paste', pageAuto._paste);

  // ---- prepared clips waiting for a check: own title, subtitle text, open in the editor, render
  const drawPend = async () => {
    const el = $('#apend'); if (!el) return;
    const list = await api.autoclip_pending();
    A.pend = list;
    if (!list.length) { el.innerHTML = ''; return; }
    el.innerHTML = `<div class="row" style="margin:22px 0 10px;gap:10px"><div class="sec-t" style="margin:0">${ic('edit', 13)} Проверьте перед рендером · ${list.length}</div>
      <span class="hint">Поправьте заголовок и текст субтитров. Вебку и остальное — кнопкой «В редактор».</span><div style="flex:1"></div>
      <button class="btn pri" id="arendall">${ic('film', 16)}Отрендерить ${list.length} ${plural(list.length)}</button></div>
      <div class="pendl">${list.map((c, i) => `<div class="pend card" data-i="${i}">
        <div class="pth">${c.thumb_url ? `<img src="${esc(c.thumb_url)}" alt="">` : ''}<span class="dur">${fmtT(c.end - c.start)}</span></div>
        <div class="pbd"><div class="field"><label>Заголовок на видео</label><input class="inp" data-f="title" value="${esc(c.title_text || c.title || '')}" placeholder="${esc(c.title || '')}"></div>
          ${c.subs.length ? `<div class="field"><label>Субтитры <span class="muted">— только текст, время остаётся</span></label><div class="psubs">${c.subs.map((s, j) =>
            `<div class="psub"><span class="kbd">${fmtT(s.s - c.start)}</span><input class="inp" data-s="${j}" value="${esc(s.text)}"></div>`).join('')}</div></div>` : '<span class="hint">Субтитров нет: речь не найдена или субтитры выключены</span>'}
          <div class="row" style="gap:6px;margin-top:8px"><button class="btn sm" data-ed="${i}">${ic('edit', 13)}В редактор</button>
            <button class="btn sm" data-r1="${i}">${ic('film', 13)}Отрендерить этот</button><div style="flex:1"></div>
            <button class="btn sm danger" data-rm="${i}">${ic('trash', 13)}Убрать</button></div></div></div>`).join('')}</div>`;
    $$('.pend', el).forEach(card => {
      const c = list[+card.dataset.i];
      const save = debounce(() => api.autoclip_update(c.pid, c.mid, { title_text: c.title_text || '', subs: c.subs }), 450); // one per clip
      $('[data-f="title"]', card).oninput = e => { c.title_text = e.target.value; save(); };
      $$('[data-s]', card).forEach(inp => inp.oninput = () => { c.subs[+inp.dataset.s].text = inp.value; save(); });
    });
    $$('[data-ed]', el).forEach(b => b.onclick = () => go('editor', list[+b.dataset.ed].pid));
    $$('[data-rm]', el).forEach(b => b.onclick = async () => { const c = list[+b.dataset.rm]; await api.autoclip_discard(c.pid, c.mid, true); drawPend(); });
    $$('[data-r1]', el).forEach(b => b.onclick = async () => { const c = list[+b.dataset.r1]; await api.autoclip_render([[c.pid, c.mid]]); toast('ok', 'Клип отправлен в рендер'); drawPend(); pollJobs(); });
    $('#arendall').onclick = async () => { const n = await api.autoclip_render(null); toast('ok', `В рендер: **${n}** — готовые ролики появятся в **Видео\\fClipo\\Автоклипы**`); drawPend(); pollJobs(); };
  };
  // refresh the list when an autoclip job finishes (and only while this page is open)
  clearInterval(pageAuto._timer);
  let lastDone = S.jobs.filter(j => j.title.startsWith('Автоклипы') && j.status === 'done').length;
  pageAuto._timer = setInterval(() => {
    if (!$('#apend')) return clearInterval(pageAuto._timer);
    const n = S.jobs.filter(j => j.title.startsWith('Автоклипы') && j.status === 'done').length;
    if (n !== lastDone) { lastDone = n; drawPend(); }
  }, 1500);
  drawPend();
  const fmtV = v => v >= 1e6 ? (v / 1e6).toFixed(1) + ' млн' : v >= 1e3 ? Math.round(v / 1e3) + ' тыс' : String(v || 0);
  const ago = ts => { if (!ts) return ''; const d = Math.floor((Date.now() / 1000 - ts) / 86400); return d < 1 ? 'сегодня' : d < 31 ? d + ' дн. назад' : d < 365 ? Math.round(d / 30) + ' мес. назад' : Math.round(d / 365) + ' г. назад'; };

  const drawRes = () => {
    const el = $('#ares'), R = A.scan;
    if (!R) { el.innerHTML = ''; return; }
    if (!R.candidates.length) { el.innerHTML = `<div class="card" style="margin-top:16px"><span class="hint">${esc(R.note || 'Ничего не нашлось')}. Попробуйте период побольше.</span></div>`; return; }
    const eng = { ai: 'выбрал ИИ', views: 'по просмотрам (ИИ не настроен)', all: 'все подходящие' }[R.engine] || '';
    el.innerHTML = `<div class="row" style="margin:22px 0 10px;gap:10px"><div class="sec-t" style="margin:0">Выбрано ${A.sel.size} из ${R.candidates.length}</div>
      <span class="hint">${esc(R.note)} · ${eng}. Нажмите на клип, чтобы добавить или убрать.</span><div style="flex:1"></div>
      <button class="btn pri" id="arun" ${A.sel.size ? '' : 'disabled'}>${ic('wand', 16)}Сделать ${A.sel.size} ${plural(A.sel.size)}</button></div>
      <div class="acgrid">${R.candidates.map((c, i) => `<div class="acard ${A.sel.has(c.id) ? 'on' : ''} ${c.done ? 'done' : ''}" data-id="${esc(c.id)}" style="--i:${Math.min(i, 20)}">
        <div class="th">${c.thumbnail ? `<img loading="lazy" src="${esc(c.thumbnail)}" alt="">` : ''}<span class="dur">${c.duration ? fmtT(c.duration) : ''}</span>
          ${R.picked.includes(c.id) ? `<span class="aip">${ic('spark', 11)}ИИ</span>` : ''}${c.done ? '<span class="aip done">уже сделан</span>' : ''}<i class="ck">${ic('check', 14)}</i></div>
        <b title="${esc(c.title)}">${esc(c.title || 'Без названия')}</b><span class="hint">${fmtV(c.views)} просм.${c.timestamp ? ' · ' + ago(c.timestamp) : ''}${c.dups ? ` · повторов убрано: ${c.dups}` : ''}</span></div>`).join('')}</div>`;
    $$('.acard', el).forEach(c => c.onclick = () => { const id = c.dataset.id; A.sel.has(id) ? A.sel.delete(id) : A.sel.add(id); drawRes(); });
    $('#arun').onclick = run;
  };
  const run = async () => {
    const url = $('#aurl').value.trim(); if (!url) return toast('err', 'Вставьте ссылку');
    const items = A.scan ? A.scan.candidates.filter(c => A.sel.has(c.id)) : [];
    const o = opts(); if (items.length) o.count = items.length;
    await api.autoclip_run(url, items, o);
    toast('ok', A.review ? 'Готовлю клипы — когда закончу, здесь появятся заголовки и субтитры для проверки' : 'Автоклипы запущены — ролики появятся в папке **Видео\\fClipo\\Автоклипы**');
    A.scan = null; A.sel = new Set(); drawRes(); pollJobs();
  };
  $('#aurl').oninput = () => { A.url = $('#aurl').value; A.scan = null; drawRes(); upd(); };
  $$('#aper button').forEach(b => b.onclick = () => { A.period = b.dataset.v; $$('#aper button').forEach(x => x.classList.toggle('on', x === b)); });
  $$('#amax button').forEach(b => b.onclick = () => { A.max = +b.dataset.v; $$('#amax button').forEach(x => x.classList.toggle('on', x === b)); });
  const setCnt = n => { A.count = clamp(Math.round(+n || 5), 1, 50); $('#acnt').value = A.count; $$('[data-n]', m).forEach(b => b.classList.toggle('pri', b.dataset.n == A.count)); upd(); };
  $('#acnt').onchange = e => setCnt(e.target.value);
  $$('[data-n]', m).forEach(b => b.onclick = () => setCnt(b.dataset.n));
  $('#alay').onchange = e => { A.layout = e.target.value; $('#asplit').classList.toggle('hidden', A.layout !== 'split'); };
  $$('#acamtop button').forEach(b => b.onclick = () => { A.cam_top = b.dataset.v === '1'; $$('#acamtop button').forEach(q => q.classList.toggle('on', q === b)); });
  $$('#asubp button').forEach(b => b.onclick = () => { A.sub_place = b.dataset.v; $$('#asubp button').forEach(q => q.classList.toggle('on', q === b)); });
  $('#acov').onchange = e => { A.cover = e.target.checked; $('#acovat').classList.toggle('hidden', !A.cover); };
  $$('#acovat button').forEach(b => b.onclick = () => { A.cover_at = b.dataset.v; $$('#acovat button').forEach(q => q.classList.toggle('on', q === b)); });
  $('#arev').onchange = e => A.review = e.target.checked;
  $('#asubs').onchange = e => { A.subs = e.target.checked; $('#asubpw').classList.toggle('hidden', !A.subs); };
  $('#attl').onchange = e => A.title = e.target.checked;
  $('#aads').onchange = e => A.ads = e.target.checked;
  $$('#aacc [data-a]').forEach(b => b.onclick = () => { const id = b.dataset.a; A.accounts.has(id) ? A.accounts.delete(id) : A.accounts.add(id); b.classList.toggle('pri', A.accounts.has(id)); });
  $('#ahist').onclick = async () => { await api.autoclip_history_clear(); toast('ok', 'История очищена — уже сделанные клипы снова можно выбрать'); if (A.scan) A.scan.candidates.forEach(c => c.done = false), drawRes(); };
  $('#ascan').onclick = async () => {
    const url = $('#aurl').value.trim(); if (!url) return toast('err', 'Вставьте ссылку на канал или видео');
    if (upd() === 'video') return run();
    const b = $('#ascan'); b.disabled = true; $('#ast').textContent = 'Смотрю клипы канала, ИИ выбирает лучшие…';
    try {
      const r = await api.autoclip_scan(url, { period: A.period, count: A.count });
      if (!r.ok) { toast('err', r.error); $('#ast').textContent = ''; return; }
      A.scan = r; A.sel = new Set(r.picked); $('#ast').textContent = ''; drawRes();
    } finally { b.disabled = false; }
  };
  upd(); drawRes();
  drawJobList($('#ajobs'), j => j.title.startsWith('Автоклипы') || (j.kind === 'render' && j.status !== 'done'));
}

/* ------------------------------------------------------------------ jobs page */
function pageJobs(m) {
  m.innerHTML = `<div class="page"><div class="ph"><div><h1>Задачи</h1><p>Загрузки, анализ и рендер — всё в одном месте</p></div><div class="grow"></div>
    <button class="btn" id="clr">${ic('check', 16)}Очистить завершённые</button></div><div id="jl"></div></div>`;
  $('#clr').onclick = async () => { await api.clear_jobs(); pollJobs(); };
  drawJobList($('#jl'));
}
function drawJobList(el, filter = () => true) {
  if (!el) return;
  const js = S.jobs.filter(filter).slice().reverse();
  if (!js.length) { el._key = ''; el.innerHTML = `<div class="empty" style="padding:40px"><div class="art">${ic('tasks', 34)}</div><b>Задач нет</b>Здесь появятся загрузки, анализ и рендер</div>`; return; }
  const icn = { download: 'download', render: 'scissors', analyze: 'spark', proxy: 'film' };
  // same jobs in the same states → only patch progress in place (rebuilding the list under the cursor eats clicks)
  const key = js.map(j => j.id + j.status + (j.error ? 'e' : '') + (j.result ? 'r' : '')).join('|');
  if (el._key === key) {
    js.forEach(j => {
      const row = el.querySelector(`.job[data-id="${j.id}"]`); if (!row) return;
      const bar = row.querySelector('.bar i'); if (bar) bar.style.width = j.progress * 100 + '%';
      const m = row.querySelector('.m span'); if (m && m.textContent !== (j.message || '')) m.textContent = j.message || '';
      const ch = row.querySelector('.chip.ac'); if (ch) ch.textContent = Math.round(j.progress * 100) + '%';
    });
    return;
  }
  el._key = key;
  el.innerHTML = js.map(j => {
    const st = { queued: ['', 'В очереди'], running: ['ac', Math.round(j.progress * 100) + '%'], done: ['ok', 'Готово'], error: ['err', 'Ошибка'], cancelled: ['', 'Отменено'] }[j.status];
    return `<div class="job ${j.status}" data-id="${j.id}"><div class="ic ${j.kind}">${ic(icn[j.kind] || 'tasks', 18)}</div>
      <div style="min-width:0"><b>${esc(j.title)}</b><div class="m"><span>${esc(j.message || '')}</span>${j.eta ? `<span>≈ ${fmtDur(j.eta)}</span>` : ''}</div>
      ${j.status === 'running' || j.status === 'queued' ? `<div class="bar"><i style="width:${j.progress * 100}%"></i></div>` : ''}</div>
      <div class="row"><span class="chip ${st[0]}">${st[1]}</span>
      ${j.status === 'running' || j.status === 'queued' ? `<button class="btn sm icon ghost danger" data-cancel="${j.id}" title="Отменить">${ic('x', 15)}</button>` : ''}
      ${j.result?.file ? `<button class="btn sm" data-open="${esc(j.result.file)}">${ic('play', 13)}Открыть</button><button class="btn sm icon ghost" data-rev="${esc(j.result.file)}">${ic('folder', 15)}</button>` : ''}
      ${j.result?.project_id ? `<button class="btn sm" data-proj="${j.result.project_id}">${ic('scissors', 14)}В проект</button>` : ''}
      ${j.kind === 'analyze' && j.status === 'done' && j.project_id ? `<button class="btn sm" data-proj="${j.project_id}">Открыть</button>` : ''}</div>
      ${j.error ? `<div class="err">${esc(j.error)}</div>` : ''}</div>`;
  }).join('');
  el.onclick = e => {
    const c = e.target.closest('[data-cancel]'); if (c) api.cancel_job(c.dataset.cancel);
    const o = e.target.closest('[data-open]'); if (o) api.open_path(o.dataset.open);
    const r = e.target.closest('[data-rev]'); if (r) api.reveal(r.dataset.rev);
    const p = e.target.closest('[data-proj]'); if (p) openProject(p.dataset.proj);
  };
}
let pollT = 0;
async function pollJobs() {
  clearTimeout(pollT);
  try {
    const prev = new Map(S.jobs.map(j => [j.id, j.status]));
    S.jobs = await API.jobs_list();
    for (const j of S.jobs) {
      if (prev.get(j.id) && prev.get(j.id) !== j.status && !S.seenDone.has(j.id) && ['done', 'error'].includes(j.status)) {
        S.seenDone.add(j.id);
        onJobFinished(j);
      }
    }
    renderNav();
    if (S.page === 'jobs') drawJobList($('#jl'));
    if (S.page === 'download') drawJobList($('#dljobs'), j => j.kind === 'download');
    if (S.page === 'editor' && E) {
      S.jobs.filter(j => j.project_id === E.p.id && j.status === 'running').forEach(j => {
        if (j.kind === 'render') { const el = $(`.mom[data-id="${j.meta.clip_id}"] .prog i`); if (el) el.style.width = j.progress * 100 + '%'; else if (E.tab === 'moments') { const mm = E.p.moments.find(x => x.id === j.meta.clip_id); if (mm) refreshCard(mm); } }
        if (j.kind === 'proxy') { const pb = $('#proxybar'); if (pb) pb.style.width = j.progress * 100 + '%'; }
        if (j.kind === 'analyze' && E.tab === 'moments') { const b = $('#pbody .card .bar i'); if (b) b.style.width = j.progress * 100 + '%'; }
      });
    }
  } catch (e) { }
  const busy = S.jobs.some(j => j.status === 'running' || j.status === 'queued');
  pollT = setTimeout(pollJobs, busy ? 1000 : 3000);
}
async function onJobFinished(j) {
  if (j.status === 'error') { toast('err', `**${j.title}**: ${(j.error || '').slice(0, 220)}`, 7000); return; }
  if (j.meta?.proxy) {
    if (E && j.project_id === E.p.id && j.result?.preview && !E._proxyDone) {
      E._proxyDone = true;
      const t = E.v.currentTime, playing = !E.v.paused;
      E.v.src = j.result.preview; E.v.addEventListener('loadedmetadata', () => { E.v.currentTime = t; if (playing) E.v.play(); }, { once: true });
      $('#proxywarn')?.parentNode.removeChild($('#proxywarn'));
      toast('ok', 'Превью теперь играет плавно');
    }
    return;
  }
  if (j.meta?.retranscribe) {
    toast('ok', 'Речь в клипе распознана заново');
    if (E && j.project_id === E.p.id) { E.p.has_transcript = true; E.wordsFor = null; const mm = activeMoment(); if (mm) loadWords(mm); if (E.tab === 'subs') drawPanel(); }
    return;
  }
  if (j.kind === 'render') toast('ok', `Клип готов: **${j.title.replace('Рендер · ', '')}**`);
  if (j.kind === 'download') { toast('ok', 'Загрузка завершена'); if (S.page === 'projects') pageProjects($('#main')); }
  if (j.kind === 'analyze') {
    toast('ok', `Найдено моментов: **${j.result?.count ?? 0}** (${j.result?.engine === 'ai' ? 'нейросеть' : 'алгоритм'})`);
    if (j.result?.warning) toast('info', 'ИИ недоступен: ' + j.result.warning, 8000);
  }
  if (E && j.project_id === E.p.id && (j.kind === 'analyze' || j.kind === 'render')) {
    const p = await api.get_project(E.p.id);
    if (!E) return;
    const keepSel = j.kind === 'render';
    E.p = p;
    if (!keepSel) E.sel = new Set((p.moments || []).slice(0, 5).map(x => x.id));
    updEngChip(); drawPanel(); drawTimeline();
  }
}

/* ------------------------------------------------------------------ ads page */
function newAd(path, probe) {
  const vid = probe.info.kind === 'video';
  return {
    id: uid(), name: path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').replace(/_[0-9a-f]{6}$/, ''), file: path, enabled: true, mode: 'overlay', rotate: false, static: true,
    when: 'start', start: 0, duration: vid ? Math.round(probe.info.duration * 10) / 10 : 8, repeat: false, interval: 60, max_count: 0, whole: false,
    x: 0.5, y: 0.16, scale: 0.62, opacity: 1, fade_in: 0.3, fade_out: 0.3, anchor: 'time', fit: 'blur',
    key: { enabled: false, color: '#00FF00', similarity: 0.3, blend: 0.1, despill: true }, audio: true, volume: 1, duck: 0.35,
    file_url: probe.file_url,
  };
}
const saveAds = debounce(async () => {
  // keep object identity: editors hold references to items of S.ads
  const r = await API.ads_save(S.ads);
  (r || []).forEach(x => { const a = S.ads.find(y => y.id === x.id); if (a) { a.file_url = x.file_url; a.missing = x.missing; } });
}, 450);
let AD = { media: {}, t: 20, play: false, raf: 0, pick: false, previewLen: 180, bg: null };

/* own files: drag & drop / picker → asset library (PNG, JPG, WEBP, GIF, MP4) */
async function importFiles(files) {
  const out = [];
  for (const f of files) {
    if (f.size > 200 * 1024 * 1024) { toast('err', `${f.name}: файл больше 200 МБ — добавьте через кнопку «Выбрать файл»`); continue; }
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    out.push(await api.import_asset(f.name, b64));
  }
  return out;
}
function bindDrop(el, onFiles) {
  if (!el) return;
  ['dragenter', 'dragover'].forEach(ev => el.addEventListener(ev, e => { e.preventDefault(); el.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => el.addEventListener(ev, e => { e.preventDefault(); el.classList.remove('over'); }));
  el.addEventListener('drop', async e => {
    const files = [...(e.dataTransfer?.files || [])].filter(f => /^(image|video)\//.test(f.type) || /\.(png|jpe?g|webp|gif|mp4|mov|webm)$/i.test(f.name));
    if (!files.length) return toast('err', 'Перетащите картинку (PNG, JPG, WEBP, GIF) или видео');
    onFiles(await importFiles(files));
  });
}
function filePicker(accept, cb) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = accept; i.multiple = true;
  i.onchange = async () => cb(await importFiles([...i.files]));
  i.click();
}
async function addAdsFromAssets(list) {
  for (const it of list) {
    const pr = await api.ad_probe(it.path);
    const a = newAd(it.path, pr);
    S.ads.push(a); S.adSel = a.id;
  }
  if (list.length) { saveAds(); drawAdList(); drawAdEditor(); toast('ok', `Добавлено: **${list.length}**`); }
}
async function pageAds(m) {
  S.ads = await api.ads_list();
  if (!S.adSel || !S.ads.find(a => a.id === S.adSel)) S.adSel = S.ads[0]?.id || null;
  m.innerHTML = `<div class="page"><div class="pwrap"><div class="ph"><div><h1>Реклама</h1><p>Свои баннеры (PNG), логотипы и видео-вставки. Расписание, ротация и удаление фона пипеткой.</p></div><div class="grow"></div>
    <button class="btn" id="adpick">${ic('folder', 15)}Выбрать файл</button></div>
    <div class="ads"><div class="stack">
      <div class="dz" id="addz">${ic('upload', 22)}<b>Перетащите сюда PNG</b><span class="hint">или нажмите, чтобы выбрать. Подходят PNG с прозрачностью, JPG, GIF и видео</span></div>
      <div class="row"><span class="sec-t" style="margin:4px 0 0">Ваши баннеры</span><div style="flex:1"></div><span class="hint" title="Баннеры «по очереди» чередуются: в каждом клипе один из них">${ic('shuffle', 12)} по очереди</span></div>
      <div class="adlist" id="adl"></div></div>
    <div id="ade"></div></div></div></div>`;
  $('#addz').onclick = () => filePicker('image/*,video/*', addAdsFromAssets);
  bindDrop($('#addz'), addAdsFromAssets);
  bindDrop($('#ade'), addAdsFromAssets);
  $('#adpick').onclick = async () => {
    const f = await api.pick_files('ad', true);
    await addAdsFromAssets(f.map(path => ({ path })));
  };
  drawAdList();
  drawAdEditor();
}
function adSummary(a) {
  if (a.mode === 'insert') return a.anchor === 'end' ? 'Вставка в конце' : `Вставка с ${fmtT(a.start)}${a.repeat ? ` · каждые ${a.interval} с` : ''}`;
  if (a.whole) return 'Весь ролик · логотип';
  const w = { start: 'С начала', middle: 'В середине', end: 'В конце' }[a.when];
  return `${w || 'С ' + fmtT(a.start)} · ${a.duration} с${a.repeat && a.when !== 'middle' && a.when !== 'end' ? ` · каждые ${a.interval} с${a.max_count ? ` ×${a.max_count}` : ''}` : ''}`;
}
function drawAdList() {
  const el = $('#adl');
  if (!S.ads.length) { el.innerHTML = `<div class="hint" style="padding:6px 2px">Пока нет баннеров. Перетащите PNG в рамку выше.</div>`; return; }
  el.innerHTML = S.ads.map(a => {
    const img = /\.(png|jpe?g|webp|bmp|gif)$/i.test(a.file);
    return `<div class="aditem ${a.id === S.adSel ? 'on' : ''}" data-id="${a.id}"><div class="th">${a.file_url ? (img ? `<img src="${a.file_url}">` : `<video src="${a.file_url}" muted></video>`) : ic('alert', 18)}</div>
    <div style="flex:1;min-width:0"><b>${esc(a.name)}</b><div class="s">${a.missing ? '<span style="color:var(--err)">файл не найден</span>' : esc(adSummary(a))}</div>
    <div class="s" style="margin-top:2px">${a.rotate && !a.whole && a.mode !== 'insert' ? `<span class="chip">${ic('shuffle', 10)}по очереди</span>` : '<span class="chip">в каждом клипе</span>'}</div></div>
    <label class="sw" onclick="event.stopPropagation()"><input type="checkbox" data-en="${a.id}" ${a.enabled !== false ? 'checked' : ''}><i></i></label></div>`;
  }).join('');
  el.onclick = e => { const it = e.target.closest('.aditem'); if (it) { S.adSel = it.dataset.id; drawAdList(); drawAdEditor(); } };
  $$('[data-en]', el).forEach(x => x.onchange = () => { S.ads.find(a => a.id === x.dataset.en).enabled = x.checked; saveAds(); });
}
function curAd() { return S.ads.find(a => a.id === S.adSel); }
function drawAdEditor() {
  clearTimeout(AD.raf);
  const el = $('#ade'), a = curAd();
  if (!a) { el.innerHTML = `<div class="empty"><div class="art">${ic('ad', 34)}</div><b>Нет выбранной рекламы</b>Нажмите «Добавить рекламу»</div>`; return; }
  if (!AD.media[a.id] && a.file_url) AD.media[a.id] = mediaFor(a);
  const ov = a.mode !== 'insert';
  const sl = (k, label, min, max, step, val, fmt) => `<div class="field"><div class="lbl">${label}<span class="v">${fmt(val)}</span></div>
     <input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
  el.innerHTML = `<div class="adedit">
    <div class="adstage"><div class="phone"><canvas id="adcv" width="540" height="960"></canvas></div>
      <div class="row" style="width:270px"><button class="btn sm icon" id="adpl">${ic(AD.play ? 'pause' : 'play', 14)}</button>
      <input type="range" id="adt" min="0" max="${AD.previewLen}" step="0.1" value="${AD.t}" style="flex:1"><span class="kbd" id="adtt">${fmtT(AD.t)}</span></div>
      <span class="hint">${ov ? 'Перетащите рекламу мышкой на превью' : 'Вставка показывается целиком в указанные моменты'}</span></div>
    <div class="stack">
      <div class="card"><div class="row"><input class="inp" id="adname" value="${esc(a.name)}" style="font-weight:600">
        <button class="btn icon danger" id="addel" title="Удалить">${ic('trash', 16)}</button></div>
        <div class="row" style="margin-top:12px"><div class="seg" id="admode"><button data-v="overlay" class="${ov ? 'on' : ''}">${ic('layers', 14)} Поверх видео</button>
        <button data-v="insert" class="${!ov ? 'on' : ''}">${ic('scissors', 14)} Вставка в ролик</button></div><div style="flex:1"></div>
        <button class="btn sm" id="adfile">${ic('folder', 14)}Сменить файл</button></div>
        ${ov && !a.whole ? `<div class="field" style="margin-top:14px"><label>В каких клипах</label><div class="seg" id="adrotv">
          <button data-v="0" class="${!a.rotate ? 'on' : ''}">${ic('check', 13)}В каждом клипе</button><button data-v="1" class="${a.rotate ? 'on' : ''}">${ic('shuffle', 13)}По очереди с другими</button></div>
          <p class="hint" style="margin-top:6px">${a.rotate ? 'Баннеры «по очереди» чередуются: в каждом клипе только один из них. Остальные клипы получат другой.' : 'Этот баннер будет в каждом клипе. Если два баннера совпадут по времени и месту, второй подождёт, пока исчезнет первый.'}</p></div>` : ''}
        ${a.missing ? `<p style="color:var(--err);margin-top:8px;font-size:12.5px">Файл не найден: ${esc(a.file)}</p>` : ''}</div>

      <div class="card"><h3>${ic('clock', 16)}Расписание</h3><div class="desc">Время считается от начала каждого клипа</div><div class="stack">
        ${ov ? `<label class="tg"><span class="sw"><input type="checkbox" id="adwhole" ${a.whole ? 'checked' : ''}><i></i></span>Весь ролик <span class="sub">логотип / вотермарка</span></label>
          ${!a.whole ? `<label class="tg"><span class="sw"><input type="checkbox" id="adpause" ${a.pause_main ? 'checked' : ''}><i></i></span>${ic('pause', 14)}Пауза ролика на время рекламы
            <span class="sub">кадр замирает, звук ролика глушится, после рекламы видео продолжается</span></label>` : ''}` :
      `<div class="seg" id="adanch"><button data-v="time" class="${a.anchor !== 'end' ? 'on' : ''}">По времени</button><button data-v="end" class="${a.anchor === 'end' ? 'on' : ''}">В конце ролика</button></div>`}
        <div id="schedf" class="${(ov && a.whole) || (!ov && a.anchor === 'end') ? 'hidden' : ''} stack">
        ${ov ? `<div class="field"><label>Когда показывать</label><div class="seg wrap" id="adwhen">${[['start', 'С начала'], ['middle', 'В середине'], ['end', 'В конце'], ['time', 'Своё время']].map(x =>
          `<button data-v="${x[0]}" class="${(a.when || 'time') === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
          <p class="hint" style="margin-top:6px">Считается для каждого клипа отдельно. Если клип короче, чем «своё время», баннер покажется в конце клипа.</p></div>` : ''}
        <div class="grid3"><div class="field ${ov && (a.when || 'time') !== 'time' ? 'hidden' : ''}" id="adstf"><label>Первый показ</label><input class="inp" id="adst" value="${fmtT(a.start)}"></div>
          ${ov ? `<div class="field"><label>Длительность, с</label><input class="inp" id="addur" type="number" min="0.5" step="0.5" value="${a.duration}"></div>` : '<div></div>'}
          <div></div></div>
        <label class="tg"><span class="sw"><input type="checkbox" id="adrep" ${a.repeat ? 'checked' : ''}><i></i></span>${ic('repeat', 15)}Повторять</label>
        <div class="grid2 ${a.repeat ? '' : 'hidden'}" id="repf"><div class="field"><label>Каждые, сек</label><input class="inp" id="adint" type="number" min="5" step="1" value="${a.interval}"></div>
          <div class="field"><label>Макс. показов <span class="muted">(0 = ∞)</span></label><input class="inp" id="admax" type="number" min="0" value="${a.max_count}"></div></div></div>
        <div><div class="row" style="margin-bottom:6px"><span class="lbl">Как это выглядит на клипе</span><div style="flex:1"></div>
          <div class="seg" id="plen">${[60, 180, 600].map(x => `<button data-v="${x}" class="${AD.previewLen === x ? 'on' : ''}">${x / 60} мин</button>`).join('')}</div></div>
          <div class="sched" id="sched"></div><div class="sched-ax"><span>0:00</span><span>${fmtT(AD.previewLen / 2)}</span><span>${fmtT(AD.previewLen)}</span></div></div>
      </div></div>

      ${ov ? `<div class="card"><h3>${ic('move', 16)}Вид</h3><div class="desc">Размер, прозрачность и появление</div><div class="stack">
        <div class="row" style="align-items:flex-start"><div class="field"><label>Позиция</label><div class="pos9" id="adpos">${[[.2, .1], [.5, .1], [.8, .1], [.2, .5], [.5, .5], [.8, .5], [.2, .88], [.5, .88], [.8, .88]].map(p =>
      `<button data-p="${p}" class="${Math.abs(a.x - p[0]) < .05 && Math.abs(a.y - p[1]) < .05 ? 'on' : ''}" title="или перетащите на превью"></button>`).join('')}</div></div>
          <p class="hint" style="margin-top:22px">Точная позиция — перетащите баннер мышкой на превью телефона</p></div>
        ${sl('scale', 'Размер', 0.05, 1, 0.01, a.scale, v => Math.round(v * 100) + '%')}
        ${sl('opacity', 'Непрозрачность', 0.1, 1, 0.01, a.opacity, v => Math.round(v * 100) + '%')}
        <label class="tg"><span class="sw"><input type="checkbox" id="adstatic" ${a.static ? 'checked' : ''}><i></i></span>Статичная <span class="sub">появляется и исчезает сразу, без плавности</span></label>
        <div class="grid2 ${a.static ? 'hidden' : ''}" id="adfades">${sl('fade_in', 'Появление', 0, 2, 0.1, a.fade_in, v => (+v).toFixed(1) + ' с')}${sl('fade_out', 'Исчезание', 0, 2, 0.1, a.fade_out, v => (+v).toFixed(1) + ' с')}</div>
      </div></div>

      <div class="card"><h3>${ic('pipette', 16)}Удаление фона</h3><div class="desc">Хромакей: зелёный, синий или любой цвет — выберите пипеткой</div><div class="stack">
        <label class="tg"><span class="sw"><input type="checkbox" id="kon" ${a.key.enabled ? 'checked' : ''}><i></i></span>Удалить фон</label>
        <div class="keybox ${AD.pick ? 'pick' : ''}" id="kbox"><canvas id="kcv"></canvas><div class="loupe" id="loupe"></div></div>
        <div class="row"><button class="btn ${AD.pick ? 'on' : ''}" id="kpick">${ic('pipette', 16)}${AD.pick ? 'Кликните по фону…' : 'Пипетка'}</button>
          <span class="swatch" id="ksw" style="background:${a.key.color}"></span><input class="inp mono" id="khex" value="${a.key.color}" style="width:100px">
          ${['#00FF00', '#0047FF', '#000000', '#FFFFFF'].map(c => `<button class="btn sm icon" data-kc="${c}" title="${c}"><span style="width:14px;height:14px;border-radius:4px;background:${c};border:1px solid #555"></span></button>`).join('')}</div>
        ${sl('similarity', 'Точность выреза', 0.01, 0.8, 0.005, a.key.similarity, v => Math.round(v * 100))}
        ${sl('blend', 'Мягкость края', 0, 0.5, 0.005, a.key.blend, v => Math.round(v * 100))}
        <label class="tg"><span class="sw"><input type="checkbox" id="kds" ${a.key.despill ? 'checked' : ''}><i></i></span>Убрать цветной ореол <span class="sub">despill</span></label>
      </div></div>` : `<div class="card"><h3>${ic('film', 16)}Заполнение кадра</h3><div class="desc">Если реклама не 9:16</div>
        <div class="seg" id="adfit">${[['blur', 'Размытый фон'], ['cover', 'Заполнить'], ['black', 'Чёрные поля']].map(x => `<button data-v="${x[0]}" class="${a.fit === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div>`}

      ${a.file && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(a.file) ? `<div class="card"><h3>${ic('mic', 16)}Звук рекламы</h3><div class="desc">Для видео-рекламы</div><div class="stack">
        <label class="tg"><span class="sw"><input type="checkbox" id="aaud" ${a.audio ? 'checked' : ''}><i></i></span>Включить звук рекламы</label>
        ${sl('volume', 'Громкость рекламы', 0, 2, 0.05, a.volume, v => Math.round(v * 100) + '%')}
        ${ov ? sl('duck', 'Громкость стрима во время рекламы', 0, 1, 0.05, a.duck, v => Math.round(v * 100) + '%') : ''}</div></div>` : ''}
    </div></div>`;
  bindAdEditor(a);
  drawSched(a);
  adStageLoop();
  drawKeyBox(a);
}
function bindAdEditor(a) {
  const ch = (redrawList = true) => { saveAds(); if (redrawList) drawAdList(); drawSched(a); };
  $('#adname').oninput = e => { a.name = e.target.value; ch(); };
  $('#addel').onclick = async () => { if (await confirmBox('Удалить рекламу?', a.name)) { S.ads = S.ads.filter(x => x !== a); S.adSel = S.ads[0]?.id; saveAds(); drawAdList(); drawAdEditor(); } };
  $('#adfile').onclick = async () => {
    const f = await api.pick_files('ad'); if (!f.length) return;
    const pr = await api.ad_probe(f[0]); a.file = f[0]; a.file_url = pr.file_url; a.missing = false; delete AD.media[a.id];
    if (pr.info.kind === 'video') a.duration = Math.round(pr.info.duration * 10) / 10;
    ch(); drawAdEditor();
  };
  $$('#admode button').forEach(b => b.onclick = () => { a.mode = b.dataset.v; ch(); drawAdEditor(); });
  $$('#adanch button').forEach(b => b.onclick = () => { a.anchor = b.dataset.v; ch(); drawAdEditor(); });
  $$('#adfit button').forEach(b => b.onclick = () => { a.fit = b.dataset.v; ch(false); drawAdEditor(); });
  $$('#plen button').forEach(b => b.onclick = () => { AD.previewLen = +b.dataset.v; AD.t = Math.min(AD.t, AD.previewLen); drawAdEditor(); });
  if ($('#adwhole')) $('#adwhole').onchange = e => { a.whole = e.target.checked; $('#schedf').classList.toggle('hidden', a.whole); ch(); drawAdEditor(); };
  if ($('#adpause')) $('#adpause').onchange = e => { a.pause_main = e.target.checked; ch(); };
  if ($('#adst')) $('#adst').onchange = e => { const v = parseT(e.target.value); if (v != null) a.start = v; e.target.value = fmtT(a.start); ch(); };
  if ($('#addur')) $('#addur').oninput = e => { a.duration = Math.max(0.5, +e.target.value || 1); ch(); };
  $('#adrep').onchange = e => { a.repeat = e.target.checked; $('#repf').classList.toggle('hidden', !a.repeat); ch(); };
  $('#adint').oninput = e => { a.interval = Math.max(5, +e.target.value || 60); ch(); };
  $('#admax').oninput = e => { a.max_count = Math.max(0, +e.target.value | 0); ch(); };
  $$('#adpos [data-p]').forEach(b => b.onclick = () => { const [x, y] = b.dataset.p.split(',').map(Number); a.x = x; a.y = y; $$('#adpos button').forEach(q => q.classList.toggle('on', q === b)); ch(false); });
  $$('#adrotv button').forEach(b => b.onclick = () => { a.rotate = b.dataset.v === '1'; ch(); drawAdEditor(); });
  $$('#adwhen button').forEach(b => b.onclick = () => { a.when = b.dataset.v; ch(); drawAdEditor(); });
  if ($('#adstatic')) $('#adstatic').onchange = e => { a.static = e.target.checked; $('#adfades').classList.toggle('hidden', a.static); ch(false); };
  $$('.adedit input[type=range][data-k]').forEach(r => {
    const keyField = ['similarity', 'blend'].includes(r.dataset.k);
    const upd = () => r.style.setProperty('--p', (r.value - r.min) / (r.max - r.min) * 100 + '%');
    upd();
    const fmt = { scale: v => Math.round(v * 100) + '%', opacity: v => Math.round(v * 100) + '%', fade_in: v => (+v).toFixed(1) + ' с', fade_out: v => (+v).toFixed(1) + ' с',
      similarity: v => Math.round(v * 100), blend: v => Math.round(v * 100), volume: v => Math.round(v * 100) + '%', duck: v => Math.round(v * 100) + '%' }[r.dataset.k];
    r.oninput = () => {
      if (keyField) a.key[r.dataset.k] = +r.value; else a[r.dataset.k] = +r.value;
      r.parentElement.querySelector('.v').textContent = fmt(+r.value); upd();
      ch(false); if (keyField) drawKeyBox(a);
    };
  });
  if ($('#kon')) {
    $('#kon').onchange = e => { a.key.enabled = e.target.checked; ch(false); drawKeyBox(a); };
    $('#kds').onchange = e => { a.key.despill = e.target.checked; ch(false); drawKeyBox(a); };
    const setC = c => { a.key.color = c.toUpperCase(); a.key.enabled = true; $('#kon').checked = true; $('#ksw').style.background = c; $('#khex').value = a.key.color; ch(false); drawKeyBox(a); };
    $('#khex').onchange = e => { if (/^#?[0-9a-f]{6}$/i.test(e.target.value)) setC('#' + e.target.value.replace('#', '')); };
    $$('[data-kc]').forEach(b => b.onclick = () => setC(b.dataset.kc));
    $('#kpick').onclick = () => { AD.pick = !AD.pick; $('#kpick').classList.toggle('on', AD.pick); $('#kpick').innerHTML = ic('pipette', 16) + (AD.pick ? 'Кликните по фону…' : 'Пипетка'); $('#kbox').classList.toggle('pick', AD.pick); };
    const kcv = $('#kcv'), loupe = $('#loupe');
    kcv.onmousemove = e => {
      if (!AD.pick || !AD.raw) { loupe.style.display = 'none'; return; }
      const r = kcv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * kcv.width, y = (e.clientY - r.top) / r.height * kcv.height;
      const p = AD.raw.getImageData(x | 0, y | 0, 1, 1).data;
      loupe.style.display = 'block'; loupe.style.left = (e.clientX - r.left - 32) + 'px'; loupe.style.top = (e.clientY - r.top - 76) + 'px';
      loupe.style.background = `rgb(${p[0]},${p[1]},${p[2]})`;
    };
    kcv.onmouseleave = () => loupe.style.display = 'none';
    kcv.onclick = e => {
      if (!AD.pick || !AD.raw) return;
      const r = kcv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * kcv.width, y = (e.clientY - r.top) / r.height * kcv.height;
      // average 5x5 for a stable pick
      const d = AD.raw.getImageData(Math.max(0, (x | 0) - 2), Math.max(0, (y | 0) - 2), 5, 5).data;
      let R = 0, G = 0, B = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; n++; }
      const hx = '#' + [R / n, G / n, B / n].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
      setC(hx);
      AD.pick = false; $('#kpick').classList.remove('on'); $('#kpick').innerHTML = ic('pipette', 16) + 'Пипетка'; $('#kbox').classList.remove('pick'); loupe.style.display = 'none';
      toast('ok', `Цвет фона: **${hx.toUpperCase()}** — фон удалён`);
    };
  }
  if ($('#aaud')) $('#aaud').onchange = e => { a.audio = e.target.checked; ch(false); };
  // timeline & play
  $('#adt').oninput = e => { AD.t = +e.target.value; };
  $('#adpl').onclick = () => { AD.play = !AD.play; $('#adpl').innerHTML = ic(AD.play ? 'pause' : 'play', 14); AD.last = performance.now(); };
  // drag ad on stage
  const cv = $('#adcv');
  cv.onmousedown = e => {
    if (a.mode === 'insert' || !AD.box) return;
    const r = cv.getBoundingClientRect(), sx = cv.width / r.width;
    const mx = (e.clientX - r.left) * sx, my = (e.clientY - r.top) * sx, b = AD.box;
    if (mx < b.x || mx > b.x + b.w || my < b.y || my > b.y + b.h) return;
    const ox = a.x, oy = a.y, x0 = e.clientX, y0 = e.clientY;
    cv.style.cursor = 'grabbing';
    const mv = ev => { a.x = clamp(ox + (ev.clientX - x0) / r.width, 0, 1); a.y = clamp(oy + (ev.clientY - y0) / r.height, 0, 1); };
    const up = () => { cv.style.cursor = ''; removeEventListener('mousemove', mv); removeEventListener('mouseup', up); saveAds(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  };
  cv.onmousemove = e => {
    if (!AD.box || a.mode === 'insert') return;
    const r = cv.getBoundingClientRect(), sx = cv.width / r.width, mx = (e.clientX - r.left) * sx, my = (e.clientY - r.top) * sx, b = AD.box;
    if (!cv.style.cursor.includes('grabbing')) cv.style.cursor = (mx > b.x && mx < b.x + b.w && my > b.y && my < b.y + b.h) ? 'grab' : '';
  };
}
function drawSched(a) {
  const el = $('#sched'); if (!el) return;
  const L = AD.previewLen, media = AD.media[a.id];
  const len = a.mode === 'insert' ? (media && !media.img && media.el.duration ? media.el.duration : (+a.duration || 5)) : adLen(a, media, L);
  const occ = a.whole && a.mode !== 'insert' ? [0] : adOccurrences(a, L);
  el.innerHTML = occ.map(t => `<i class="${a.mode === 'insert' ? 'ins' : ''}" style="left:${Math.min(t, L - 0.5) / L * 100}%;width:max(4px,${(a.mode === 'insert' ? 1.2 : len) / L * 100}%)" title="${fmtT(t)}"></i>`).join('') +
    `<span style="position:absolute;right:8px;top:12px;font-size:11.5px;color:var(--tx2)">${occ.length} ${occ.length === 1 ? 'показ' : 'показов'}</span>`;
}
function drawKeyBox(a) {
  const cv = $('#kcv'); if (!cv) return;
  const media = AD.media[a.id]; if (!media) return;
  const draw = () => {
    const el = media.el, nw = media.img ? el.naturalWidth : el.videoWidth, nh = media.img ? el.naturalHeight : el.videoHeight;
    if (!nw) return false;
    const w = Math.min(640, nw), h = w * nh / nw;
    cv.width = w; cv.height = h;
    const raw = document.createElement('canvas'); raw.width = w; raw.height = h;
    const rg = raw.getContext('2d', { willReadFrequently: true }); rg.drawImage(el, 0, 0, w, h);
    AD.raw = rg;
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.drawImage(a.key.enabled ? keyCanvas(el, w, h, a.key) : raw, 0, 0);
    return true;
  };
  if (!draw()) { const ev = media.img ? 'load' : 'loadeddata'; media.el.addEventListener(ev, draw, { once: true }); }
  if (!media.img) { clearInterval(AD.kint); AD.kint = setInterval(() => { if (!$('#kcv') || curAd() !== a) return clearInterval(AD.kint); draw(); }, 120); }
}
function adStageLoop() {
  const cv = $('#adcv'); if (!cv) return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const tick = now => {
    const a = curAd(); if (!$('#adcv') || !a) return;
        AD.drawn = now;
    if (AD.play) { AD.t += (now - (AD.last || now)) / 1000; if (AD.t > AD.previewLen) AD.t = 0; }
    AD.last = now;
    const tr = $('#adt'); if (tr && document.activeElement !== tr) tr.value = AD.t;
    $('#adtt').textContent = fmtT(AD.t);
    // fake clip background
    const gr = g.createLinearGradient(0, 0, W, H);
    gr.addColorStop(0, '#1c1c1c'); gr.addColorStop(1, '#0e0e0e');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,255,255,.03)';
    for (let i = 0; i < 7; i++) { g.beginPath(); g.arc((i * 137 + AD.t * 12) % W, 200 + (i * 211) % 600, 60 + i * 9, 0, 7); g.fill(); }
    g.fillStyle = 'rgba(255,255,255,.12)'; g.font = '800 40px Montserrat'; g.textAlign = 'center';
    g.fillText('ВАШ КЛИП', W / 2, H * 0.5); g.font = '500 22px Inter'; g.fillText(fmtT(AD.t), W / 2, H * 0.5 + 40); g.textAlign = 'start';
    AD.box = null;
    const media = AD.media[a.id];
    if (media) {
      if (a.mode === 'insert') {
        const occ = adOccurrences(a, AD.previewLen), len = media.img ? (+a.duration || 5) : (media.el.duration || 5);
        if (occ.some(t => AD.t >= t && AD.t < t + len) || (a.anchor === 'end' && AD.t > AD.previewLen - len)) {
          const el = media.el, nw = media.img ? el.naturalWidth : el.videoWidth, nh = media.img ? el.naturalHeight : el.videoHeight;
          if (nw) { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); const r = Math.min(W / nw, H / nh); g.drawImage(el, (W - nw * r) / 2, (H - nh * r) / 2, nw * r, nh * r); }
          g.fillStyle = '#3B82F6'; g.fillRect(16, 16, 112, 30); g.fillStyle = '#fff'; g.font = '600 16px Inter'; g.fillText('ВСТАВКА', 30, 37);
        }
      } else {
        const r = adAlpha(a, AD.t, AD.previewLen, media);
        // show faint ghost when hidden so user can still position it
        AD.box = drawAdOn(g, a, media, W, H, r ? r.al : 0.18);
        if (AD.box && !r) { g.save(); g.setLineDash([8, 6]); g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 2; g.strokeRect(AD.box.x, AD.box.y, AD.box.w, AD.box.h); g.restore(); }
      }
    }
    AD.raf = setTimeout(() => tick(performance.now()), 33); // ~30 fps is plenty for a preview
  };
  AD.raf = setTimeout(() => tick(performance.now()), 0);
}

/* ------------------------------------------------------------------ settings */
const PROV_COLORS = { openai: '#10A37F', anthropic: '#D97757', gemini: '#4285F4', openrouter: '#6566F1', groq: '#F55036', deepseek: '#4D6BFE', mistral: '#FA520F', xai: '#111', ollama: '#444', lmstudio: '#5B5BD6', custom: '#3a3f4b' };
function pageSettings(m) {
  const s = S.settings, P = S.boot.providers, enc = S.boot.encoders || {};
  // NB: keep the same object — inputs below mutate `s` directly
  const save = debounce(async () => { S.settings = s; await API.save_settings(s); renderSys(); toast('ok', 'Сохранено', 1400); }, 500);
  const prov = P[s.ai.provider] || P.custom;
  m.innerHTML = `<div class="page"><div class="ph"><div><h1>Настройки</h1><p>Сохраняются автоматически</p></div></div><div class="sgrid">
    <div class="card" style="grid-column:1/-1"><h3>${ic('palette', 17)}Дизайн</h3><div class="desc">Тема и настройки меняются сразу. Быстрый выбор темы — кнопка-палитра внизу левой панели.</div>
      <div id="themegrid">${designPanel()}</div></div>
    <div class="card"><h3>${ic('brain', 17)}Нейросеть</h3><div class="desc">Для выбора лучших моментов и ассистента. Без ключа работает встроенный алгоритм.</div><div class="stack">
      <div class="sec-t" style="margin:0">Бесплатные</div>
      <div class="prov" id="prov">${Object.entries(P).filter(([, p]) => p.free).map(([k, p]) => `<button data-p="${k}" class="${s.ai.provider === k ? 'on' : ''}"><span class="free">free</span><span class="pi">${p.name[0]}</span>${esc(p.name.split(' (')[0])}</button>`).join('')}</div>
      <div class="sec-t" style="margin:4px 0 0">Платные</div>
      <div class="prov" id="prov2">${Object.entries(P).filter(([, p]) => !p.free).map(([k, p]) => `<button data-p="${k}" class="${s.ai.provider === k ? 'on' : ''}"><span class="pi">${p.name[0]}</span>${esc(p.name.split(' (')[0])}</button>`).join('')}</div>
      ${prov.note || prov.key_url ? `<div class="pnote">${ic('info', 15)}<div style="flex:1">${esc(prov.note || '')}</div>${prov.key_url ? `<button class="btn sm" id="akeyurl">${ic('key', 13)}${prov.nokey ? 'Сайт' : 'Получить ключ'}</button>` : ''}</div>` : ''}
      <div class="field"><label>API-ключ ${prov.nokey ? '<span class="muted">(не нужен для локальной модели)</span>' : ''}</label>
        <div class="keyrow"><input class="inp mono" id="akey" type="password" placeholder="sk-..." value="${esc(s.ai.api_key)}" spellcheck="false"><button class="btn sm icon ghost" id="aeye">${ic('eye', 15)}</button></div>
        <span class="hint">${ic('key', 12)} Хранится зашифрованным (Windows DPAPI) только на этом компьютере</span></div>
      <div class="field"><label>Модель <span class="muted">— впишите любую</span></label>
        <div class="row"><input class="inp mono" id="amodel" list="mlist" value="${esc(s.ai.model)}" spellcheck="false"><datalist id="mlist">${(prov.models || []).map(x => `<option value="${esc(x)}">`).join('')}</datalist>
        <button class="btn" id="aload" title="Загрузить список моделей">${ic('refresh', 15)}</button></div>
        <div class="row wrap" style="gap:5px">${(prov.models || []).map(x => `<button class="chip" style="border:0;cursor:pointer" data-m="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>
      <div class="field"><label>Адрес API ${s.ai.provider === 'custom' ? '' : '<span class="muted">(необязательно — свой прокси)</span>'}</label>
        <input class="inp mono" id="aurl" placeholder="${esc(prov.base || 'https://.../v1')}" value="${esc(s.ai.base_url)}"></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="avis" ${s.ai.vision ? 'checked' : ''}><i></i></span>ИИ смотрит кадры стрима <span class="sub">нужна vision-модель (gpt-4o, Claude, Gemini)</span></label>
      <div class="row"><button class="btn pri" id="atest">${ic('bolt', 15)}Проверить подключение</button><span id="ares" class="hint"></span></div></div></div>

    <div class="card"><h3>${ic('cpu', 17)}Видео и рендер</h3><div class="desc">Ускорение на видеокарте определяется автоматически</div><div class="stack">
      <div class="field"><label>Видеокарта для рендера</label><div class="gpus" id="encs">
        <button data-e="auto" class="${s.encoder === 'auto' ? 'on' : ''}">${ic('spark', 15)}<b>Автоматически</b><span>лучшая доступная</span></button>
        ${(S.gpus || []).map(g => `<button data-e="${g.encoder || 'cpu'}" class="${s.encoder === g.encoder ? 'on' : ''} ${!g.encoder || enc[g.encoder] === false ? 'na' : ''}" title="${!g.encoder ? 'Нет аппаратного кодировщика' : enc[g.encoder] === false ? 'Кодировщик не отвечает — обновите драйвер' : ''}">
          ${ic('bolt', 15)}<b>${esc(g.name)}</b><span>${g.vram_gb ? g.vram_gb + ' ГБ · ' : ''}${g.encoder ? ({ nvenc: 'NVENC', amf: 'AMF', qsv: 'QuickSync' }[g.encoder]) + (enc[g.encoder] === false ? ' — ' + ((S.encReason || {})[g.encoder] || 'недоступен') : ' — готов') : 'без кодировщика'}</span></button>`).join('')}
        ${!(S.gpus || []).length ? [['nvenc', 'NVIDIA'], ['amf', 'AMD'], ['qsv', 'Intel']].map(e => `<button data-e="${e[0]}" class="${s.encoder === e[0] ? 'on' : ''} ${enc[e[0]] === false ? 'na' : ''}">${ic('bolt', 15)}<b>${e[1]}</b><span>${enc[e[0]] === false ? 'не найдена' : enc[e[0]] ? 'готова' : 'проверка…'}</span></button>`).join('') : ''}
        <button data-e="cpu" class="${s.encoder === 'cpu' ? 'on' : ''}">${ic('cpu', 15)}<b>Процессор</b><span>медленнее, работает везде</span></button>
      </div></div>
      <div class="field"><label>Качество</label><div class="seg" id="qual">${[['fast', 'Быстро'], ['balanced', 'Баланс'], ['high', 'Максимум']].map(q => `<button data-q="${q[0]}" class="${s.quality === q[0] ? 'on' : ''}">${q[1]}</button>`).join('')}</div></div>
      <div class="field"><label>Папка для клипов</label><div class="row"><input class="inp" id="odir" value="${esc(s.output_dir)}"><button class="btn" id="odirb">${ic('folder', 15)}</button></div></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="ocover" ${s.cover_image !== false ? 'checked' : ''}><i></i></span>Обложка к каждому клипу <span class="sub">картинка .jpg с заголовком рядом с роликом</span></label>
      <div class="field"><label>FFmpeg ${S.boot.ffmpeg ? `<span class="chip ok">${ic('check', 11)}найден</span>` : '<span class="chip err">не найден</span>'}</label>
        <div class="row"><input class="inp mono" id="ffp" placeholder="${esc(S.boot.ffmpeg || 'Путь к ffmpeg.exe или папке bin')}" value="${esc(s.ffmpeg_path)}"><button class="btn" id="ffb">${ic('folder', 15)}</button></div></div></div></div>

    <div class="card"><h3>${ic('mic', 17)}Распознавание речи</h3><div class="desc">Для субтитров и поиска моментов по смыслу</div><div class="stack">
      <div class="seg" id="weng"><button data-w="local" class="${s.whisper_engine === 'local' ? 'on' : ''}">Локально (Whisper)</button><button data-w="api" class="${s.whisper_engine === 'api' ? 'on' : ''}">Через API</button></div>
      <div id="wlocal" class="stack ${s.whisper_engine === 'local' ? '' : 'hidden'}">
        ${S.boot.whisper ? '' : '<p class="hint" style="color:var(--warn)">Faster-Whisper не найден в сборке — используйте «Через API».</p>'}
        <div class="field"><label>Модель</label><div class="wmodels" id="wm">${WHISPER_MODELS.map(x => `<button data-m="${x[0]}" class="${s.whisper_model === x[0] ? 'on' : ''}"><b>${x[1]}</b><span>${x[2]}</span>${x[3] ? `<em>${x[3]}</em>` : ''}</button>`).join('')}</div>
        <span class="hint">Модель скачается при первом запуске. Для субтитров лучше всего <b>Turbo</b> — почти как large-v3, но в 4–6 раз быстрее.</span></div>
        <div class="field"><label>Словарь <span class="muted">— ники, имена, названия игр через запятую</span></label>
          <textarea class="inp" id="wvocab" rows="2" placeholder="Например: Бустер, Эвелон, ГТА 5 РП, Майнкрафт, катка, донат">${esc(s.whisper_vocab || '')}</textarea>
          <span class="hint">Whisper будет писать эти слова правильно, а не «как слышится».</span></div>
        <div class="field"><label>Устройство ${S.boot.cuda ? '<span class="chip ok">CUDA есть</span>' : ''}</label><div class="seg" id="wd">${[['auto', 'Авто'], ['cuda', 'NVIDIA CUDA'], ['cpu', 'Процессор']].map(x => `<button data-d="${x[0]}" class="${s.whisper_device === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div></div>
      <div id="wapi" class="stack ${s.whisper_engine === 'api' ? '' : 'hidden'}"><p class="hint">Использует провайдера из блока «Нейросеть». Подходит OpenAI (whisper-1) или Groq (whisper-large-v3-turbo — быстро и дёшево).</p>
        <div class="field"><label>Модель распознавания</label><input class="inp mono" id="stt" value="${esc(s.ai.stt_model)}" placeholder="${esc(prov.stt || 'whisper-1')}"></div></div>
      <div class="field"><label>Язык стримов</label><select class="inp" id="lang">${[['ru', 'Русский'], ['en', 'English'], ['uk', 'Українська'], ['auto', 'Определять автоматически']].map(l => `<option value="${l[0]}" ${s.language === l[0] ? 'selected' : ''}>${l[1]}</option>`).join('')}</select></div></div></div>

    <div class="card"><h3>${ic('download', 17)}Загрузчик</h3><div class="desc">yt-dlp: Twitch, YouTube, Kick и др.</div><div class="stack">
      <div class="grid2"><div class="field"><label>Одновременных загрузок</label><input class="inp" id="dth" type="number" min="1" max="10" value="${s.download.threads}"></div>
        <div class="field"><label>Потоков на файл</label><input class="inp" id="dfr" type="number" min="1" max="32" value="${s.download.fragments}"></div></div>
      <div class="field"><label>Прокси</label><input class="inp mono" id="dpx" placeholder="http://user:pass@host:port или socks5://..." value="${esc(s.download.proxy)}"></div>
      <div class="field"><label>Версия загрузчика</label><div class="row" style="gap:8px;flex-wrap:wrap"><span class="chip" id="ytv">…</span>
        <button class="btn sm" id="ytup">${ic('refresh', 14)}Обновить загрузчик</button><button class="btn sm ghost hidden" id="ytrs">Вернуть встроенный</button></div>
        <span class="hint">Если Twitch, Kick или YouTube перестали скачиваться — обычно они поменяли сайт. Обновление берёт свежий yt-dlp с официального PyPI и проверяет файл.</span></div></div></div>

    <div class="card"><h3>${ic('target', 17)}Поиск моментов по умолчанию</h3><div class="desc">Можно менять перед каждым анализом</div><div class="stack">
      <div class="grid3"><div class="field"><label>Клипов</label><input class="inp" id="hc" type="number" value="${s.highlights.count}"></div>
        <div class="field"><label>Мин. длина, с</label><input class="inp" id="hmin" type="number" value="${s.highlights.min_len}"></div>
        <div class="field"><label>Макс. длина, с</label><input class="inp" id="hmax" type="number" value="${s.highlights.max_len}"></div></div>
      <label class="tg"><span class="sw"><input type="checkbox" id="hau" ${s.highlights.use_audio ? 'checked' : ''}><i></i></span>Всплески громкости (крики, смех)</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="hch" ${s.highlights.use_chat ? 'checked' : ''}><i></i></span>Активность чата</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="hsp" ${s.highlights.use_speech ? 'checked' : ''}><i></i></span>Речь и эмоциональные слова</label>
      <label class="tg"><span class="sw"><input type="checkbox" id="hsc" ${s.highlights.use_scenes ? 'checked' : ''}><i></i></span>Динамика кадра</label></div></div>

    <div class="card"><h3>${ic('log', 17)}Диагностика</h3><div class="desc">Данные: ${esc(S.boot.data_dir)}</div><div class="row">
      <button class="btn" id="logs">${ic('log', 15)}Показать лог</button><button class="btn" id="dataf">${ic('folder', 15)}Открыть папку данных</button></div></div>
  </div></div>`;
  const seg = (sel, attr, fn) => $$(sel + ' button').forEach(b => b.onclick = () => { $$(sel + ' button').forEach(x => x.classList.toggle('on', x === b)); fn(b.dataset[attr]); save(); });
  if ($('#akeyurl')) $('#akeyurl').onclick = () => api.open_url(prov.key_url);
  $$('#prov button, #prov2 button').forEach(b => b.onclick = () => { s.ai.provider = b.dataset.p; const pm = P[b.dataset.p].models; if (pm.length && !pm.includes(s.ai.model)) s.ai.model = pm[0]; s.ai.stt_model = P[b.dataset.p].stt || s.ai.stt_model; save(); pageSettings(m); });
  $('#akey').oninput = e => { s.ai.api_key = e.target.value.trim(); save(); };
  $('#aeye').onclick = () => { const k = $('#akey'); k.type = k.type === 'password' ? 'text' : 'password'; };
  $('#amodel').oninput = e => { s.ai.model = e.target.value.trim(); save(); };
  $$('[data-m]', $('#prov').parentElement).forEach(b => b.onclick = () => { s.ai.model = b.dataset.m; $('#amodel').value = b.dataset.m; save(); });
  $('#aurl').oninput = e => { s.ai.base_url = e.target.value.trim(); save(); };
  $('#avis').onchange = e => { s.ai.vision = e.target.checked; save(); };
  $('#aload').onclick = async () => {
    $('#aload').innerHTML = '<span class="spin"></span>';
    const r = await api.ai_models({ provider: s.ai.provider, api_key: s.ai.api_key, base_url: s.ai.base_url });
    $('#aload').innerHTML = ic('refresh', 15);
    if (r.ok) { $('#mlist').innerHTML = r.models.map(x => `<option value="${esc(x)}">`).join(''); toast('ok', `Моделей: **${r.models.length}** — начните вводить название`); }
    else toast('err', r.error);
  };
  $('#atest').onclick = async () => {
    $('#ares').innerHTML = '<span class="spin" style="display:inline-block;vertical-align:middle"></span> Проверяю…';
    await API.save_settings(s);
    const r = await api.ai_test({});
    if (r.ok && r.model && r.model !== s.ai.model) { s.ai.model = r.model; $('#amodel').value = r.model; await API.save_settings(s); }
    $('#ares').innerHTML = r.ok ? `<span style="color:var(--ok)">${ic('check', 14)} Работает: «${esc(r.reply)}»${r.switched ? ` · модель заменена на <b>${esc(r.model)}</b>` : ''}</span>` : `<span style="color:var(--err)">${esc(r.error)}</span>`;
    renderSys();
  };
  seg('#encs', 'e', v => s.encoder = v);
  seg('#qual', 'q', v => s.quality = v);
  seg('#wm', 'm', v => s.whisper_model = v);
  seg('#wd', 'd', v => s.whisper_device = v);
  seg('#weng', 'w', v => { s.whisper_engine = v; $('#wlocal').classList.toggle('hidden', v !== 'local'); $('#wapi').classList.toggle('hidden', v !== 'api'); renderSys(); });
  $('#stt').oninput = e => { s.ai.stt_model = e.target.value.trim(); save(); };
  $('#wvocab').oninput = e => { s.whisper_vocab = e.target.value; save(); };
  bindDesign($('#themegrid'));
  $('#lang').onchange = e => { s.language = e.target.value; save(); };
  $('#odir').onchange = e => { s.output_dir = e.target.value; save(); };
  $('#odirb').onclick = async () => { const f = await api.pick_folder(); if (f) { s.output_dir = f; $('#odir').value = f; save(); } };
  $('#ffp').onchange = e => { s.ffmpeg_path = e.target.value; save(); };
  $('#ffb').onclick = async () => { const f = await api.pick_files('exe'); if (f[0]) { s.ffmpeg_path = f[0]; $('#ffp').value = f[0]; save(); } };
  const num = (id, fn) => $(id).oninput = e => { fn(+e.target.value); save(); };
  // yt-dlp: version in use, update from PyPI, back to the built-in one
  const ytShow = r => { $('#ytv').textContent = `yt-dlp ${r.version}${r.updated ? ' · обновлённый' : ' · встроенный'}`; $('#ytrs').classList.toggle('hidden', !r.updated); };
  api.ytdlp_info().then(ytShow).catch(() => { $('#ytv').textContent = 'yt-dlp'; });
  $('#ytup').onclick = async () => {
    const b = $('#ytup'); b.disabled = true; b.innerHTML = `${ic('refresh', 14)}Проверяю…`;
    try {
      const r = await api.ytdlp_update();
      if (!r.ok) toast('err', r.error); else toast('ok', r.message);
      if (r.ok && r.updated) $('#ytv').textContent = `yt-dlp ${r.version} · после перезапуска`;
    } finally { b.disabled = false; b.innerHTML = `${ic('refresh', 14)}Обновить загрузчик`; }
  };
  $('#ytrs').onclick = async () => { await api.ytdlp_reset(); toast('ok', 'После перезапуска будет встроенный загрузчик'); $('#ytrs').classList.add('hidden'); };
  num('#dth', v => s.download.threads = clamp(v | 0, 1, 10));
  num('#dfr', v => s.download.fragments = clamp(v | 0, 1, 32));
  $('#dpx').oninput = e => { s.download.proxy = e.target.value.trim(); save(); };
  num('#hc', v => s.highlights.count = clamp(v | 0, 1, 200));
  num('#hmin', v => s.highlights.min_len = clamp(v, 3, 600));
  num('#hmax', v => s.highlights.max_len = clamp(v, 5, 900));
  $('#ocover').onchange = e => { s.cover_image = e.target.checked; save(); };
  [['#hau', 'use_audio'], ['#hch', 'use_chat'], ['#hsp', 'use_speech'], ['#hsc', 'use_scenes']].forEach(([id, k]) => $(id).onchange = e => { s.highlights[k] = e.target.checked; save(); });
  $('#logs').onclick = async () => {
    const l = await api.logs();
    modal({ title: 'Журнал fClipo', body: `<textarea class="inp mono" rows="18" readonly style="font-size:11.5px">${esc(l.join('\n'))}</textarea>`, ok: 'Закрыть', cancel: null });
  };
  $('#dataf').onclick = () => api.open_path(S.boot.data_dir);
}

/* ------------------------------------------------------------------ assistant */
function initChat() {
  $('#fab').innerHTML = ic('spark', 16) + '<span>Помощник</span>';
  const c = $('#chat');
  c.innerHTML = `<div class="chat-h"><div class="av">${ic('spark', 16)}</div><div style="flex:1"><b>Ассистент fClipo</b><small id="cst"></small></div>
    <button class="btn sm icon ghost" id="cclr" title="Очистить">${ic('trash', 15)}</button><button class="btn sm icon ghost" id="cx">${ic('x', 16)}</button></div>
    <div class="chat-b" id="cb"></div>
    <div class="sugg" id="csug">${['Как нарезать видео по 2 минуты?', 'Как добавить свой PNG-баннер?', 'Рендер выдаёт ошибку', 'Как подключить нейросеть?'].map(x => `<button>${x}</button>`).join('')}<button data-tour>Показать туториал</button></div>
    <div class="chat-f"><textarea id="cin" placeholder="Опишите проблему или задайте вопрос…" rows="1"></textarea><button class="btn pri icon" id="csend">${ic('send', 16)}</button></div>`;
  const toggle = () => { c.classList.toggle('closed'); $('#fab').classList.toggle('open'); if (!c.classList.contains('closed')) { drawChat(); $('#cin').focus(); } };
  $('#fab').onclick = toggle;
  $('#cx').onclick = toggle;
  $('#cclr').onclick = () => { S.chat = []; persistChat(); drawChat(); };
  $('#csend').onclick = sendChat;
  $('#cin').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } };
  $('#cin').oninput = e => { e.target.style.height = '40px'; e.target.style.height = Math.min(120, e.target.scrollHeight) + 'px'; };
  $('#csug').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.hasAttribute('data-tour')) { toggle(); startTour(true); return; } $('#cin').value = b.textContent; sendChat(); };
}
function persistChat() { localStorage.setItem('fc_chat', JSON.stringify(S.chat.slice(-40))); }
function drawChat(typing = false) {
  const cb = $('#cb');
  const ai = S.settings?.ai, ok = ai && (ai.api_key || (S.boot.providers[ai.provider] || {}).nokey);
  $('#cst').innerHTML = `<i class="dot ${ok ? 'ok' : 'warn'}"></i>${ok ? esc(ai.model) : 'Офлайн-режим · подключите нейросеть'}`;
  const hello = `Привет! Я помогу с fClipo: загрузка стримов, поиск моментов, реклама, рендер, настройка нейросети. Если что-то сломалось — опишите, я посмотрю лог.`;
  cb.innerHTML = `<div class="msg a">${md(hello)}</div>` + S.chat.map(m => `<div class="msg ${m.role === 'user' ? 'u' : 'a'}">${md(m.content)}</div>`).join('') +
    (typing ? '<div class="msg a typing"><i></i><i></i><i></i></div>' : '');
  $('#csug').classList.toggle('hidden', S.chat.length > 0);
  cb.scrollTop = cb.scrollHeight;
}
async function sendChat() {
  const inp = $('#cin'), t = inp.value.trim();
  if (!t) return;
  inp.value = ''; inp.style.height = '40px';
  S.chat.push({ role: 'user', content: t });
  drawChat(true);
  try {
    const r = await API.assistant(S.chat);
    S.chat.push({ role: 'assistant', content: r.text });
  } catch (e) {
    S.chat.push({ role: 'assistant', content: 'Ошибка: ' + (e.message || e) });
  }
  persistChat(); drawChat();
}

/* ------------------------------------------------------------------ slice modal ("Нарезать видео") */
async function sliceModal(proj) {
  const L0 = (proj && proj.layout) || S.settings.layout;
  const st = { file: null, dur: proj?.info?.duration || 0, name: proj?.name || '', mode: 'm1', min: 60, max: 120, skip_start: 0, skip_end: 0,
    max_clips: 0, snap: true, subs: false, ads: true, rotate: 'rotate', accounts: new Set(), layout: L0.mode || 'blur' };
  const accs = (S.accounts || []).filter(a => a.enabled !== false);
  const nRot = (S.ads || []).filter(a => a.enabled !== false && a.rotate && !a.whole && a.mode !== 'insert').length;
  const bg = modal({ title: 'Нарезать видео', ok: 'Нарезать и отрендерить', body: `<div class="stack" style="gap:16px">
    ${proj ? `<div class="row"><span class="chip">${ic('film', 12)}${esc(proj.name)}</span><span class="hint">${fmtT(st.dur)}</span></div>` :
      `<div class="dz" id="slf" style="padding:16px">${ic('film', 20)}<b id="slfn">Выберите видео для нарезки</b><span class="hint" id="slfd">MP4, MKV, MOV, WEBM, TS</span></div>`}
    <div class="field"><label>Длина частей</label><div class="modes" style="grid-template-columns:repeat(4,1fr)">
      <div class="mode" data-m="m1"><b>1 мин</b><span>каждая часть</span></div>
      <div class="mode" data-m="m2"><b>2 мин</b><span>каждая часть</span></div>
      <div class="mode" data-m="rnd"><b>1–2 мин</b><span>каждый раз разная</span></div>
      <div class="mode" data-m="own"><b>Своя</b><span>задать вручную</span></div></div></div>
    <div class="grid2 hidden" id="slown"><div class="field"><label>От, сек</label><input class="inp" id="slmin" type="number" min="10" value="60"></div>
      <div class="field"><label>До, сек <span class="muted">(= «от» — фиксированная)</span></label><input class="inp" id="slmax" type="number" min="10" value="120"></div></div>
    <div class="grid3"><div class="field"><label>Пропустить начало</label><input class="inp" id="slss" placeholder="0:00"></div>
      <div class="field"><label>Пропустить конец</label><input class="inp" id="slse" placeholder="0:00"></div>
      <div class="field"><label>Макс. частей <span class="muted">(0 = все)</span></label><input class="inp" id="slmx" type="number" min="0" value="0"></div></div>
    <div><div class="row" style="margin-bottom:6px"><span class="lbl">План нарезки</span><div style="flex:1"></div><span class="hint" id="slcnt"></span></div><div class="splan" id="splan"></div></div>
    <label class="tg"><span class="sw"><input type="checkbox" id="slsnap" checked><i></i></span>Резать в паузах <span class="sub">не обрывать фразы, ±4 сек</span></label>
    <div class="grid2">
      <div class="field"><label>Кадр 9:16</label><select class="inp" id="sllay">${[['blur', 'Размытый фон'], ['crop', 'Кроп по центру'], ['split', 'Игра + вебка'], ['original', 'Оригинал (без 9:16)']].map(x => `<option value="${x[0]}" ${st.layout === x[0] ? 'selected' : ''}>${x[1]}</option>`).join('')}</select></div>
      <div class="field"><label>Реклама ${nRot ? `<span class="muted">· в ротации: ${nRot}</span>` : ''}</label><div class="seg" id="slads">
        <button data-v="rotate" class="on">${ic('repeat', 12)}По очереди</button><button data-v="random">${ic('shuffle', 12)}Случайно</button><button data-v="off">Без</button></div></div></div>
    <div class="grid2">
      <div class="field"><label>Заголовок на видео <span class="muted">(в размытой зоне)</span></label><select class="inp" id="slttl">
        <option value="clip">Тема фрагмента — ИИ опишет, что происходит</option><option value="video">Название видео</option><option value="off">Без заголовка</option></select></div>
      <div class="field"><label>Видеокарта</label><select class="inp" id="slenc">${encOptions(S.settings.encoder)}</select></div></div>
    <label class="tg"><span class="sw"><input type="checkbox" id="slsubs"><i></i></span>Субтитры-караоке <span class="sub">распознает речь, дольше</span></label>
    ${accs.length ? `<div class="field"><label>Раскидать по TikTok-аккаунтам <span class="muted">— разные части на разные аккаунты</span></label><div class="row wrap" style="gap:5px" id="slacc">
      ${accs.map(a => `<button class="btn sm" data-a="${a.id}"><span class="ava" style="width:14px;height:14px;font-size:8px;background:${esc(a.color)}">${esc((a.name || '?')[0])}</span>${esc(a.name)}</button>`).join('')}</div></div>`
      : `<p class="hint">${ic('users', 12)} Добавьте TikTok-аккаунты в разделе «TikTok», чтобы клипы сразу раскладывались по ним с расписанием.</p>`}
    </div>`,
    onOk: async () => {
      if (!proj && !st.file) { toast('err', 'Сначала выберите видео'); return false; }
      const o = opts();
      const r = await api.slice(proj ? proj.id : st.file, {
        ...o, render: true, transcribe: st.subs,
        render_opts: { layout: { ...L0, mode: st.layout, cam_auto: st.layout === 'split' ? (L0.cam_auto ?? true) : L0.cam_auto }, subs: st.subs, ads: st.ads, rotate: st.rotate, accounts: [...st.accounts],
          encoder: $('#slenc', bg).value, title_overlay: { enabled: $('#slttl', bg).value !== 'off', source: $('#slttl', bg).value === 'off' ? 'clip' : $('#slttl', bg).value } },
      });
      toast('ok', 'Нарезка запущена — прогресс в **Задачах**');
      pollJobs();
      go('jobs');
    },
  });
  $('.modal', bg).classList.add('lg');
  const opts = () => {
    const base = { skip_start: parseT($('#slss', bg).value) || 0, skip_end: parseT($('#slse', bg).value) || 0, max_clips: +$('#slmx', bg).value || 0, snap: $('#slsnap', bg).checked, seed: 7 };
    if (st.mode === 'm1') return { ...base, mode: 'fixed', length: 60 };
    if (st.mode === 'm2') return { ...base, mode: 'fixed', length: 120 };
    if (st.mode === 'rnd') return { ...base, mode: 'random', min: 60, max: 120 };
    const a = Math.max(10, +$('#slmin', bg).value || 60), b = Math.max(a, +$('#slmax', bg).value || a);
    return a === b ? { ...base, mode: 'fixed', length: a } : { ...base, mode: 'random', min: a, max: b };
  };
  const plan = debounce(async () => {
    const el = $('#splan', bg); if (!el) return;
    if (!st.dur) { el.innerHTML = ''; $('#slcnt', bg).textContent = 'выберите видео'; return; }
    const parts = await api.slice_preview(st.dur, { ...opts(), snap: false });
    el.innerHTML = parts.map((p, i) => `<i style="flex:${p.end - p.start}" title="${esc(p.title)} · ${fmtT(p.start)}–${fmtT(p.end)}">${parts.length < 40 ? i + 1 : ''}</i>`).join('');
    const avg = parts.length ? parts.reduce((a, p) => a + p.end - p.start, 0) / parts.length : 0;
    $('#slcnt', bg).textContent = `${parts.length} частей · в среднем ${fmtDur(avg)}`;
  }, 150);
  const setMode = m => { st.mode = m; $$('.mode', bg).forEach(x => x.classList.toggle('on', x.dataset.m === m)); $('#slown', bg).classList.toggle('hidden', m !== 'own'); plan(); };
  $$('.mode', bg).forEach(x => x.onclick = () => setMode(x.dataset.m));
  setMode('m1');
  ['#slmin', '#slmax', '#slss', '#slse', '#slmx'].forEach(id => $(id, bg).oninput = plan);
  $('#sllay', bg).onchange = e => st.layout = e.target.value;
  $('#slsubs', bg).onchange = e => st.subs = e.target.checked;
  $$('#slads button', bg).forEach(b => b.onclick = () => { $$('#slads button', bg).forEach(q => q.classList.toggle('on', q === b)); st.ads = b.dataset.v !== 'off'; st.rotate = b.dataset.v === 'off' ? 'rotate' : b.dataset.v; });
  $$('#slacc [data-a]', bg).forEach(b => b.onclick = () => { st.accounts.has(b.dataset.a) ? st.accounts.delete(b.dataset.a) : st.accounts.add(b.dataset.a); b.classList.toggle('on'); });
  if ($('#slf', bg)) $('#slf', bg).onclick = async () => {
    const f = await api.pick_files('video', false);
    if (!f[0]) return;
    st.file = f[0];
    const info = await api.probe(f[0]);
    st.dur = info.duration;
    $('#slfn', bg).textContent = f[0].split(/[\\/]/).pop();
    $('#slfd', bg).textContent = `${fmtT(info.duration)} · ${info.width}×${info.height} · ${Math.round(info.fps)} fps`;
    plan();
  };
}

/* ------------------------------------------------------------------ TikTok: accounts + schedule */
const TPL = [
  ['none', 'Без', ''],
  ['banner_top', 'Плашка сверху', '<i style="top:0;height:18%;background:#e5e5e5"></i>'],
  ['banner_bottom', 'Плашка снизу', '<i style="bottom:0;height:18%;background:#e5e5e5"></i>'],
  ['divider', 'Тонкая линия', '<i style="top:33%;height:1.5px;background:#fff"></i><i style="top:66%;height:1.5px;background:#fff"></i>'],
  ['frame', 'Рамка', '<i style="inset:0;border:2px solid #fff;border-radius:5px"></i>'],
];
const ACC_COLORS = ['#FFFFFF', '#3B82F6', '#3FCF8E', '#F5A524', '#F2555A', '#A78BFA', '#22D3EE'];
const saveAccs = debounce(async () => {
  const r = await API.accounts_save(S.accounts);
  (r || []).forEach(x => { const a = S.accounts.find(y => y.id === x.id); if (a) a.banner_url = x.banner_url; });
}, 400);
let TT = { tab: 'accounts', sel: null, lib: [], filter: 'all', raf: 0, bannerImg: null, bannerFor: '' };
async function pageTikTok(m) {
  S.accounts = await api.accounts_list();
  if (!TT.sel || !S.accounts.find(a => a.id === TT.sel)) TT.sel = S.accounts[0]?.id || null;
  m.innerHTML = `<div class="page"><div class="pwrap"><div class="ph"><div><h1>TikTok</h1><p>Аккаунты с собственным оформлением и расписание публикаций. Разные клипы идут на разные аккаунты.</p></div><div class="grow"></div>
    <div class="seg" id="tttabs"><button data-t="accounts">${ic('users', 13)}Аккаунты</button><button data-t="queue">${ic('calendar', 13)}Расписание</button></div></div>
    <div id="ttb"></div></div></div>`;
  $$('#tttabs button').forEach(b => { b.classList.toggle('on', b.dataset.t === TT.tab); b.onclick = () => { TT.tab = b.dataset.t; pageTikTok(m); }; });
  if (TT.tab === 'accounts') drawAccounts(); else drawQueue();
}
function drawAccounts() {
  clearTimeout(TT.raf);
  const el = $('#ttb');
  el.innerHTML = `<div class="accs"><div><div id="acl"></div><button class="btn" style="width:100%" id="accadd">${ic('plus', 15)}Добавить аккаунт</button>
    <p class="hint" style="margin-top:12px">fClipo не входит в TikTok за вас. Клипы складываются в папки аккаунтов вместе с подписью (.txt) и временем публикации, а заливаете вы сами.</p></div>
    <div id="ace"></div></div>`;
  $('#accadd').onclick = () => {
    const n = S.accounts.length;
    const a = { id: uid(), name: `Аккаунт ${n + 1}`, handle: '', color: ACC_COLORS[n % ACC_COLORS.length], enabled: true, template: 'none', banner_file: '', banner_scale: 1, banner_margin: 0,
      divider: true, divider_color: '#FFFFFF', divider_px: 4, caption: '{title}\n\n#стрим #twitch #клипы #fyp', times: ['12:00', '16:00', '20:00'] };
    S.accounts.push(a); TT.sel = a.id; saveAccs(); drawAccounts();
  };
  const acl = $('#acl');
  acl.innerHTML = S.accounts.length ? S.accounts.map(a => `<div class="acc ${a.id === TT.sel ? 'on' : ''}" data-id="${a.id}"><span class="ava" style="background:${esc(a.color)}">${esc((a.name || '?')[0].toUpperCase())}</span>
    <div style="flex:1;min-width:0"><b style="font-weight:500">${esc(a.name)}</b><div class="hint">${a.handle ? '@' + esc(a.handle) : 'без ника'} · ${esc((TPL.find(t => t[0] === a.template) || TPL[0])[1])}</div></div>
    <label class="sw" onclick="event.stopPropagation()"><input type="checkbox" data-en="${a.id}" ${a.enabled !== false ? 'checked' : ''}><i></i></label></div>`).join('')
    : `<div class="hint" style="padding:4px 2px 12px">Аккаунтов пока нет.</div>`;
  acl.onclick = e => { const it = e.target.closest('.acc'); if (it) { TT.sel = it.dataset.id; drawAccounts(); } };
  $$('[data-en]', acl).forEach(x => x.onchange = () => { S.accounts.find(a => a.id === x.dataset.en).enabled = x.checked; saveAccs(); });
  drawAccEditor();
}
async function drawAccEditor() {
  const el = $('#ace'), a = S.accounts.find(x => x.id === TT.sel);
  if (!a) { el.innerHTML = `<div class="empty"><div class="art">${ic('users', 26)}</div><b>Добавьте первый аккаунт</b>У каждого — свой шаблон оформления, подписи и время публикаций</div>`; return; }
  TT.lib = await api.library_list();
  const imgs = TT.lib.filter(x => /\.(png|jpe?g|webp|gif)$/i.test(x.name));
  el.innerHTML = `<div class="adedit"><div class="adstage"><div class="phone"><canvas id="acv" width="540" height="960"></canvas></div><span class="hint">Так будет выглядеть оформление клипа</span></div>
    <div class="stack">
      <div class="card"><div class="grid2"><div class="field"><label>Название</label><input class="inp" id="aname" value="${esc(a.name)}"></div>
        <div class="field"><label>Ник в TikTok</label><input class="inp" id="ahandle" placeholder="без @" value="${esc(a.handle)}"></div></div>
        <div class="row" style="margin-top:12px"><span class="lbl">Цвет</span>${ACC_COLORS.map(c => `<button class="ava" data-c="${c}" style="width:22px;height:22px;border:${a.color === c ? '2px solid #fff' : '2px solid transparent'};background:${c};cursor:pointer;box-shadow:0 0 0 1px #000 inset"></button>`).join('')}
        <div style="flex:1"></div><button class="btn sm danger" id="adelacc">${ic('trash', 13)}Удалить</button></div></div>
      <div class="card"><h3>${ic('layers', 15)}Шаблон оформления</h3><div class="desc">Ваш фирменный стиль для этого аккаунта</div>
        <div class="tpls">${TPL.map(t => `<div class="tpl ${a.template === t[0] ? 'on' : ''}" data-t="${t[0]}"><span class="ph9">${t[2]}</span>${t[1]}</div>`).join('')}</div>
        <div class="stack" style="margin-top:14px">
        ${a.template.startsWith('banner') ? `<div class="field"><label>Картинка плашки (PNG)</label>
          <div class="lib" id="alib"><div class="it dz" id="adz" style="padding:0;display:grid;place-items:center" title="Перетащите PNG или нажмите">${ic('upload', 18)}</div>
          ${imgs.map(x => `<div class="it ${a.banner_file === x.path ? 'on' : ''}" data-p="${esc(x.path)}"><img src="${x.url}"><button class="btn sm icon ghost x" data-del="${esc(x.path)}">${ic('x', 12)}</button></div>`).join('')}</div></div>
          <div class="grid2"><div class="field"><div class="lbl">Ширина<span class="v">${Math.round(a.banner_scale * 100)}%</span></div><input type="range" data-k="banner_scale" min="0.3" max="1" step="0.01" value="${a.banner_scale}"></div>
          <div class="field"><div class="lbl">Отступ от края<span class="v">${Math.round(a.banner_margin * 100)}%</span></div><input type="range" data-k="banner_margin" min="0" max="0.2" step="0.005" value="${a.banner_margin}"></div></div>
          <label class="tg"><span class="sw"><input type="checkbox" id="adiv" ${a.divider ? 'checked' : ''}><i></i></span>Плюс тонкая линия по краю видео</label>` : ''}
        ${a.template !== 'none' && (a.template === 'divider' || a.template === 'frame' || a.divider) ? `<div class="row"><div class="field"><label>Цвет линии</label><input type="color" id="adc" value="${a.divider_color}"></div>
          <div class="field" style="flex:1"><div class="lbl">Толщина<span class="v">${a.divider_px} px</span></div><input type="range" data-k="divider_px" min="1" max="16" step="1" value="${a.divider_px}"></div></div>` : ''}
        </div></div>
      <div class="card"><h3>${ic('type', 15)}Подпись и расписание</h3><div class="desc"><span class="kbd">{title}</span> — заголовок клипа, <span class="kbd">{n}</span> — номер</div><div class="stack">
        <textarea class="inp" id="acap" rows="4">${esc(a.caption)}</textarea>
        <div class="field"><label>Время публикаций каждый день</label><input class="inp mono" id="atimes" value="${esc((a.times || []).join(', '))}" placeholder="12:00, 16:00, 20:00">
        <span class="hint">Следующий клип получит ближайшее свободное время. Файлы: <span class="kbd">Видео\\fClipo\\TikTok\\${esc(a.name)}</span></span></div></div></div>
    </div></div>`;
  const ch = (redraw = false) => { saveAccs(); if (redraw) drawAccounts(); };
  $('#aname').oninput = e => { a.name = e.target.value; ch(); $('.acc.on b').textContent = a.name; };
  $('#ahandle').oninput = e => { a.handle = e.target.value.replace(/^@/, '').trim(); ch(); };
  $$('[data-c]', el).forEach(b => b.onclick = () => { a.color = b.dataset.c; ch(true); });
  $('#adelacc').onclick = async () => { if (await confirmBox('Удалить аккаунт?', a.name)) { S.accounts = S.accounts.filter(x => x !== a); TT.sel = S.accounts[0]?.id; ch(true); } };
  $$('.tpl', el).forEach(t => t.onclick = () => { a.template = t.dataset.t; if (t.dataset.t === 'divider') a.divider = true; ch(true); });
  $$('#alib [data-p]', el).forEach(it => it.onclick = e => { if (e.target.closest('[data-del]')) return; a.banner_file = it.dataset.p; ch(true); });
  $$('#alib [data-del]', el).forEach(b => b.onclick = async e => { e.stopPropagation(); await api.library_delete(b.dataset.del); if (a.banner_file === b.dataset.del) a.banner_file = ''; ch(true); });
  const onImgs = list => { if (list.length) { a.banner_file = list[0].path; ch(true); } };
  if ($('#adz')) { $('#adz').onclick = () => filePicker('image/*', onImgs); bindDrop($('#adz'), onImgs); bindDrop($('#alib'), onImgs); }
  if ($('#adiv')) $('#adiv').onchange = e => { a.divider = e.target.checked; ch(true); };
  if ($('#adc')) $('#adc').oninput = e => { a.divider_color = e.target.value; ch(); };
  $$('input[type=range][data-k]', el).forEach(r => {
    const upd = () => r.style.setProperty('--p', (r.value - r.min) / (r.max - r.min) * 100 + '%'); upd();
    r.oninput = () => { a[r.dataset.k] = +r.value; r.parentElement.querySelector('.v').textContent = r.dataset.k === 'divider_px' ? r.value + ' px' : Math.round(r.value * 100) + '%'; upd(); ch(); };
  });
  $('#acap').oninput = e => { a.caption = e.target.value; ch(); };
  $('#atimes').onchange = e => { a.times = e.target.value.split(/[,;\s]+/).filter(x => /^\d{1,2}:\d{2}$/.test(x)); e.target.value = a.times.join(', '); ch(); };
  accPreviewLoop(a);
}
function accPreviewLoop(a) {
  clearTimeout(TT.raf);
  const cv = $('#acv'); if (!cv) return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const tick = now => {
    if (!$('#acv') || S.accounts.find(x => x.id === TT.sel) !== a) return;
    TT.drawn = now;
    const url = (TT.lib.find(x => x.path === a.banner_file) || {}).url || a.banner_url || '';
    if (TT.bannerFor !== url) { TT.bannerFor = url; TT.bannerImg = null; if (url) { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => TT.bannerImg = im; im.src = url; } }
    // fake blurred-layout clip
    g.fillStyle = '#151515'; g.fillRect(0, 0, W, H);
    const vh = W * 9 / 16, vy = (H - vh) / 2;
    const gr = g.createLinearGradient(0, vy, W, vy + vh); gr.addColorStop(0, '#3a3a3a'); gr.addColorStop(1, '#1f1f1f');
    g.fillStyle = gr; g.fillRect(0, vy, W, vh);
    g.fillStyle = 'rgba(255,255,255,.08)'; const t = now / 1000;
    for (let i = 0; i < 5; i++) { g.beginPath(); g.arc((i * 140 + t * 30) % (W + 80) - 40, vy + 40 + (i * 53) % (vh - 80), 26, 0, 7); g.fill(); }
    g.fillStyle = 'rgba(255,255,255,.25)'; g.font = '600 24px Inter'; g.textAlign = 'center'; g.fillText('ВИДЕО', W / 2, vy + vh / 2 + 8);
    g.font = '800 30px Montserrat'; g.fillStyle = '#fff'; g.fillText('СУБТИТРЫ ЗДЕСЬ', W / 2, H * 0.72); g.textAlign = 'start';
    const col = a.divider_color || '#fff', px = Math.max(1, a.divider_px / 2);
    if (a.template === 'divider' || (a.template.startsWith('banner') && a.divider)) { g.fillStyle = col; g.fillRect(0, vy - px / 2, W, px); g.fillRect(0, vy + vh - px / 2, W, px); }
    if (a.template === 'frame') { g.strokeStyle = col; g.lineWidth = px * 3; g.strokeRect(px * 1.5, px * 1.5, W - px * 3, H - px * 3); }
    if (a.template.startsWith('banner')) {
      const bw = W * (a.banner_scale || 1), m = H * (a.banner_margin || 0);
      if (TT.bannerImg) {
        const bh = bw * TT.bannerImg.naturalHeight / TT.bannerImg.naturalWidth;
        g.drawImage(TT.bannerImg, (W - bw) / 2, a.template === 'banner_top' ? m : H - bh - m, bw, bh);
      } else {
        const bh = 90; const y = a.template === 'banner_top' ? m : H - bh - m;
        g.setLineDash([8, 6]); g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 2; g.strokeRect((W - bw) / 2 + 8, y + 8, bw - 16, bh - 16); g.setLineDash([]);
        g.fillStyle = 'rgba(255,255,255,.5)'; g.font = '500 20px Inter'; g.textAlign = 'center'; g.fillText('Ваш PNG', W / 2, y + bh / 2 + 7); g.textAlign = 'start';
      }
    }
    TT.raf = setTimeout(() => tick(performance.now()), 40);
  };
  TT.raf = setTimeout(() => tick(performance.now()), 0);
}
async function drawQueue() {
  clearTimeout(TT.raf);
  const el = $('#ttb');
  const q = await api.publish_list();
  const accs = Object.fromEntries((S.accounts || []).map(a => [a.id, a]));
  const list = q.filter(e => TT.filter === 'all' || e.account_id === TT.filter);
  const days = {};
  list.forEach(e => (days[e.when.slice(0, 10)] = days[e.when.slice(0, 10)] || []).push(e));
  const dayName = d => { const dt = new Date(d + 'T00:00'); const t = new Date(); t.setHours(0, 0, 0, 0); const diff = Math.round((dt - t) / 864e5);
    return (diff === 0 ? 'Сегодня' : diff === 1 ? 'Завтра' : diff === -1 ? 'Вчера' : '') + ' ' + dt.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }); };
  const planned = q.filter(e => e.status === 'planned').length;
  el.innerHTML = `<div class="row" style="margin-bottom:14px"><div class="seg" id="qf"><button data-f="all">Все</button>${(S.accounts || []).map(a => `<button data-f="${a.id}">${esc(a.name)}</button>`).join('')}</div>
    <div style="flex:1"></div><span class="hint">${planned} к публикации</span><button class="btn sm" id="qclr">Убрать опубликованные</button></div>
    <div class="card" style="padding:4px 6px">${list.length ? Object.keys(days).sort().map(d => `<div class="qday">${dayName(d)}</div>` + days[d].map(e => {
      const a = accs[e.account_id] || { name: '?', color: '#555' };
      return `<div class="qrow ${e.status}" data-id="${e.id}">${e.url ? `<video src="${e.url}" muted preload="metadata" onmouseenter="this.play()" onmouseleave="this.pause()"></video>` : `<div class="ava" style="background:#222;color:#666">?</div>`}
        <div style="min-width:0"><b style="font-weight:500;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(e.title)}</b>
        <div class="hint" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(e.caption.split('\n').join(' '))}</div></div>
        <div class="row" style="gap:7px"><span class="ava" style="width:20px;height:20px;font-size:10px;background:${esc(a.color)}">${esc((a.name || '?')[0])}</span><span>${esc(a.name)}</span><span class="kbd">${e.when.slice(11, 16)}</span></div>
        <div class="row" style="gap:4px"><button class="btn sm" data-copy="${e.id}" title="Скопировать подпись">${ic('copy', 13)}</button>
          <button class="btn sm" data-rev="${esc(e.file)}" title="Показать файл">${ic('folder', 13)}</button>
          ${e.status === 'posted' ? `<span class="chip ok">${ic('check', 11)}опубликовано</span>` : `<button class="btn sm" data-done="${e.id}">${ic('check', 13)}Опубликовал</button>`}</div></div>`;
    }).join('')).join('') : `<div class="empty"><div class="art">${ic('calendar', 26)}</div><b>Расписание пустое</b>Выберите аккаунты при нарезке или рендере, и клипы появятся здесь со временем публикации</div>`}</div>`;
  $$('#qf button').forEach(b => { b.classList.toggle('on', b.dataset.f === TT.filter); b.onclick = () => { TT.filter = b.dataset.f; drawQueue(); }; });
  $('#qclr').onclick = async () => { await api.publish_clear('posted'); drawQueue(); };
  el.onclick = async e => {
    const c = e.target.closest('[data-copy]');
    if (c) { const it = q.find(x => x.id === c.dataset.copy); copyText(it.caption); toast('ok', 'Подпись скопирована'); }
    const r = e.target.closest('[data-rev]'); if (r) api.reveal(r.dataset.rev);
    const d = e.target.closest('[data-done]'); if (d) { await api.publish_mark(d.dataset.done, 'posted'); drawQueue(); }
  };
}
function copyText(t) {
  try { navigator.clipboard.writeText(t); } catch (e) { }
  const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) { } ta.remove();
}

/* ------------------------------------------------------------------ tutorial */
const TOUR = [
  ['[data-tour=slice]', 'Нарезка видео', 'Главная кнопка. Выберите видео и длину частей: по 1 мин, по 2 мин или случайно от 1 до 2 мин. fClipo режет в паузах, чтобы не обрывать фразы, ставит баннеры и рендерит всё сам.', 'projects'],
  ['#h_best', 'Лучшие моменты', 'Ищет яркие моменты: всплески громкости, активность чата, эмоциональную речь. С подключённой нейросетью она сама выбирает лучшие куски и придумывает заголовки.', 'projects'],
  ['a[data-go=download]', 'Загрузка по ссылке', 'Вставьте ссылки на VOD с Twitch, YouTube или Kick. Чат скачивается вместе с видео и помогает находить хайлайты.'],
  ['a[data-go=ads]', 'Реклама и баннеры', 'Перетащите свои PNG. Для каждого баннера задаётся: когда появиться, сколько висеть, как часто повторять. Пипетка убирает зелёный или любой другой фон. Баннеры «в ротации» чередуются: в каждом клипе свой.'],
  ['a[data-go=tiktok]', 'TikTok-аккаунты', 'Заведите несколько аккаунтов. У каждого своё оформление (плашка сверху или снизу, тонкая линия, рамка), подпись и время публикаций. Разные клипы раскладываются по разным аккаунтам.'],
  ['a[data-go=jobs]', 'Задачи', 'Здесь видно, как идут загрузка, анализ и рендер: прогресс, оставшееся время и кнопка «Открыть» у готового клипа.'],
  ['a[data-go=settings]', 'Настройки', 'Видеокарта для рендера, распознавание речи, папка для клипов и нейросеть: выберите провайдера, впишите модель и вставьте API-ключ.'],
  ['#fab', 'Помощник', 'Если что-то не получается, спросите здесь. Помощник знает приложение и видит лог ошибок.'],
];
function startTour(force) {
  if (document.querySelector('.tour-mask')) return;
  const finish = () => { localStorage.setItem('fc_tour_done', '1'); $$('.tour-mask,.tour-hole,.tour-tip').forEach(x => x.remove()); };
  const run = () => {
    if (S.page !== 'projects') go('projects');
    const mask = document.createElement('div'); mask.className = 'tour-mask';
    const hole = document.createElement('div'); hole.className = 'tour-hole';
    const tip = document.createElement('div'); tip.className = 'tour-tip';
    document.body.append(mask, hole, tip);
    let i = 0;
    const show = () => {
      const [sel, title, text, page] = TOUR[i];
      if (page && S.page !== page) go(page);
      setTimeout(() => {
        const t = $(sel);
        if (!t) { i++; return i < TOUR.length ? show() : finish(); }
        const r = t.getBoundingClientRect(), p = 6;
        Object.assign(hole.style, { left: r.left - p + 'px', top: r.top - p + 'px', width: r.width + p * 2 + 'px', height: r.height + p * 2 + 'px' });
        tip.innerHTML = `<div class="n"><span>Шаг ${i + 1} из ${TOUR.length}</span><a style="cursor:pointer" id="tskip">Пропустить</a></div><b>${title}</b><p>${text}</p>
          <div class="f"><div class="tour-dots">${TOUR.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')}</div>
          ${i ? '<button class="btn sm ghost" id="tprev">Назад</button>' : ''}<button class="btn sm pri" id="tnext">${i === TOUR.length - 1 ? 'Готово' : 'Далее'}</button></div>`;
        const tw = 330, th = tip.offsetHeight || 190;
        let x = r.right + 16, y = r.top;
        if (x + tw > innerWidth - 10) { x = r.left - tw - 16; }
        if (x < 10) { x = Math.min(innerWidth - tw - 10, Math.max(10, r.left)); y = r.bottom + 14; }
        if (y + th > innerHeight - 10) y = Math.max(10, (y === r.bottom + 14 ? r.top - th - 14 : innerHeight - th - 10));
        Object.assign(tip.style, { left: x + 'px', top: y + 'px' });
        $('#tnext').onclick = () => { i++; i < TOUR.length ? show() : finish(); };
        if ($('#tprev')) $('#tprev').onclick = () => { i--; show(); };
        $('#tskip').onclick = finish;
      }, page && S.page !== page ? 300 : 30);
    };
    show();
  };
  if (force) return run();
  const bg = modal({ title: '', ok: 'Показать, как пользоваться', cancel: 'Пропустить', body: `<div class="welcome"><img src="logo.png"><h2>Добро пожаловать в fClipo</h2>
    <p>Превращает стримы в вертикальные клипы для TikTok, Shorts и Reels</p>
    <div class="steps3"><div><span class="k">1</span><b>Добавьте видео</b>файл или ссылку на VOD</div><div><span class="k">2</span><b>Нарежьте</b>по 1–2 мин или лучшие моменты</div>
    <div><span class="k">3</span><b>Публикуйте</b>по аккаунтам и расписанию</div></div></div>`, onOk: () => setTimeout(run, 50) });
  $('.mh', bg).remove();
  $('[data-x]', bg).addEventListener('click', finish);
}

/* ------------------------------------------------------------------ boot */
async function boot() {
  S.boot = await API.bootstrap();
  document.body.classList.toggle('native', !S.boot.frameless); // normal Windows frame: no custom title bar
  S.settings = S.boot.settings;
  if (!S.settings.ui) { S.settings.ui = {}; S.settings.ui_theme = 'modern'; API.save_settings(S.settings).catch(() => { }); } // v1.4: new modern default
  if (S.settings.ui_theme && S.settings.ui_theme !== currentTheme()) applyTheme(S.settings.ui_theme, false);
  applyDesign(S.settings.ui, false);
  S.projects = S.boot.projects;
  S.accounts = S.boot.accounts || [];
  S.ads = S.ads || S.boot.ads || [];
  renderNav(); renderSys(); initChat(); initTitlebar();
  loadFonts();
  go('projects');
  if (!localStorage.getItem('fc_tour_done')) setTimeout(() => startTour(false), 700);
  pollJobs();
  if (!S.boot.ffmpeg) toast('err', 'FFmpeg не найден — укажите путь в **Настройках**', 8000);
  setTimeout(async () => { try { const r = await API.gpus(); S.gpus = r.gpus || []; S.boot.encoders = r.encoders; S.boot.cuda = r.cuda; S.encReason = r.reasons || {}; renderSys();
      if (S.encReason.nvenc && !localStorage.getItem('fc_nvwarn')) { toast('info', S.encReason.nvenc + '. Сейчас рендер идёт на процессоре (медленнее). Обновите драйвер с nvidia.com — рендер станет в несколько раз быстрее.', 12000); localStorage.setItem('fc_nvwarn', '1'); } if (S.page === 'settings') go('settings'); } catch (e) { } }, 1500);
}
function start(a) { if (API) return; API = a; boot(); }
window.addEventListener('pywebviewready', () => start(window.pywebview.api));
if (window.pywebview && window.pywebview.api) start(window.pywebview.api);
setTimeout(() => { if (!API && window.__mockApi) start(window.__mockApi); }, 600);
window.addEventListener('resize', debounce(() => { if (E) { drawTimeline(); drawRects(); } }, 100));
