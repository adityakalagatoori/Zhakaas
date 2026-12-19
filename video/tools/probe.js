const puppeteer = require('puppeteer-core');
(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', defaultViewport: { width: 1280, height: 720 }, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE ERR', m.text()); });
  page.on('pageerror', e => console.log('PAGE ERR', e.message));
  for (const p of ['/', '/factory', '/supplier', '/ops', '/map', '/features', '/features/voice_order']) {
    try {
      await page.goto('https://sparesetu-ashen.vercel.app' + p, { waitUntil: 'networkidle2', timeout: 60000 });
      const info = await page.evaluate(() => ({
        title: document.title, h: document.body.scrollHeight, len: document.body.innerText.length,
        sections: document.querySelectorAll('section').length,
        inputs: [...document.querySelectorAll('input,select,textarea,button')].map(e => `${e.tagName}|${e.type||''}|${e.name||e.id||''}|${(e.innerText||e.placeholder||'').slice(0,30)}`).slice(0, 30),
        canvas: document.querySelectorAll('canvas').length
      }));
      console.log(p, JSON.stringify(info));
    } catch (e) { console.log(p, 'FAILED', e.message); }
  }
  await browser.close();
})();
