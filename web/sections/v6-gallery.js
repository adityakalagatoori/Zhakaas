/*
 * SpareSetu v6: spare-parts horizontal gallery.
 * Owner: visual agent. Vanilla ES module, no timers, no dependencies.
 *
 * Desktop: the vertical scroll position of [data-vgal-scroller] maps to progress p (0..1).
 *          The track moves with translate3d(-p * shift). The stage is sticky (CSS).
 * Mobile (<= 720px) and reduced motion: no transform. The viewport scrolls horizontally
 *          with scroll-snap, and progress reads from viewport.scrollLeft.
 * Keyboard: Left/Right arrows, Home and End move between cards. Prev/Next buttons also work.
 */

const STATIC_QUERY = '(max-width: 720px), (prefers-reduced-motion: reduce)';
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function initGallery(root) {
  const scroller = root.querySelector('[data-vgal-scroller]');
  const viewport = root.querySelector('[data-vgal-viewport]');
  const track = root.querySelector('[data-vgal-track]');
  const prevBtn = root.querySelector('[data-vgal-prev]');
  const nextBtn = root.querySelector('[data-vgal-next]');
  const bar = root.querySelector('[data-vgal-bar]');
  const fill = root.querySelector('[data-vgal-fill]');

  if (!scroller || !viewport || !track) return;

  const items = Array.from(track.children);
  const cards = Array.from(track.querySelectorAll('[data-vgal-card]'));
  const count = cards.length;
  if (count === 0) return;

  const staticMQ = window.matchMedia(STATIC_QUERY);
  const reducedMQ = window.matchMedia(REDUCED_QUERY);

  let shift = 0;          // horizontal overflow of the track, in px (desktop only)
  let progress = 0;       // 0..1
  let activeIndex = -1;
  let frame = 0;

  const isStatic = () => staticMQ.matches;
  const prefersReduced = () => reducedMQ.matches;
  const trackPad = () => parseFloat(getComputedStyle(track).paddingLeft) || 0;

  // Measure layout. Desktop: size the scroller so vertical scroll covers the overflow.
  function measure() {
    if (isStatic()) {
      scroller.style.height = '';
      track.style.transform = '';
      shift = 0;
    } else {
      shift = Math.max(0, track.scrollWidth - viewport.clientWidth);
      scroller.style.height = `${window.innerHeight + shift}px`;
    }
    update();
  }

  function setProgress(p) {
    progress = clamp(p, 0, 1);

    if (fill) fill.style.width = `${(progress * 100).toFixed(2)}%`;
    if (bar) bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));

    const idx = Math.round(progress * (count - 1));
    if (idx !== activeIndex) {
      activeIndex = idx;
      cards.forEach((card, i) => {
        const on = i === idx;
        card.classList.toggle('is-active', on);
        if (on) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
      });
    }

    if (prevBtn) prevBtn.disabled = progress <= 0.001;
    if (nextBtn) nextBtn.disabled = progress >= 0.999;
  }

  // Read the scroll position and apply it. Runs at most once per animation frame.
  function update() {
    if (isStatic()) {
      const range = viewport.scrollWidth - viewport.clientWidth;
      setProgress(range > 0 ? viewport.scrollLeft / range : 0);
      return;
    }
    const rect = scroller.getBoundingClientRect();
    const p = shift > 0 ? -rect.top / shift : 0;
    setProgress(p);
    track.style.transform = `translate3d(${(-progress * shift).toFixed(2)}px, 0, 0)`;
  }

  function requestUpdate() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update();
    });
  }

  // Move so that card `index` is at the left edge. Works for both layouts.
  function scrollToIndex(index) {
    const i = clamp(index, 0, count - 1);
    const item = items[i];
    const behavior = prefersReduced() ? 'auto' : 'smooth';
    const left = Math.max(0, item.offsetLeft - trackPad());

    if (isStatic()) {
      viewport.scrollTo({ left, behavior });
      return;
    }

    const targetP = clamp(left / (shift || 1), 0, 1);
    const top = window.scrollY + scroller.getBoundingClientRect().top + targetP * shift;
    window.scrollTo({ top, behavior });
  }

  function focusIndex(index) {
    const i = clamp(index, 0, count - 1);
    cards[i].focus({ preventScroll: true });
    scrollToIndex(i);
  }

  function currentIndex() {
    return activeIndex < 0 ? 0 : activeIndex;
  }

  // Keyboard: arrows, Home and End move between cards. Vertical keys still scroll the page.
  track.addEventListener('keydown', (event) => {
    const card = event.target.closest && event.target.closest('[data-vgal-card]');
    if (!card) return;
    const index = cards.indexOf(card);
    if (index < 0) return;

    let next = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'Right':
        next = index + 1;
        break;
      case 'ArrowLeft':
      case 'Left':
        next = index - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    focusIndex(clamp(next, 0, count - 1));
  });

  // Focus from Tab or a click brings the focused card into the matching position.
  track.addEventListener('focusin', (event) => {
    const card = event.target.closest && event.target.closest('[data-vgal-card]');
    if (!card) return;
    const index = cards.indexOf(card);
    if (index >= 0 && !isStatic()) scrollToIndex(index);
  });

  if (prevBtn) {
    prevBtn.addEventListener('click', () => scrollToIndex(currentIndex() - 1));
  }
  if (nextBtn) {
    nextBtn.addEventListener('click', () => scrollToIndex(currentIndex() + 1));
  }

  if (bar) {
    bar.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        event.preventDefault();
        scrollToIndex(currentIndex() + 1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        event.preventDefault();
        scrollToIndex(currentIndex() - 1);
      }
    });
  }

  window.addEventListener('scroll', requestUpdate, { passive: true });
  viewport.addEventListener('scroll', requestUpdate, { passive: true });
  window.addEventListener('resize', () => requestUpdate());

  const onMediaChange = () => measure();
  if (staticMQ.addEventListener) {
    staticMQ.addEventListener('change', onMediaChange);
  } else if (staticMQ.addListener) {
    staticMQ.addListener(onMediaChange);
  }

  measure();
}

export function bootGalleries(scope = document) {
  scope.querySelectorAll('[data-vgal]').forEach((root) => {
    if (root.dataset.vgalReady) return;
    root.dataset.vgalReady = '1';
    initGallery(root);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => bootGalleries());
} else {
  bootGalleries();
}
