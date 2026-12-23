/* Only request a different cover after the visitor asks for it. The original
   link still opens the full photograph if scripting is unavailable. */
(() => {
  const work = document.querySelector('.featured-work');
  const photo = work.querySelector('.work-photo');
  const controls = work.querySelector('.work-controls');
  const [previous, next] = controls.querySelectorAll('button');
  const covers = [
    { file: '09', title: 'Full back', full: 1488, alt: photo.querySelector('img').alt },
    { file: '05', title: 'Colour portrait', alt: 'Portrait tattoo of a man with his hand near his chin by Vladimir Vishar' },
    { file: '10', title: 'Hand detail', alt: 'Red reptile eye tattoo on the back of a hand by Vladimir Vishar' },
    { file: '03', title: 'Colour realism', alt: 'Red and teal skull tattoo on an arm by Vladimir Vishar' }
  ];
  let shown = 0;
  let target = 0;
  let request = 0;

  function caption() {
    controls.querySelector('.work-number').textContent =
      String(shown + 1).padStart(2, '0') + ' / ' + String(covers.length).padStart(2, '0');
    controls.querySelector('.work-title').textContent = covers[shown].title;
  }

  async function move(step) {
    const id = ++request;
    target = (target + step + covers.length) % covers.length;
    const cover = covers[target];
    const img = new Image();
    img.alt = cover.alt;
    img.sizes = photo.querySelector('img').sizes;
    img.srcset = [480, 720, 960].map(width =>
      `/assets/portfolio/thumbs/${cover.file}-${width}.webp ${width}w`)
      .concat(cover.full ? `/assets/portfolio/${cover.file}.webp ${cover.full}w` : []).join(', ');
    img.src = `/assets/portfolio/thumbs/${cover.file}-960.webp`;
    try {
      await img.decode();
    } catch {
      if (id !== request) return;
      target = shown;
      controls.querySelector('.work-title').textContent = 'Image unavailable';
      return;
    }
    if (id !== request) return;
    shown = target;
    photo.querySelector('img').replaceWith(img);
    photo.href = `/assets/portfolio/${cover.file}.jpg`;
    photo.setAttribute('aria-label', 'Enlarge ' + cover.title.toLowerCase() + ' tattoo');
    if (img.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      img.animate([{ opacity: .65, transform: 'scale(1.025)' }, { opacity: 1, transform: 'none' }],
        { duration: 420, easing: 'ease-out' });
    }
    caption();
  }

  photo.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const index = portfolioImages.indexOf(covers[shown].file + '.jpg');
    if (index < 0) return;
    event.preventDefault();
    openLb(index);
  });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  work.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }
  });

  let start;
  photo.addEventListener('touchstart', event => {
    start = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  photo.addEventListener('touchend', event => {
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) move(dx < 0 ? 1 : -1);
    start = null;
  }, { passive: true });

  caption();
  controls.hidden = false;
})();
