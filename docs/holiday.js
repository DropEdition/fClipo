/* fClipo site — seasonal decoration. Turns itself on and off by date, nothing to remove by hand.
   New Year: December 1 – January 10 (the visitor's local date). Light snow, a festive line under the header,
   a greeting in the hero. Respects «reduce motion»: no falling snow then. */
(function () {
  const d = new Date(), m = d.getMonth(), day = d.getDate();
  const newYear = (m === 11 && day >= 1) || (m === 0 && day <= 10);
  if (!newYear) return;
  const root = document.documentElement;
  root.classList.add('ny');
  const year = m === 11 ? d.getFullYear() + 1 : d.getFullYear();

  const css = `
  html.ny header { box-shadow: inset 0 -1px 0 rgba(214,176,122,.0); }
  html.ny header::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; pointer-events: none;
    background: linear-gradient(90deg, transparent, #c9655b 15%, #d6b07a 35%, #6fa37f 55%, #d6b07a 75%, #c9655b 90%, transparent);
    background-size: 200% 100%; opacity: .75; animation: ny-garland 9s linear infinite; }
  @keyframes ny-garland { to { background-position: -200% 0; } }
  .ny-hello { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 14px; padding: 6px 12px; border-radius: 999px; font-size: 13px;
    color: #e9dcc4; background: rgba(201,101,91,.12); border: 1px solid rgba(201,101,91,.35); }
  .ny-hello svg { width: 15px; height: 15px; color: #d9e6f2; }
  .ny-snow { position: fixed; inset: 0; z-index: 25; pointer-events: none; }
  @media (prefers-reduced-motion: reduce) { html.ny header::after { animation: none; } .ny-snow { display: none; } }`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // greeting above the hero / page title
  const flake = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 2v20M4.2 6.5l15.6 11M4.2 17.5l15.6-11M9.5 3.8 12 6l2.5-2.2M9.5 20.2 12 18l2.5 2.2"/></svg>';
  const target = document.querySelector('.hero .pill') || document.querySelector('.top h1');
  if (target) {
    const el = document.createElement('div');
    el.className = 'ny-hello';
    el.innerHTML = `${flake}С наступающим ${year}! Спасибо, что вы с fClipo`;
    target.parentNode.insertBefore(el, target);
    if (target.classList.contains('pill')) el.insertAdjacentHTML('afterend', '<br>');
  }

  // light snow: few soft flakes, slower and fewer on phones, paused when the tab is hidden
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas'); cv.className = 'ny-snow'; document.body.appendChild(cv);
  const g = cv.getContext('2d');
  let W, H, flakes = [];
  const count = () => Math.round(Math.min(90, Math.max(28, innerWidth / 18)));
  const make = (y) => ({ x: Math.random() * W, y: y ?? Math.random() * H, r: 0.6 + Math.random() * 1.8,
    s: 0.25 + Math.random() * 0.6, w: Math.random() * Math.PI * 2, a: 0.25 + Math.random() * 0.45 });
  const size = () => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = count(); while (flakes.length < n) flakes.push(make()); flakes.length = n;
  };
  size(); addEventListener('resize', size);
  let last = performance.now();
  const tick = (t) => {
    const dt = Math.min(50, t - last); last = t;
    g.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.w += 0.0012 * dt; f.y += f.s * dt * 0.06; f.x += Math.sin(f.w) * 0.25;
      if (f.y > H + 4) Object.assign(f, make(-4));
      if (f.x > W + 4) f.x = -4; else if (f.x < -4) f.x = W + 4;
      g.beginPath(); g.arc(f.x, f.y, f.r, 0, Math.PI * 2); g.fillStyle = `rgba(232,238,245,${f.a})`; g.fill();
    }
    if (!document.hidden) requestAnimationFrame(tick);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = performance.now(); requestAnimationFrame(tick); } });
  requestAnimationFrame(tick);
})();
