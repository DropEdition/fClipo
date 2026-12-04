# fClipo — заметки для Claude Code

Десктоп-приложение для Windows: превращает записи стримов в вертикальные клипы 9:16 для TikTok, Shorts и Reels.
Владелец проекта общается по-русски. Интерфейс и все тексты в приложении тоже на русском.

## Стек
- **Python 3.11/3.12** — бэкенд. Окно на **pywebview** (EdgeChromium), UI на чистых HTML/CSS/JS в `ui/`. Фреймворков и сборщика нет.
- **FFmpeg** — всё видео (`bin/ffmpeg.exe`, `bin/ffprobe.exe`; `build.bat` скачивает их сам).
- **faster-whisper** — распознавание речи. **yt-dlp** — загрузка. **numpy** — анализ аудио.
- Нейросети — HTTP без SDK (`core/ai.py`): OpenAI-совместимые API + Anthropic.
- Сборка: `build.bat` → PyInstaller (`fClipo.spec`, one-folder) → Inno Setup (`installer.iss`).

## Запуск
- `run.bat` (или `.venv\Scripts\python app.py --debug` — с DevTools).
- UI с настоящим бэкендом в любом браузере: `python tools/devserver.py` → `http://127.0.0.1:8770/index.html?dev` (`DEV_PICK=путь` — что вернут диалоги выбора файла). Так тестировать перед отправкой.
- UI без Python: `python -m http.server` в корне проекта, затем `ui/index.html?mock` (тестовые данные из `ui/mock.js`).
- Важно для JS: редакторы держат ссылки на объекты в `S.settings`, `S.ads`, `S.accounts` — после сохранения НЕ заменять эти объекты ответом сервера, а дописывать поля (иначе правки теряются).

## Архитектура
- `app.py` — класс `Api`: его публичные методы вызываются из JS как `pywebview.api.<method>()`. Приватные поля начинаются с `_`, иначе pywebview начнёт их обходить.
  Ещё здесь локальный медиа-сервер (`/m?t=TOKEN&p=path`, поддерживает Range): через него плеер и canvas получают локальные файлы.
- `core/render.py` — `render_clip()` собирает один `filter_complex`:
  раскладка (blur/crop/split/original) → шаблон аккаунта (`brand_graph`: плашка, линия, рамка) → ASS-субтитры → рекламные оверлеи → loudnorm → вставки (trim+concat).
  Оверлей рекламы заранее рендерится в MOV qtrle с альфа-каналом длиной в один период повтора, затем подключается через `-stream_loop -1 -itsoffset`. Окно показа задаётся выражением `enable=between(...)`.
- `core/highlights.py` — поиск моментов: эвристика (громкость, чат, речь, сцены) + ранжирование нейросетью (`ai_rank`) + проверка кадров мультимодальной моделью (`vision_check`).
- `core/slicer.py` — «Нарезать видео»: `plan()` (фиксированная или случайная длина, склейки в паузах), `pick_ads()` (баннеры «всегда» + один из ротации на клип).
- `core/accounts.py` — TikTok-аккаунты (`accounts.json`) и расписание (`publish.json`). fClipo **не заливает** видео сам: кладёт файлы в `Видео\fClipo\TikTok\<аккаунт>\` вместе с `.txt`-подписью.
- `core/jobs.py` — фоновые задачи с лимитами по типу. UI опрашивает `jobs_list()`.
- Автоклипы (`core/autoclip.py`, `pageAuto`): `scan()` — списки клипов yt-dlp (Twitch `/clips?range=`, Kick `/clips?sort=view&range=`, YouTube `/videos` с `approximate_date`), фильтр по дате, `_dedupe` (клипы одного момента: созданы в пределах 2 мин), история `autoclip_history.json`, выбор ИИ `_ai_pick`. `Api.autoclip_run` — скачать → `heatmap_windows` (YouTube) или `highlights.detect` для длинных → транскрипт, `titler` → `render` с `index_offset` (ротация баннеров и аккаунтов между вызовами).
- Загрузка: отрезок HLS-VOD (Twitch/Kick) качает `downloader._hls_range` — нужные сегменты плейлиста в 8 потоков → ffmpeg `-c copy` через stdin (режим отрезков yt-dlp идёт через ffmpeg в одно соединение, ~0.4 МБ/с, без прогресса). Kick требует `curl_cffi` (`yt-dlp[curl-cffi]`, в `fClipo.spec`). Режимы `range`: all/start/end/custom (`resolve_range`).
- «Игра + вебка»: `core/camdetect.py` ищет вебку на 12 кадрах (960 px). Лица — YuNet (`cv2.FaceDetectorYN`, модель `assets/models/face_detection_yunet_2023mar.onnx`), запасной вариант — Haar из `cv2.data`. `opencv-python-headless` строго <5: в 5.x Haar убрали. Лица в одном месте → кандидаты; соседние лица одного размера сливаются (вебка на двоих). Каждый кандидат растёт до статичной границы окна (резкий пик на усреднённой карте краёв, не дальше 3.6 лица) и оценивается по числу найденных сторон: так отсеиваются лица в статичных сценах игры. Чёрные полосы кадра (`_content`) не считаются краем и вырезаются из области игры. Камера на весь экран → `fullcam`, советуем «Кроп». Не умеет: вебку, которая сама двигается по экрану. Тестировалось на 6 клипах Twitch (5 верно). `layout.cam_auto` → `render_clip` вызывает `camdetect.apply`; ручное перетаскивание рамки сбрасывает `cam_auto`. `Api.detect_cam` — кнопка в редакторе (и автозапуск при первом выборе раскладки).
- Лицо стримера (v1.4): скриншот в «Автоклипах» (Ctrl+V / перетащить / «+») → `Api.face_ref_save` → `%APPDATA%\fClipo\faces`; `layout.cam_ref` → `camdetect.detect(ref=…)` сравнивает лица через SFace (`cv2.FaceRecognizerSF`, `assets/models/face_recognition_sface_2021dec.onnx`, порог `SAME_PERSON`=0.30). Совпавшее лицо побеждает даже без видимых краёв окна.
- Баннеры (v1.4): `ad.when` start|middle|end|time; `ad_occurrences` для клипа короче «своего времени» ставит показ в конец (раньше баннер молча пропадал). `plan_ads` раздвигает баннеры, совпавшие по времени и месту: второй ждёт конца первого (сдвиг один на все повторы — рендер зацикливает один период), иначе встаёт выше/ниже. JS-копия `adOccurrences`/`planAds` в `app.js` для превью — держать одинаковыми. Старые баннеры (без `when`) один раз переводятся в `load_ads` на «с начала, в каждом клипе» (было «в ротации, с 15 с»).
- Скрыть надписи: `layout.cover` {enabled,x,y,w,h} — до раскладки область исходника размывается (`gblur`); превью — `coverSrc` в `app.js`. Рамка «СКРЫТЬ» в `drawRects`.
- Место субтитров: `subtitles.place` auto|top|middle|bottom|custom → `render.sub_y` / JS `subY`. auto в «Игра + вебка» = стык игры и вебки (не на лице); заголовок в split → `split_title_y` (в части с игрой).
- Автоклипы: `review` (по умолчанию) — клипы готовятся без рендера в `%APPDATA%\fClipo\autoclip_pending.json`; найденная рамка вебки сразу пишется в `project.layout`. `Api.autoclip_pending/update/render/discard`; блок «Проверьте перед рендером» на странице.
- Удаление проектов: `Api.delete_projects(pids|None, project, clips, source)`; окно `deleteProjectsModal` (одна корзина, «Выбрать», «Удалить все»). Вместе с клипом удаляются его `.jpg`-обложка и `.txt`-подпись.
- v1.5:
  - Вебка в движении: `camdetect.track()` — окна ~10 с по 6 кадров, окно принимается только при видимых краях (`sides>=3`) или совпадении со скриншотом И если лицо то же (SFace против `_emb` всего клипа); момент переезда уточняется делением пополам. `render_clip` при `cam_auto` без своих `frames` превращает это в `frames` (по одному на положение, `cam_auto=False`).
  - «Другая вебка»: `detect()` отдаёт `alts` (другие кандидаты с краями/частым лицом/совпадением, не рядом с лучшим); `Api.detect_cam` → `E.camOpts`, `nextCam()` в `app.js` закрепляет рамку (`cam_auto=false`).
  - Обложка: после рендера кадр готового клипа (на 1,5 с, с заголовком) → `<клип>.jpg`; настройка `cover_image`.
  - Загрузчик обновляется сам: `core/ytdlp_update.py` — колесо yt-dlp с PyPI (sha256) в `%APPDATA%\fClipo\ytdlp\<ver>`, `current.txt`; `_Finder` в `sys.meta_path[0]` подменяет встроенный пакет (`activate()` вызывают `downloader` и `autoclip` при импорте). Кнопки в «Настройки → Загрузчик».
  - Одно окно: мьютекс `Local\fClipo_single_instance` в `main()`; второй запуск выводит окно «fClipo» вперёд. Не действует при `FCLIPO_WV_DATA`.
  - Whisper «auto» (`transcribe.resolve_model`): large-v3-turbo на CUDA, small на CPU; слова из названия проекта → hotwords/prompt (`_context_words`).
  - Автоклипы: мало свежих клипов → период расширяется день→неделя→месяц→6м→год→всё, в ответе `period` и пояснение.
- `core/transcribe.py` — Whisper: аудио декодируется через ffmpeg в float32-чанки по 10 мин (PyAV не используется — у него менялся API). `core/downloader.py`, `core/assistant.py` (встроенный помощник: справка о приложении + лог).
- `core/titler.py` — ИИ-заголовки «по теме фрагмента» (речь пакетом, кадры для фрагментов без речи). `core/gpu.py` — список видеокарт через WMI.
- Заголовок на видео: `render.py` пишет `title.ass` и ставит его в размытую зону (`_boundaries`). Настройки — `settings.title_overlay`, у проекта — `project.title_overlay`.
- Окно без рамки: своя панель `.titlebar` в `ui/index.html`, `Api.win_min/win_max/win_close/win_resize`, ручки ресайза `.grip`.
- Данные пользователя: `%APPDATA%\fClipo` (settings.json, ads.json, accounts.json, publish.json, projects/, library/ для PNG, fclipo.log). API-ключ шифруется через DPAPI.

## Студия (v1.1)
- `ui/studio.js` (грузится после `app.js`, общие глобальные переменные): вкладки редактора «Субтитры» (пресеты монтажа, эффекты, ручной редактор строк), «Текст» (слои текста, перетаскивание на превью), «Музыка», «Готовые»; `previewLoop`/`drawSubs`; шрифты; «Кадр на отрезок»; склейка пауз; поле Ч/М/С (`hmsField`); drag&drop (`window.onNativeDrop` ← `_bind_native_drop` в `app.py`).
- Данные момента: `subs` [{s,e,text}] (абсолютное время, заменяет распознавание), `texts`, `frames` [{at, layout}] (относительно клипа), `music` (своя музыка клипа). Проекта: `music`, `texts` (на все клипы), `cut`, `fx.progress_bar`.
- `core/fonts.py`: встроенные, системные Windows и свои (`%APPDATA%\fClipo\fonts`) шрифты. Рендер копирует файл шрифта в `work/fonts` и передаёт `fontsdir=fonts` — на fontconfig не полагаться.
- `core/silence.py`: адаптивный порог тишины → `select`/`aselect`; время субтитров пересчитывается через `mapper`.
- Музыка: голос → loudnorm −14 LUFS, музыка → loudnorm −32 LUFS ± поправка, sidechaincompress, alimiter.
- `safe_name` обрезает строку ДО strip: хвостовой пробел/точка в имени папки ломали перемещение готового клипа.

## UI (`ui/app.js`)
- Страницы: `pageProjects`, `pageEditor` (+ вкладки `tabMoments`/`tabFrame`/`tabSubs`/`tabDone`), `pageDownload`, `pageAds`, `pageTikTok`, `pageJobs`, `pageSettings`.
- Модалка `sliceModal()`, туториал `startTour()` (шаги в массиве `TOUR`), чат помощника `initChat()`.
- Живой предпросмотр 9:16 рисуется на canvas (`drawLayout`, `drawSubs`, `drawAds`). Хромакей в превью (`applyKey`) повторяет формулу ffmpeg `colorkey`.
- Дизайн v1.3 («creator studio», по просьбе владельца): `ui/styles.css` переписан целиком. Узкая навигация-рельс 84 px с иконками и скользящим индикатором (`slideInd` в `app.js`, `.nav-ind`), статус системы — всплывающая карточка `.sysbtn`. Плавающая правая панель редактора, вкладки с градиентным скользящим индикатором (`.tab-ind`), смена вкладки анимируется классом `.pbody.swap`. Карточки появляются по очереди через `--i` (задержка анимации `rise`). Акцент `--hot`/`--grad` (фиолетово-синий), пружинные переходы `--spring`. Окно с обычной рамкой Windows (`frameless=False`), своя шапка `.titlebar` скрыта классом `body.native`.
- v1.4: тема по умолчанию `modern` (минимализм, плоско). «Настройка дизайна» (`designPanel`/`applyDesign` в `studio.js`): акцент (переопределяет `--hot`, `--grad`… инлайном на `html`), `data-corners`, `data-motion`, `data-glow`, `data-labels`, масштаб (`zoom` на `#app`). Хранится в `settings.ui` и `localStorage.fc_ui`. Темы `rose` использует правила светлой темы через `html:is([data-theme=light],[data-theme=rose])`.
- Темы: `html[data-theme=modern|nord|forest|rose|studio|neon|sunset|ocean|mono|light]` (блок THEMES в конце `ui/styles.css`, список и переключатель `THEMES`/`applyTheme` в `ui/studio.js`). Акцентные цвета в CSS — только через переменные (`--hot`, `--grad`, `rgba(var(--hrgb),a)`), не хардкодить `#7C5CFF`, иначе темы ломаются. Цвета canvas-таймлайна берутся из `--fgrgb`. Выбор хранится в `settings.ui_theme` и `localStorage.fc_theme` (применяется до загрузки страницы).
- Шрифты: 26 OFL-шрифтов Google Fonts с кириллицей лежат в `ui/fonts` (лицензия `OFL-GoogleFonts.txt`). Выбор шрифта — визуальная сетка `fontGrid` (`fontSelect`/`bindFontSelect` в `studio.js`).
- Реклама `pause_main`: в `render.py` ролик режется в точках показа, вставляется замороженный кадр (`tpad=stop_mode=clone`) с тишиной, реклама накладывается поверх; длительность клипа растёт. Короткие GIF/видео, показанные дольше своей длины, зацикливаются (`-stream_loop -1`).
- Звук рекламы: `amix` игнорирует отметки времени, поэтому аудио рекламы сдвигается явно (`asetpts=PTS-STARTPTS,adelay=…`), а не только `-itsoffset` — иначе звук играет с начала клипа.
- Плавное превью: для AV1/VP9/HEVC, >35 fps или >1080p `Api.make_proxy` делает `projects/<id>/preview.mp4` (540p H.264); редактор играет его, рендер — из оригинала. Загрузчик предпочитает H.264 (`format_sort`).
- NVENC: встроенному ffmpeg нужен драйвер NVIDIA 610+; причина недоступности кодировщика — `ff.ENC_REASON`, показывается в UI.
- Лаги WebView2 (замерено в настоящем окне через `--remote-debugging-port`, монитор 199 Гц):
  1) видимый `<video>` + любая перерисовка страницы → теряется ~половина кадров. Поэтому `<video id=vid>` скрыт (`visibility:hidden`), плеер 16:9 рисуется на `#pcv` (`drawPlayer` в `studio.js`). Не показывать `<video>` напрямую в редакторе.
  2) ограничение частоты кадров WebView2 давало ~30 к/с при прокрутке → `WEBVIEW_ARGS` в `app.py` (`--disable-frame-rate-limit`) через `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`. Поэтому циклы отрисовки — на `setTimeout`, а не `requestAnimationFrame` (rAF без лимита крутится ~2000/с).
  Флаги применяются только при новом процессе WebView2: пока открыто другое окно fClipo с тем же профилем, новые флаги игнорируются. Для тестов: `FCLIPO_WV_DATA` — отдельная папка профиля.
- Заголовок в превью кэшируется в offscreen-canvas.
- Справка помощника (`core/assistant.py`, KNOWLEDGE) должна описывать текущий интерфейс — обновлять при изменениях UI.
- Свой заголовок клипа: `moment.title_text` (перекрывает источник заголовка).
- Производительность: не анимировать box-shadow/background-position бесконечно и не вешать перерисовку превью на mousemove.
- Производительность: превью 9:16 перерисовывается только при изменениях (`E.dirty`, воспроизведение); размытый фон рисуется через маленький canvas. Списки, которые обновляет опрос задач, патчить на месте, а не пересоздавать innerHTML (иначе теряются клики).
- Нейросети: `ai.chat` сам повторяет запрос при 429/503/таймауте и перебирает запасные модели (`FALLBACKS`); устаревшую модель (404) заменяет рабочей из `/models` и сохраняет в настройках.

## Принципы
- Не добавлять функции для обхода антиспама или детекта дубликатов TikTok и других площадок: рандомизацию хэшей и метаданных, микро-зум «для уникальности», автологин и автозаливку через браузер. Шаблоны оформления — это брендинг аккаунта. Разные клипы распределяются по разным аккаунтам.
- После правок в рендере проверять на коротком тестовом видео (`ffmpeg -f lavfi -i testsrc2...`) и смотреть кадры.
- Перед коммитом: `node --check ui/*.js` и `python -m py_compile app.py core/*.py`.
