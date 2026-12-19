const puppeteer = require('puppeteer-core');
const BASE = 'https://sparesetu-ashen.vercel.app';
(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', defaultViewport: { width: 1280, height: 720 }, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('response', r => { if (r.url().includes('/api/')) console.log('API', r.status(), r.url()); });
  await page.goto(BASE + '/supplier', { waitUntil: 'networkidle2' });
  await page.type('input[name=supplier_id]', 'S-001');
  await page.click('button[type=submit]');
  await new Promise(r => setTimeout(r, 6000));
  console.log('URL', page.url());
  const t = await page.evaluate(() => document.body.innerText);
  console.log('AFTER:', t.slice(0, 2500));
  console.log('H', await page.evaluate(() => document.body.scrollHeight));
  await browser.close();
})();
