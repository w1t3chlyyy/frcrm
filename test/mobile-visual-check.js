// Run with Playwright installed and an HTTP server for public/ at 127.0.0.1:8766.
const { chromium, devices } = require('playwright');
(async () => {
 const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/local/bin/chromium', args:['--no-sandbox'] });
 for (const [name, device] of [['iPhone viewport',devices['iPhone 13']], ['Android viewport',devices['Pixel 7']]]) {
  for (const motion of ['no-preference','reduce']) {
   const context = await browser.newContext({ ...device, reducedMotion: motion });
   const page = await context.newPage();
   await page.route('https://telegram.org/**', r=>r.abort());
   await page.route('**/api/miniapp', r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:false,error:'unauthorized'})}));
   await page.goto('http://127.0.0.1:8766/');
   const result = await page.evaluate(async () => {
    const checks=[];
    for(let n=1;n<=5;n++) {
      const picture=document.createElement('picture');
      const asset=n===1?'mini_1':`duck_${n}`;
      picture.innerHTML=`<source media="(prefers-reduced-motion: reduce)" srcset="/animations/${asset}.png"><source type="image/webp" srcset="/animations/${asset}.webp"><img src="/animations/${asset}.png">`;
      document.body.append(picture);
      const image=picture.querySelector('img'); await image.decode();
      const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;
      const cx=c.getContext('2d');cx.drawImage(image,0,0);
      const data=cx.getImageData(0,0,c.width,c.height).data;
      checks.push({src:image.currentSrc, width:c.width, alpha:data[3]});picture.remove();
    }
    return { checks, overflow: document.documentElement.scrollWidth > innerWidth };
   });
   for(const c of result.checks) if(!c.width || c.alpha!==0 || !c.src.endsWith(motion==='reduce'?'.png':'.webp')) throw new Error(`${name} ${motion}: ${JSON.stringify(c)}`);
   if(result.overflow) throw new Error(`${name}: horizontal overflow`);
   console.log(`${name}, ${motion}: all 5 images decoded, transparent corners, no overflow`);
   await context.close();
  }
 }
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
