/* fClipo site — seasonal decoration. Turns itself on and off by date, nothing to remove by hand.
   New Year: December 1 – January 10 (the visitor's local date): light snow, a greeting.
   «Reduce motion» → no snow and no twinkling. */
(function () {
  const d = new Date(), m = d.getMonth(), day = d.getDate();
  if (!((m === 11 && day >= 1) || (m === 0 && day <= 10))) return;
  const year = m === 11 ? d.getFullYear() + 1 : d.getFullYear();
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('ny');

  const css = `
  .ny-hello { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 12px; padding: 6px 12px; border-radius: 8px; font-size: 13px; color: #e9e5df;
    background: #1c1a19; border: 1px solid #343130; }
  .ny-hello svg { width: 15px; height: 15px; color: #cfe0ee; }
  .ny-snow { position: fixed; inset: 0; z-index: 30; pointer-events: none; }
  @media (prefers-reduced-motion: reduce) { .ny-snow { display: none; } }`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // ---- greeting
  const flake = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 2v20M4.2 6.5l15.6 11M4.2 17.5l15.6-11M9.5 3.8 12 6l2.5-2.2M9.5 20.2 12 18l2.5 2.2"/></svg>';
  const anchor = document.querySelector('.hero .new') || document.querySelector('.top h1');
  if (anchor) {
    anchor.insertAdjacentHTML('beforebegin', `<div class="ny-hello">${flake}С наступающим ${year}! Спасибо, что вы с fClipo</div>${anchor.classList.contains('new') ? '<br>' : ''}`);
  }

  // ---- light snow: few soft flakes, fewer on phones, paused when the tab is hidden
  if (calm) return;
  const cv = document.createElement('canvas'); cv.className = 'ny-snow'; document.body.appendChild(cv);
  const g = cv.getContext('2d');
  let W, H, flakes = [];
  const make = y => ({ x: Math.random() * W, y: y ?? Math.random() * H, r: 0.6 + Math.random() * 1.6, s: 0.25 + Math.random() * 0.55,
    w: Math.random() * Math.PI * 2, a: 0.2 + Math.random() * 0.4 });
  const size = () => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(70, Math.max(24, W / 22)));
    while (flakes.length < n) flakes.push(make()); flakes.length = n;
  };
  size(); addEventListener('resize', size);
  let last = performance.now();
  const tick = t => {
    const dt = Math.min(50, t - last); last = t;
    g.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.w += 0.0012 * dt; f.y += f.s * dt * 0.06; f.x += Math.sin(f.w) * 0.22;
      if (f.y > H + 4) Object.assign(f, make(-4));
      if (f.x > W + 4) f.x = -4; else if (f.x < -4) f.x = W + 4;
      g.beginPath(); g.arc(f.x, f.y, f.r, 0, Math.PI * 2); g.fillStyle = `rgba(232,238,245,${f.a})`; g.fill();
    }
    if (!document.hidden) requestAnimationFrame(tick);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = performance.now(); requestAnimationFrame(tick); } });
  requestAnimationFrame(tick);
})();
