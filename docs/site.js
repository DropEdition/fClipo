/* fClipo site — shared by index.html and devlog.html */

/* ================== НАСТРОЙКА СКАЧИВАНИЯ ==================
   Прямая ссылка на установщик (GitHub Releases), версия и размер для страницы */
const DOWNLOAD_URL = 'https://github.com/DropEdition/fClipo/releases/latest/download/fClipo_Setup.exe';
const VERSION = '1.5.0', SIZE = '1,14 ГБ';
/* ========================================================== */

document.querySelectorAll('.js-ver').forEach(e => e.textContent = e.dataset.plain != null ? VERSION : 'v' + VERSION);
document.querySelectorAll('.js-size').forEach(e => e.textContent = SIZE);
// only the button inside the download block downloads; «Скачать» elsewhere scrolls down to it
document.querySelectorAll('.js-dl').forEach(a => { a.href = DOWNLOAD_URL; });
const dlBlock = document.getElementById('download');
if (dlBlock) document.querySelectorAll('a[href="#download"]').forEach(a => a.addEventListener('click', e => {
  e.preventDefault();
  dlBlock.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  history.replaceState(null, '', '#download');
}));

// mobile / tablet menu
const burger = document.querySelector('.burger'), mnav = document.getElementById('mnav');
if (burger && mnav) {
  const setMenu = open => {
    burger.setAttribute('aria-expanded', open); mnav.classList.toggle('open', open);
    mnav.querySelectorAll('a').forEach((a, i) => a.style.transitionDelay = open ? i * 0.035 + 's' : '0s');
  };
  burger.addEventListener('click', e => { e.stopPropagation(); setMenu(!mnav.classList.contains('open')); });
  mnav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('click', e => { if (mnav.classList.contains('open') && !mnav.contains(e.target)) setMenu(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
  addEventListener('resize', () => { if (innerWidth > 900) setMenu(false); });
}

// accordions: one opens, the open one in the same group closes; height animates in CSS
document.querySelectorAll('.qa').forEach(q => {
  const h = q.querySelector('.qa-h');
  h.setAttribute('aria-expanded', q.classList.contains('open'));
  h.addEventListener('click', () => {
    const open = !q.classList.contains('open');
    const grp = q.closest('[data-acc]');
    (grp ? grp.querySelectorAll('.qa.open') : []).forEach(o => { if (o !== q) { o.classList.remove('open'); o.querySelector('.qa-h').setAttribute('aria-expanded', 'false'); } });
    q.classList.toggle('open', open); h.setAttribute('aria-expanded', open);
  });
});

// cards of one group appear one after another, then reveal on scroll
document.querySelectorAll('[data-stagger]').forEach(g =>
  [...g.querySelectorAll(':scope > .rv')].forEach((el, i) => el.style.setProperty('--d', Math.min(i, 8) * 0.06 + 's')));
const io = 'IntersectionObserver' in window
  ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .1 })
  : null;
document.querySelectorAll('.rv').forEach(el => io ? io.observe(el) : el.classList.add('in'));

// terms modal (links to #terms open it)
const modal = document.getElementById('terms');
if (modal) {
  const openModal = e => { if (e) e.preventDefault(); modal.hidden = false; document.body.style.overflow = 'hidden'; modal.querySelector('.modal-x').focus(); };
  const closeModal = () => { modal.hidden = true; document.body.style.overflow = ''; };
  document.querySelectorAll('a[href="#terms"]').forEach(a => a.addEventListener('click', openModal));
  modal.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', closeModal));
  addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) closeModal(); });
  if (location.hash === '#terms') openModal();
}
