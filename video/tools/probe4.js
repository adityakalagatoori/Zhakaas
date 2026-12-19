const puppeteer = require('puppeteer-core');
const BASE = 'https://sparesetu-ashen.vercel.app';
(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', defaultViewport: { width: 1280, height: 720 }, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('PAGE ERR', e.message));
  page.on('console', m => { if (m.type()==='error') console.log('CONSOLE', m.text()); });
  await page.goto(BASE + '/supplier', { waitUntil: 'networkidle2' });
  console.log('BEFORE:', (await page.evaluate(() => document.body.innerText)).slice(0,400));
  await page.click('button[type=submit]');
  await new Promise(r => setTimeout(r, 4000));
  const t = await page.evaluate(() => document.body.innerText);
  console.log('AFTER:', t.slice(0, 1500));
  console.log('BTNS', await page.$$eval('button,input[type=file],a', b => b.map(x => (x.tagName+' '+x.textContent.trim().slice(0,30)+' '+(x.type||'')) )));
  await page.goto(BASE + '/ops', { waitUntil: 'networkidle2' });
  const o = await page.evaluate(() => document.body.innerText);
  console.log('OPS:', o.slice(0, 1200));
  await browser.close();
})();
