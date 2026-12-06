const {chromium}=require('playwright');
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/local/bin/chromium',headless:true,args:['--no-sandbox']});
const state={ok:true,me:{name:'Тимур Абрамов',tg_id:1,username:'timur',role:'owner',bank_details:'СБП · телефон'},members:[{tg_id:1,name:'Тимур Абрамов',role:'owner',share:50},{tg_id:2,name:'Мария Иванова',role:'member',share:50}],plans:[{id:1,name:'Start',price:990,piggy_amount:100},{id:2,name:'Premium',price:3150,piggy_amount:300}],plansSource:'app_settings',invites:[],accrual:{total:14250,earned:15250,spent:1000,sales:5},myTasks:[{id:10,title:'Проверить подписки',status:'open',needs_report:false,assignee_tg:1,deadline:null}],tasksAll:[{id:10,title:'Проверить подписки',status:'open',needs_report:false,assignee_tg:1,deadline:null}],recentSales:[{id:1,plan_name:'Premium',buyer_name:'Александр',amount:3150,created_at:new Date().toISOString()}],monthSales:[{id:1,plan_name:'Premium',buyer_name:'Александр',amount:3150,created_at:new Date().toISOString()}],monthSalesCount:5,monthSalesSum:15750,piggy:8300,bank:42800,bankTx:[{type:'income',title:'Подписка Premium',amount:3150,created_at:new Date().toISOString()}],myPayouts:[],pendingPayouts:[]};
for(const size of [{name:'mobile',width:390,height:844},{name:'desktop',width:1280,height:800}]){
 const page=await browser.newPage({viewport:{width:size.width,height:size.height},deviceScaleFactor:1});
 const errors=[]; page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://telegram.org/**',r=>r.abort());
 await page.route('**/api/miniapp',async r=>{const action=r.request().postDataJSON().action; await r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(action==='state'?state:{ok:true})})});
 await page.goto('http://127.0.0.1:8766/',{waitUntil:'domcontentloaded'}); await page.waitForSelector('#hello:text("Тимур")');
 for(const view of ['v-home','v-plans','v-bank','v-tasks','v-profile']){
  await page.click(`[data-view="${view}"]`); await page.waitForTimeout(400); await page.screenshot({path:`test/${size.name}-${view}.png`,fullPage:true});
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth); if(overflow)errors.push(`${view} horizontal overflow`);
 }
 await page.click('[data-view="v-home"]'); await page.getByText('Продана подписка',{exact:true}).click(); await page.waitForTimeout(400); await page.screenshot({path:`test/${size.name}-sheet.png`});
 if(!await page.locator('#salePlan').isVisible()) errors.push('sale sheet not visible');
 await page.click('#sheetBg',{position:{x:5,y:5}}); await page.click('[data-view="v-tasks"]'); await page.getByText('Выполнено',{exact:true}).click();
 if(errors.length) throw new Error(size.name+': '+errors.join('; ')); console.log(size.name,'OK'); await page.close();
}
await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
