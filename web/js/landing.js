/*
 * SpareSetu landing boot. Loaded as a module with defer, so the page has no inline script (CSP).
 *
 * Section scripts load first (document order). Each one also auto-mounts on its own, so every
 * init call here is a second, idempotent pass: it wires anything the auto-mount missed.
 *   - SpareSetuScroll.initScroll(document)  scroll layer: reveals, pinned stories, counters, tilt
 *   - mountPageFx(document)                 page effects: blobs, grid, floating parts, section parallax
 *   - SpareSetuHeroV1.init                  v1 hero
 *   - SpareSetuStory.init                   v2 pinned story
 *   - SpareSetuStats.init                   v4 stats band (loads web/data)
 *   - V5Process.initAll                     v5 sticky process
 *   - SpareSetuV7Compare.initAll            v7 before/after slider
 *   - SpareSetuV8Factory3d.init             v8 pinned 3D factory (no WebGL: poster stays)
 *   - bootGalleries                         v6 horizontal gallery (module export)
 *   - initSv10Footer                        v10 footer (module export)
 *   - mountClusterMap                       cluster map (module export, #map-root)
 * v3-flow and v9-parts3d expose no global init; they mount on their own when the page loads.
 * Reduced motion is handled inside each section, and no call here forces motion.
 */
import { initSv10Footer } from '../sections/v10-footer.js';
import { bootGalleries } from '../sections/v6-gallery.js';
import { mountClusterMap } from './map.js';
import { mountPageFx } from './fx.js';

function afterLoad() {
  return document.readyState === 'loading'
    ? new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
    : Promise.resolve();
}

// One failing section must not stop the others from wiring.
function safely(label, fn) {
  try {
    return fn();
  } catch (err) {
    console.error(`SpareSetu landing: ${label} failed`, err);
    return null;
  }
}

afterLoad().then(() => {
  const scope = document;
  const win = window;

  safely('scroll layer', () => win.SpareSetuScroll && win.SpareSetuScroll.initScroll(scope));
  safely('v1 hero', () => win.SpareSetuHeroV1 && win.SpareSetuHeroV1.init(scope));
  safely('v2 story', () => win.SpareSetuStory && win.SpareSetuStory.init(scope));
  safely('v4 stats', () => win.SpareSetuStats && win.SpareSetuStats.init(scope));
  safely('v5 process', () => win.V5Process && win.V5Process.initAll(scope));
  safely('v6 gallery', () => bootGalleries(scope));
  safely('v7 compare', () => win.SpareSetuV7Compare && win.SpareSetuV7Compare.initAll(scope));
  safely('v8 factory 3d', () => win.SpareSetuV8Factory3d && win.SpareSetuV8Factory3d.init(scope));
  safely('v10 footer', () => initSv10Footer(scope));
  safely('page fx', () => mountPageFx(scope, { route: 'landing' }));

  mountClusterMap(scope.getElementById('map-root')).catch((err) => {
    console.error('SpareSetu landing: cluster map failed', err);
  });
});
