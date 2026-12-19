// Records screen clips of the live SpareSetu site.
// Usage: node record.js <clipName|all>
// Captures a PNG every ~100 ms while a scenario scrolls/interacts, then encodes
// the frames to video/clips/<clip>.mp4 (25 fps, H.264, yuv420p, no audio).
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BASE = 'https://sparesetu-ashen.vercel.app';
const VIDEO = path.resolve(__dirname, '..');
const FRAMES = path.join(VIDEO, 'frames');
const CLIPS = path.join(VIDEO, 'clips');
const LOG = path.join(CLIPS, 'recording_log.txt');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const STEP_MS = 100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (e) => (e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2);
const pad = (n) => String(n).padStart(5, '0');

function log(line) {
  fs.mkdirSync(CLIPS, { recursive: true });
  fs.appendFileSync(LOG, line + '\n');
  console.log(line);
}

// Smooth scroll to absolute y over `ms` milliseconds.
async function scrollTo(page, toY, ms) {
  const from = await page.evaluate(() => window.scrollY);
  const steps = Math.max(1, Math.round(ms / 50));
  for (let k = 1; k <= steps; k++) {
    const y = Math.round(from + (toY - from) * ease(k / steps));
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), y);
    await sleep(50);
  }
}

// Slow constant-speed scroll top->bottom, pausing `holdMs` whenever a
// selector's element (e.g. a 3D canvas) comes into view.
async function slowScrollDown(page, pxPerSec, pauseSelector, holdMs) {
  const stops = await page.evaluate((sel) => {
    return sel ? [...document.querySelectorAll(sel)].map((c) => c.getBoundingClientRect().top + window.scrollY) : [];
  }, pauseSelector);
  const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  const pauses = stops.map((t) => Math.max(0, Math.min(max, t - 150))).sort((a, b) => a - b);
  let cur = await page.evaluate(() => window.scrollY);
  for (const p of pauses) {
    if (p <= cur + 20) continue;
    await scrollTo(page, p, ((p - cur) / pxPerSec) * 1000);
    cur = p;
    await sleep(holdMs);
  }
  if (max > cur) await scrollTo(page, max, ((max - cur) / pxPerSec) * 1000);
}

async function startCapture(page, dir) {
  const state = { stop: false, times: [], errors: 0 };
  let i = 0;
  const run = (async () => {
    while (!state.stop) {
      const t0 = Date.now();
      i++;
      const name = `frame_${pad(i)}.png`;
      try {
        await page.screenshot({ path: path.join(dir, name), type: 'png' });
        state.times.push({ name, t: t0 });
      } catch (e) {
        state.errors++;
        i--; // reuse number so the sequence stays contiguous
      }
      const wait = STEP_MS - (Date.now() - t0);
      if (wait > 0) await sleep(wait);
    }
  })();
  return { state, done: run };
}

function encode(name, dir, times) {
  // Real-time pacing: each frame lasts until the next captured frame.
  const lines = [];
  for (let k = 0; k < times.length; k++) {
    const next = k + 1 < times.length ? times[k + 1].t : times[k].t + STEP_MS;
    const dur = Math.max(0.02, (next - times[k].t) / 1000);
    lines.push(`file '${times[k].name}'`);
    lines.push(`duration ${dur.toFixed(3)}`);
  }
  if (times.length) lines.push(`file '${times[times.length - 1].name}'`);
  const listPath = path.join(dir, 'list.txt');
  fs.writeFileSync(listPath, lines.join('\n') + '\n');
  const out = path.join(CLIPS, `${name}.mp4`);
  const r = spawnSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath,
    '-vf', 'fps=25,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-r', '25', '-an', '-movflags', '+faststart', out,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + r.stderr);
  return out;
}

async function openPage(browser, name, errs) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`console.error: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) errs.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
  page.on('requestfailed', (r) => errs.push(`requestfailed: ${r.url()} ${r.failure() && r.failure().errorText}`));
  return page;
}

async function gotoPage(page, url, errs) {
  try {
    await page.goto(BASE + url, { waitUntil: 'networkidle2', timeout: 60000 });
  } catch (e) {
    errs.push(`goto ${url} networkidle2 timeout/err: ${e.message.split('\n')[0]}`);
  }
  await sleep(2000);
}

async function contentCheck(page, label, errs) {
  const info = await page.evaluate(() => ({
    textLen: document.body.innerText.length,
    canvases: document.querySelectorAll('canvas').length,
    h: document.documentElement.scrollHeight,
  }));
  const blank = info.textLen < 50 && info.canvases === 0;
  log(`[${label}] text=${info.textLen} chars, canvases=${info.canvases}, pageHeight=${info.h}px, blank=${blank}`);
  return info;
}

// ---------- scenarios ----------
const scenarios = {
  site_landing: {
    url: '/',
    async run(page, errs) {
      await sleep(4000); // hero + 3D scene settle
      await slowScrollDown(page, 230, 'canvas', 3500);
      await sleep(3000);
    },
  },
  site_factory: {
    url: '/factory',
    async run(page) {
      await sleep(3000);
      await page.select('#factory-select', 'F-001');
      await sleep(800);
      await page.click('#part-search');
      await page.type('#part-search', 'bearing 6205', { delay: 90 });
      await sleep(2500);
      await page.evaluate(() => { document.querySelector('#part-search').blur(); });
      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Line down')).click());
      await sleep(1000);
      await slowScrollDown(page, 160, null, 0);
      await sleep(2500);
    },
  },
  site_supplier: {
    url: '/supplier',
    async run(page) {
      await sleep(2500);
      await page.click('input[name=supplier_id]');
      await page.type('input[name=supplier_id]', 'S-001', { delay: 120 });
      await sleep(800);
      await page.click('button[type=submit]');
      await sleep(4000);
      await slowScrollDown(page, 170, null, 0);
      await sleep(3000);
    },
  },
  site_ops: {
    url: '/ops',
    async run(page) {
      await sleep(3500);
      await slowScrollDown(page, 170, null, 0);
      await sleep(3000);
    },
  },
  site_map: {
    url: '/map',
    async run(page) {
      await sleep(4500); // let the map scene render
      await slowScrollDown(page, 150, 'canvas', 3000);
      await sleep(3000);
    },
  },
  site_features: {
    url: '/features',
    async run(page, errs) {
      await sleep(3000);
      await slowScrollDown(page, 170, null, 0);
      await sleep(2000);
      // voice order sub-page, same clip
      await gotoPage(page, '/features/voice_order', errs);
      await sleep(3000);
      await slowScrollDown(page, 170, null, 0);
      await sleep(2500);
    },
  },
  demo_flow: {
    url: '/factory',
    async run(page, errs, ctx) {
      // 1. Factory raises the request
      await sleep(2500);
      await page.select('#factory-select', 'F-001');
      await page.click('#part-search');
      await page.type('#part-search', 'bearing 6205 2RS', { delay: 90 });
      await sleep(2000);
      await page.$eval('#qty', (e) => { e.value = ''; });
      await page.click('#qty');
      await page.type('#qty', '2', { delay: 150 });
      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Line down')).click());
      await sleep(800);
      await (await page.$('#consent-box')).click();
      await sleep(1000);
      await page.click('#submit-btn');
      // 2. Wait for matched status + offers
      await page.waitForFunction(() => document.body.innerText.includes('Ranked offers'), { timeout: 30000 })
        .catch(() => errs.push('demo: tracker "Ranked offers" never appeared'));
      await sleep(1500);
      const reqId = await page.evaluate(() => {
        const m = document.body.innerText.match(/R-[0-9a-f]{10,}/);
        return m ? m[0] : null;
      });
      ctx.reqId = reqId;
      log(`[demo] request id: ${reqId}`);
      const trackerTop = await page.evaluate(() => {
        const el = [...document.querySelectorAll('h2,h3,div,section')].find((e) => e.innerText && e.innerText.startsWith('Live tracker'));
        return el ? el.getBoundingClientRect().top + window.scrollY : 0;
      });
      await scrollTo(page, Math.max(0, trackerTop - 40), 2500);
      await sleep(6000);
      const matchedText = await page.evaluate(() => document.body.innerText.includes('Matched'));
      log(`[demo] tracker shows Matched: ${matchedText}`);

      // 3. Supplier stock list
      await gotoPage(page, '/supplier', errs);
      await sleep(1500);
      await page.click('input[name=supplier_id]');
      await page.type('input[name=supplier_id]', 'S-001', { delay: 120 });
      await sleep(600);
      await page.click('button[type=submit]');
      await sleep(4000);
      await slowScrollDown(page, 170, null, 0);
      await sleep(2000);

      // 4. Ops dashboard shows the new request
      await gotoPage(page, '/ops', errs);
      await sleep(3000);
      if (reqId) {
        await page.click('input[type=search]');
        await page.type('input[type=search]', reqId, { delay: 60 });
        await sleep(1500);
      }
      const tableTop = await page.evaluate(() => {
        const el = [...document.querySelectorAll('input[type=search]')][0];
        return el ? el.getBoundingClientRect().top + window.scrollY - 80 : 0;
      });
      await scrollTo(page, Math.max(0, tableTop), 2500);
      await sleep(4000);
      const inOps = await page.evaluate((id) => (id ? document.body.innerText.includes(id) : false), reqId);
      log(`[demo] new request visible in /ops table: ${inOps}`);
      if (!inOps) errs.push('demo: request id not found in /ops table');
    },
  },
};

async function recordClip(browser, name) {
  const sc = scenarios[name];
  const dir = path.join(FRAMES, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const errs = [];
  const ctx = {};
  log(`=== ${name} (${sc.url}) ===`);
  const page = await openPage(browser, name, errs);
  await gotoPage(page, sc.url, errs);
  await contentCheck(page, name + ' after load', errs);
  const cap = await startCapture(page, dir);
  const t0 = Date.now();
  try {
    await sc.run(page, errs, ctx);
  } catch (e) {
    errs.push(`scenario exception: ${e.message.split('\n')[0]}`);
  }
  await sleep(500);
  cap.state.stop = true;
  await cap.done;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const out = encode(name, dir, cap.state.times);
  log(`[${name}] frames=${cap.state.times.length} capture_errors=${cap.state.errors} wall=${secs}s -> ${out}`);
  if (errs.length) errs.forEach((e) => log(`[${name}] ERR ${e}`));
  else log(`[${name}] no page/console/network errors`);
  await page.close();
  return errs;
}

function writeManifest() {
  const files = fs.readdirSync(CLIPS).filter((f) => f.endsWith('.mp4')).sort();
  const manifest = files.map((f) => {
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,r_frame_rate,codec_name,pix_fmt', '-of', 'json', path.join(CLIPS, f)], { encoding: 'utf8' });
    const j = JSON.parse(r.stdout);
    const s = j.streams[0];
    return { clip: f, duration_sec: Number(Number(j.format.duration).toFixed(2)), width: s.width, height: s.height, codec: s.codec_name, pix_fmt: s.pix_fmt, fps: s.r_frame_rate, audio: false };
  });
  fs.writeFileSync(path.join(CLIPS, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

(async () => {
  const arg = process.argv[2] || 'all';
  const names = arg === 'all' ? Object.keys(scenarios) : arg.split(',');
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    defaultViewport: { width: 1280, height: 720 },
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--hide-scrollbars'],
  });
  try {
    for (const n of names) {
      await recordClip(browser, n);
    }
  } finally {
    await browser.close();
  }
  writeManifest();
  console.log('done');
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
