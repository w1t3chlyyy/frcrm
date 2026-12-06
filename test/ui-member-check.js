const {chromium,devices}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/local/bin/chromium',args:['--no-sandbox']});
 const now=new Date().toISOString();
 const state={ok:true,me:{name:'Мария Иванова',tg_id:2,username:'maria',role:'member',bank_details:'СБП'},plans:[{id:1,name:'Start',price:990.5,piggy_amount:100}],accrual:{total:1234.56,earned:1234.56,spent:0,sales:1},myTasks:[{id:9,title:'Сделать отчёт',status:'open',needs_report:true,assignee_tg:2}],recentSales:[{id:1,plan_name:'Start',buyer_name:'Александр',amount:990.5,created_at:now}],monthSales:[],monthSalesCount:1,monthSalesSum:990.5,piggy:100,bank:990.5,bankTx:[],myPayouts:[{period_start:'2026-11-23',period_end:'2026-11-29',amount:1234.56,status:'pending'}]};
 for (const [name,opts] of [['mobile',devices['iPhone 13']],['desktop',{viewport:{width:1280,height:800}}]]) {
  const context=await browser.newContext(opts), page=await context.newPage(), errors=[];let actions=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://telegram.org/**',r=>r.abort());
  await page.route('**/api/miniapp',async r=>{const {action,payload}=r.request().postDataJSON();actions.push({action,payload});await r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(action==='state'?state:{ok:true})})});
  await page.goto('http://127.0.0.1:8766/');await page.waitForSelector('#hello:text("Мария")');
  if(!(await page.locator('#weekTotal').innerText()).includes('1 234,56'))errors.push('kopecks not displayed');
  if(!await page.getByText('Мои задачи',{exact:true}).isVisible())errors.push('missing member action');
  if(await page.getByText('Продана подписка',{exact:true}).count())errors.push('owner action on home');
  await page.screenshot({path:`test/${name}-member-home.png`,fullPage:true});
  await page.click('[data-view="v-plans"]');if(await page.getByText('Зафиксировать продажу',{exact:true}).count())errors.push('owner sale button visible');
  await page.click('[data-view="v-bank"]'); if(await page.locator('#bankActions').innerText())errors.push('owner bank controls visible');
  await page.click('[data-view="v-tasks"]'); if(await page.locator('#btnNewTask').isVisible())errors.push('create task button visible');
  await page.waitForTimeout(450);await page.screenshot({path:`test/${name}-member-tasks.png`,fullPage:true});
  await page.getByText('Отчитаться',{exact:true}).click();await page.fill('#reportText','Выполнено');await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/miniapp') && r.request().postDataJSON().action==='report_task'),page.getByText('Отправить владельцу',{exact:true}).click()]);
  if(!actions.some(a=>a.action==='report_task' && a.payload.task_id===9 && a.payload.text==='Выполнено'))errors.push('report not sent');
  await page.click('[data-view="v-profile"]');await page.waitForTimeout(450);if(await page.locator('#ownerZone').innerText())errors.push('owner zone visible');
  await page.screenshot({path:`test/${name}-member-profile.png`,fullPage:true});
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))errors.push('horizontal overflow');
  if(errors.length)throw new Error(`${name}: ${errors.join('; ')}`);console.log(`${name} member OK`);await context.close();
 }
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
