/* Portfolio page interactions. The markup works without this file: strips and
   gazes link to the photograph, and the line-up scrolls natively. */
(function () {
  'use strict';

  // Opening-frame photos open the matching item in the page's own lightbox.
  function openInGallery(link) {
    var slot = link.dataset.slotRef;
    var target = slot !== undefined
      ? document.querySelector('[data-slot="' + slot + '"]')
      : document.querySelector('a[data-speciality-lightbox][href="' + link.getAttribute('href') + '"]');
    if (!target) return false;
    target.click();
    return true;
  }

  document.querySelectorAll('.gazes a, .opening-figure a.opening-photo').forEach(function (link) {
    link.addEventListener('click', function (event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (openInGallery(link)) event.preventDefault();
    });
  });

  // Colour strips: pointing or focusing opens a strip. On touch the first tap
  // opens it and the second shows the full photograph.
  var strips = Array.prototype.slice.call(document.querySelectorAll('.spectrum a'));
  var pressedWhileOpen = true;
  function openStrip(strip) {
    strips.forEach(function (item) { item.classList.toggle('is-open', item === strip); });
  }
  strips.forEach(function (strip) {
    strip.addEventListener('pointerenter', function (event) { if (event.pointerType === 'mouse') openStrip(strip); });
    strip.addEventListener('pointerdown', function () { pressedWhileOpen = strip.classList.contains('is-open'); });
    strip.addEventListener('focus', function () { openStrip(strip); });
    strip.addEventListener('click', function (event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      // On phones every photograph is already whole, so one tap is enough.
      var ready = event.detail === 0 || pressedWhileOpen || window.matchMedia('(max-width: 767px)').matches;
      if (!ready) { event.preventDefault(); openStrip(strip); return; }
      if (openInGallery(strip)) event.preventDefault();
    });
  });

  // Large-scale line-up: buttons and position for the native scroller.
  var lineup = document.querySelector('.lineup');
  var controls = document.querySelector('.lineup-controls');
  if (lineup && controls) {
    var frames = lineup.children;
    var position = controls.querySelector('output');
    var buttons = controls.querySelectorAll('button');
    var step = function () { return frames[1].offsetLeft - frames[0].offsetLeft; };
    var update = function () {
      var end = lineup.scrollLeft >= lineup.scrollWidth - lineup.clientWidth - 4;
      var visible = Math.max(1, Math.floor(lineup.clientWidth / step()));
      var first = Math.min(frames.length, Math.round(lineup.scrollLeft / step()) + 1);
      var last = end ? frames.length : Math.min(frames.length, first + visible - 1);
      position.textContent = (first < last ? first + '–' + last : last) + ' of ' + frames.length;
      buttons[0].disabled = lineup.scrollLeft < 4;
      buttons[1].disabled = end;
    };
    var move = function (direction) {
      var count = Math.max(1, Math.floor(lineup.clientWidth / step()));
      var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      lineup.scrollBy({ left: direction * count * step(), behavior: calm ? 'auto' : 'smooth' });
    };
    buttons[0].addEventListener('click', function () { move(-1); });
    buttons[1].addEventListener('click', function () { move(1); });
    lineup.addEventListener('scroll', function () { window.requestAnimationFrame(update); }, { passive: true });
    window.addEventListener('resize', update);
    controls.hidden = false;
    update();
  }
})();
