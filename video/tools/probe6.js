const puppeteer = require('puppeteer-core');
(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, defaultViewport: { width: 1280, height: 720 }, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('response', async r => { if (r.url().includes('/api/')) { let b=''; try { b = (await r.text()).slice(0,200);} catch(e){} console.log('API', r.status(), r.url(), b.replace(/\s+/g,' ')); } });
  await page.goto('https://sparesetu-ashen.vercel.app/ops', { waitUntil: 'networkidle2' });
  await new Promise(r=>setTimeout(r,2000));
  const t = await page.evaluate(() => document.body.innerText);
  console.log('HAS "no requests":', t.includes('no requests on record'), 'Live API line:', (t.match(/Live API[^\n]*/)||[''])[0]);
  await browser.close();
})();
