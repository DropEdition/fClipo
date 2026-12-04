/* Dev-only mock of the Python API: active only when index.html is opened with ?mock */
(function () {
  if (location.search.includes('dev')) {   // real Python backend via tools/devserver.py
    window.__mockApi = new Proxy({}, { get: (_, k) => async (...args) => {
      const r = await fetch('/api/' + k, { method: 'POST', body: JSON.stringify(args) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error); return j.result;
    } });
    return;
  }
  if (!location.search.includes('mock')) return;
  const M = '_mock/';
  const settings = {
    output_dir: 'C:\\Users\\AreX\\Videos\\fClipo', ffmpeg_path: '', encoder: 'auto', quality: 'high', whisper_engine: 'local', whisper_model: 'small',
    whisper_device: 'auto', language: 'ru',
    ai: { provider: 'openai', base_url: '', api_key: 'sk-demo', model: 'gpt-4.1-mini', vision: false, stt_model: 'whisper-1' },
    download: { threads: 3, fragments: 8, proxy: '', quality: '1080', chat: true },
    highlights: { mode: 'auto', count: 10, min_len: 20, max_len: 60, use_audio: true, use_chat: true, use_speech: true, use_scenes: false },
    subtitles: { enabled: true, font: 'Montserrat', size: 74, color: '#FFFFFF', highlight: '#FFD43B', outline: '#000000', outline_w: 5, shadow: 2, words: 3, uppercase: true, position: 0.72, pop: true },
    layout: { mode: 'blur', game: { x: 0, y: 0, w: 1, h: 1 }, cam: { x: 0, y: .62, w: .27, h: .38 }, split_ratio: .62 },
  };
  const curve = Array.from({ length: 600 }, (_, i) => Math.max(0, Math.sin(i / 17) * 1.2 + Math.sin(i / 5.3) * .6 + (i % 97 < 6 ? 4 : 0) + Math.random() * .8));
  const moments = [
    ['Клатч 1 против 4 — чат взорвался', 9.4, 'Резкий всплеск громкости и сотни сообщений в чате, законченная история за 40 секунд.'],
    ['«Я ЖЕ ГОВОРИЛ!» — лучшая реакция стрима', 8.7, 'Эмоциональная фраза-крючок в первые 2 секунды.'],
    ['Донат, который всё изменил', 7.9, 'Неожиданный поворот, смех.'],
    ['Как поднять ранг за неделю — 3 совета', 6.8, 'Полезный контент, хорошо держит досмотр.'],
    ['Баг с физикой', 5.6, ''],
  ].map((m, i) => ({ id: 'm' + i, title: m[0], score: m[1], reason: m[2], start: 4 + i * 6, end: 4 + i * 6 + 9, source: 'ai' }));
  const projects = [
    { id: 'p1', name: 'Стрим 24.11 — ранкед до утра', info: { duration: 40, width: 1920, height: 1080, fps: 60 }, thumb_url: M + 'th1.jpg', status: 'analyzed', n_moments: 12, n_clips: 4, updated: 3 },
    { id: 'p2', name: 'Kick VOD — турнир финал', info: { duration: 15840, width: 1920, height: 1080, fps: 30 }, thumb_url: M + 'th2.jpg', status: 'new', n_moments: 0, n_clips: 0, updated: 2 },
    { id: 'p3', name: 'Just Chatting — ответы на вопросы', info: { duration: 7420, width: 2560, height: 1440, fps: 60 }, thumb_url: M + 'th3.jpg', status: 'analyzed', n_moments: 8, n_clips: 8, updated: 1 },
  ];
  let ads = [
    { id: 'a1', rotate: true, name: 'Промо Telegram', file: 'C:\\ads\\tg.mp4', file_url: M + 'ad.mp4', enabled: true, mode: 'overlay', start: 15, duration: 4, repeat: true, interval: 60, max_count: 0, whole: false, x: .5, y: .17, scale: .62, opacity: 1, fade_in: .3, fade_out: .3, key: { enabled: true, color: '#00FF00', similarity: .3, blend: .1, despill: true }, audio: true, volume: 1, duck: .35 },
    { id: 'a2', name: 'Логотип канала', file: 'C:\\ads\\logo.png', file_url: M + 'ad.png', enabled: true, mode: 'overlay', whole: true, start: 0, duration: 5, repeat: false, interval: 60, max_count: 0, x: .84, y: .06, scale: .26, opacity: .9, fade_in: 0, fade_out: 0, key: { enabled: true, color: '#00FF00', similarity: .2, blend: .05, despill: false } },
    { id: 'a3', name: 'Аутро — подпишись', file: 'C:\\ads\\outro.mp4', file_url: M + 'promo.mp4', enabled: false, mode: 'insert', anchor: 'end', start: 0, repeat: false, interval: 60, fit: 'blur', key: { enabled: false, color: '#00FF00', similarity: .3, blend: .1 } },
  ];
  const jobs = [
    { id: 'j1', kind: 'render', title: 'Рендер · Клатч 1 против 4 — чат взорвался', status: 'running', progress: .63, message: 'Рендер', eta: 14, project_id: 'p1', meta: { clip_id: 'm0' } },
    { id: 'j2', kind: 'download', title: 'https://www.twitch.tv/videos/2301984512', status: 'running', progress: .31, message: '24.6 МБ/с', eta: 210, meta: {} },
    { id: 'j3', kind: 'analyze', title: 'Поиск моментов · Just Chatting', status: 'done', progress: 1, message: 'Готово', project_id: 'p3', meta: {} },
    { id: 'j4', kind: 'render', title: 'Рендер · Баг с физикой', status: 'error', progress: .1, message: 'Ошибка', error: 'h264_nvenc: OpenEncodeSessionEx failed: unsupported device (2)\nПовтор на CPU…', meta: {} },
  ];
  const providers = {
    openai: { name: 'OpenAI', base: 'https://api.openai.com/v1', models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'], stt: 'whisper-1' },
    anthropic: { name: 'Anthropic (Claude)', base: '', models: ['claude-sonnet-5-5', 'claude-haiku-5-5'], stt: '' },
    gemini: { name: 'Google Gemini', base: '', models: ['gemini-2.5-flash'], stt: '' }, openrouter: { name: 'OpenRouter', models: [] },
    groq: { name: 'Groq', models: [], stt: 'whisper-large-v3-turbo' }, deepseek: { name: 'DeepSeek', models: [] }, mistral: { name: 'Mistral', models: [] },
    xai: { name: 'xAI (Grok)', models: [] }, ollama: { name: 'Ollama (локально)', models: [], nokey: true }, lmstudio: { name: 'LM Studio (локально)', models: [], nokey: true },
    custom: { name: 'Свой (OpenAI-совместимый)', models: [] },
  };
  let accounts = [
    { id: 'ac1', name: 'Main', handle: 'arex.clips', color: '#FFFFFF', enabled: true, template: 'banner_top', banner_file: 'C:\\lib\\banner.png', banner_url: M + 'banner.png', banner_scale: 1, banner_margin: 0, divider: true, divider_color: '#FFFFFF', divider_px: 4, caption: '{title}\n\n#стрим #twitch #fyp', times: ['12:00', '16:00', '20:00'] },
    { id: 'ac2', name: 'Moments', handle: 'arex.moments', color: '#3B82F6', enabled: true, template: 'divider', banner_file: '', banner_scale: 1, banner_margin: 0, divider: true, divider_color: '#3B82F6', divider_px: 3, caption: '{title} #shorts', times: ['14:00', '21:00'] },
    { id: 'ac3', name: 'Best of', handle: '', color: '#3FCF8E', enabled: false, template: 'frame', banner_file: '', banner_scale: 1, banner_margin: 0, divider: true, divider_color: '#FFFFFF', divider_px: 4, caption: '{title}', times: ['18:00'] },
  ];
  const day = d => { const t = new Date(); t.setDate(t.getDate() + d); return t.toISOString().slice(0, 10); };
  const queue = [
    { id: 'q1', account_id: 'ac1', file: 'C:\\a.mp4', url: M + 'out.mp4', exists: true, title: 'Часть 1', caption: 'Часть 1\n\n#стрим #twitch #fyp', when: day(0) + 'T16:00', status: 'posted' },
    { id: 'q2', account_id: 'ac2', file: 'C:\\b.mp4', url: M + 'out.mp4', exists: true, title: 'Часть 2', caption: 'Часть 2 #shorts', when: day(0) + 'T21:00', status: 'planned' },
    { id: 'q3', account_id: 'ac1', file: 'C:\\c.mp4', url: M + 'out.mp4', exists: true, title: 'Часть 3', caption: 'Часть 3\n\n#стрим #twitch #fyp', when: day(1) + 'T12:00', status: 'planned' },
    { id: 'q4', account_id: 'ac2', file: 'C:\\d.mp4', url: M + 'out.mp4', exists: true, title: 'Часть 4', caption: 'Часть 4 #shorts', when: day(1) + 'T14:00', status: 'planned' },
  ];
  const lib = [{ path: 'C:\\lib\\banner.png', name: 'banner.png', url: M + 'banner.png' }, { path: 'C:\\lib\\ad.png', name: 'ad.png', url: M + 'ad.png' }];
  const words = 'Это просто невероятно ребята смотрите что сейчас будет я же говорил что мы затащим эту катку'.split(' ');
  window.__mockApi = {
    bootstrap: async () => ({ version: '1.2.0', settings, providers, ffmpeg: 'C:\\fClipo\\bin\\ffmpeg.exe', encoders: { nvenc: true, amf: false, qsv: true, cpu: true }, whisper: true, cuda: true, ytdlp: true, projects, ads, accounts, data_dir: 'C:\\Users\\AreX\\AppData\\Roaming\\fClipo' }),
    encoders: async () => ({ nvenc: true, amf: false, qsv: true, cpu: true }),
    list_projects: async () => projects,
    get_project: async id => ({ ...projects[0], source: 'x.mp4', source_url: M + 'src.mp4', moments, curve, engine: 'ai', has_transcript: true, chat: 'c.json',
      clips: [{ id: 'c1', title: 'Клатч 1 против 4', start: 4, end: 13, output: 'C:\\out\\a.mp4', output_url: M + 'out.mp4' }] }),
    words: async (pid, s, e) => words.map((w, i) => ({ w, s: i * 0.42, e: i * 0.42 + 0.38 })),
    save_project: async () => true, ads_list: async () => ads, ads_save: async a => (ads = a),
    jobs_list: async () => jobs, save_settings: async s => s, assistant: async () => ({ text: 'Откройте **Реклама**, включите **Удалить фон** и нажмите **Пипетка**.' }),
    accounts_list: async () => accounts, accounts_save: async a => (accounts = a), publish_list: async () => queue, publish_mark: async () => true,
    library_list: async () => lib, probe: async () => ({ duration: 9134, width: 1920, height: 1080, fps: 60 }),
    slice_preview: async (dur, o) => { const out = []; let t = 0, i = 0; while (t < dur - 5) { const L = o.mode === 'fixed' ? o.length : o.min + ((i * 37) % 61) / 60 * (o.max - o.min); out.push({ start: t, end: Math.min(dur, t + L), title: 'Часть ' + (i + 1) }); t += L; i++; } return out; },
    pick_files: async () => ['C:\\Videos\\stream_2611.mp4'],
    ai_test: () => ({ ok: true, reply: 'работает' }), logs: async () => ['12:00:01 INFO fClipo запущен'],
    url_info: async () => ({ ok: true, title: 'МАРАФОН | 24 часа в GTA | День 3', uploader: 'streamer', duration: 75067, thumbnail: M + 'th4.jpg', rates: { 1080: 8428, 720: 3200, 480: 1400 } }),
    autoclip_scan: async (url, o) => {
      const t = ['Самый громкий крик стрима', 'Чат не поверил своим глазам', 'Клатч 1 против 5', 'Донат на 10 000 и реакция', 'Баг, который сломал игру', 'Тиммейт предал в финале',
        'Смех до слёз', 'Неожиданный гость в войсе', 'Лучший момент турнира', 'Эпичный фейл с машиной', 'Танец победы', 'Ответ хейтеру'];
      const c = t.map((x, i) => ({ id: 'twitch:' + i, url: '#', title: x, duration: 18 + (i * 7) % 40, views: Math.round(90000 / (i + 1)), timestamp: Date.now() / 1000 - (i + 1) * 86400 * 3,
        thumbnail: M + 'th' + (i % 8 + 1) + '.jpg', site: 'twitch', done: i === 6, dups: i % 4 === 0 ? 2 : 0 }));
      return { ok: true, source: { kind: 'clips', site: 'twitch', channel: 'streamer' }, candidates: c, picked: c.filter((_, i) => [0, 1, 2, 4, 8].includes(i)).map(x => x.id).slice(0, o.count || 5), engine: 'ai', note: 'Найдено 31, без повторов 12' };
    },
    autoclip_run: async () => 'j9', autoclip_history_clear: async () => true,
    ytdlp_info: async () => ({ version: '2026.11.23', updated: false }), ytdlp_update: async () => ({ ok: true, updated: false, message: 'Уже последняя версия' }), ytdlp_reset: async () => true,
    detect_cam: async () => ({ ok: true, cam: { x: 0.7344, y: 0.6481, w: 0.2547, h: 0.3241 }, alts: [{ x: 0.02, y: 0.05, w: 0.24, h: 0.3 }] }),
    delete_projects: async (ids, project, clips, source) => ({ projects: project ? (ids || projects).length : 0, files: (clips ? 4 : 0) + (source ? (ids || projects).length : 0), freed_mb: 2350 }),
    face_ref_save: async () => ({ ok: true, path: 'C:\\face.png', url: M + 'th1.jpg' }),
    autoclip_pending: async () => window.__pend || (window.__pend = [
      { pid: 'p1', mid: 'm0', channel: 'streamer', name: 'Самый громкий крик стрима', thumb_url: M + 'th2.jpg', title: 'Крик на весь дом', title_text: '', start: 0, end: 21,
        subs: [{ s: 0.4, e: 2.6, text: 'ты это видел вообще' }, { s: 2.8, e: 5.1, text: 'я сейчас умру от смеха' }], layout: {} },
      { pid: 'p3', mid: 'm1', channel: 'streamer', name: 'Клатч 1 против 5', thumb_url: M + 'th3.jpg', title: 'Невозможный клатч', title_text: '', start: 0, end: 34, subs: [], layout: {} }]),
    autoclip_update: async () => true, autoclip_render: async keys => { const n = keys ? keys.length : (window.__pend || []).length; window.__pend = keys ? window.__pend.filter(p => !keys.some(k => k[0] === p.pid)) : []; return n; },
    autoclip_discard: async pid => { window.__pend = (window.__pend || []).filter(p => p.pid !== pid); return true; },
  };
})();
