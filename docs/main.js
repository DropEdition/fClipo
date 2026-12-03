/* fClipo site — shared by index.html and devlog.html */

/* ================== НАСТРОЙКА СКАЧИВАНИЯ ==================
   Прямая ссылка на установщик (GitHub Releases), версия и размер для страницы */
const DOWNLOAD_URL = 'https://github.com/DropEdition/fClipo/releases/latest/download/fClipo_Setup.exe';
const VERSION = '1.4.0', SIZE = '1,14 ГБ';
/* ========================================================== */

document.querySelectorAll('.js-ver').forEach(e => e.textContent = e.dataset.plain != null ? VERSION : 'v' + VERSION);
document.querySelectorAll('.js-size').forEach(e => e.textContent = SIZE);
document.querySelectorAll('.js-dl').forEach(a => { a.href = DOWNLOAD_URL; });

// header gets a line once the page is scrolled
const hdr = document.querySelector('header');
const onScroll = () => hdr && hdr.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true }); onScroll();

// accordions: one click opens / closes smoothly (height animates in CSS through grid rows)
document.querySelectorAll('.acc').forEach(acc => {
  const h = acc.querySelector('.acc-h');
  h.setAttribute('aria-expanded', acc.classList.contains('open'));
  h.addEventListener('click', () => {
    const open = !acc.classList.contains('open');
    if (acc.dataset.group) document.querySelectorAll(`.acc[data-group="${acc.dataset.group}"].open`).forEach(o => {
      if (o !== acc) { o.classList.remove('open'); o.querySelector('.acc-h').setAttribute('aria-expanded', false); }
    });
    acc.classList.toggle('open', open);
    h.setAttribute('aria-expanded', open);
  });
});

// cards of one group appear one after another
document.querySelectorAll('[data-stagger]').forEach(g =>
  [...g.querySelectorAll(':scope > .rv')].forEach((el, i) => el.style.setProperty('--d', Math.min(i, 8) * 0.07 + 's')));

// reveal on scroll
const io = 'IntersectionObserver' in window
  ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .1, rootMargin: '0px 0px -40px 0px' })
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
