const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/local/bin/chromium',args:['--no-sandbox']});
 for(const size of [{name:'mobile',viewport:{width:390,height:844}},{name:'desktop',viewport:{width:1280,height:800}}]){
  for(const scenario of ['missing','invalid','valid']){
   const page=await browser.newPage({viewport:size.viewport}),errors=[];let sent;
   page.on('pageerror',e=>errors.push(e.message));
   if(scenario!=='missing')await page.addInitScript(()=>{window.Telegram={WebApp:{initData:'signed-test-data',ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},onEvent(){},BackButton:{onClick(){}}}}});
   await page.route('https://telegram.org/**',r=>r.abort());
   await page.route('**/api/miniapp',async r=>{sent=r.request().headers()['x-init-data'];let data;
    if(scenario==='valid')data={ok:true,me:{tg_id:1,name:'Пользователь',role:'member'},plans:[],accrual:{total:1,earned:1,spent:0,sales:0},myTasks:[],recentSales:[],monthSales:[],monthSalesCount:0,piggy:0,bank:0,bankTx:[],myPayouts:[]};
    else data={ok:false,error:'unauthorized',code:scenario==='missing'?'INIT_DATA_MISSING':'INIT_DATA_INVALID'};
    await r.fulfill({status:scenario==='valid'?200:401,contentType:'application/json',body:JSON.stringify(data)});
   });
   await page.goto('http://127.0.0.1:8766/');
   if(scenario==='valid'){
    await page.waitForSelector('#hello:text("Пользователь")');if(sent!=='signed-test-data')errors.push('initData was not forwarded');
    const assets=await page.evaluate(()=>['#v-home','#v-bank','#v-tasks','#v-profile'].map(x=>document.querySelector(x+' picture source[type="image/webp"]')?.getAttribute('srcset')));
    if(new Set(assets).size!==assets.length)errors.push('duck animations reused between views');
    await page.click('[data-view="v-bank"]');await page.waitForTimeout(400);await page.screenshot({path:`test/${size.name}-bank-new.png`});
   }else{
    await page.waitForSelector('#joinGate.on');const text=await page.locator('#joinGate').innerText();
    if(scenario==='missing' && (!text.includes('/start') || !text.includes('кнопкой')))errors.push('missing launch guidance');
    if(scenario==='invalid' && !text.includes('проверить данные'))errors.push('invalid signature guidance');
    if(scenario==='missing')await page.screenshot({path:`test/${size.name}-auth-gate.png`});
   }
   if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))errors.push('horizontal overflow');
   if(errors.length)throw Error(`${size.name} ${scenario}: ${errors.join('; ')}`);console.log(`${size.name} ${scenario}: OK`);await page.close();
  }
 }
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
