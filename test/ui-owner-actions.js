const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/local/bin/chromium',args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:390,height:844}});let seen=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message)); await page.route('https://telegram.org/**',r=>r.abort());
 const state={ok:true,me:{tg_id:1,name:'Тимур Абрамов',role:'owner'},members:[{tg_id:1,name:'Тимур',role:'owner',is_active:true,share:50},{tg_id:2,name:'Мария',role:'member',is_active:true,share:50},{tg_id:3,name:'Отключённый',role:'member',is_active:false,share:0}],plans:[{id:2,name:'Premium',price:3150,piggy_amount:300}],accrual:{total:0,earned:0,spent:0,sales:0},myTasks:[],tasksAll:[],recentSales:[],monthSales:[],monthSalesCount:0,piggy:1000,bank:1000,bankTx:[],myPayouts:[],pendingPayouts:[],invites:[]};
 await page.route('**/api/miniapp',async r=>{const x=r.request().postDataJSON();seen.push(x);if(x.action!=='state')await new Promise(resolve=>setTimeout(resolve,150));await r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(x.action==='state'?state:{ok:true,profits:[]})})});
 await page.goto('http://127.0.0.1:8766/');await page.waitForSelector('#hello:text("Тимур")');
 async function act(action,click){await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/miniapp') && r.request().postDataJSON().action===action),click()]);}
 await page.getByText('Продана подписка',{exact:true}).click();await page.fill('#saleBuyer','Тест');await act('record_sale',()=>page.getByText('Зафиксировать',{exact:true}).click());await page.getByText('Отлично',{exact:true}).click();
 await page.click('[data-view="v-bank"]');await page.locator('#bankActions button').first().click();await page.fill('#exAmount','12.35');await page.fill('#exTitle','Тестовый расход');
 if(await page.locator('#exMember option[value="3"]').count()) errors.push('inactive member in expense');
 await act('add_expense',()=>page.getByText('Записать расход',{exact:true}).click());
 await page.locator('#bankActions button').last().click();await page.fill('#pgAmount','10');await page.fill('#pgTitle','Проверка');await act('piggy_out',()=>page.getByText('Списать',{exact:true}).click());
 await page.click('[data-view="v-tasks"]');await page.locator('#btnNewTask').click();await page.fill('#ntTitle','Проверка');if(await page.locator('#ntAssignee option[value="3"]').count())errors.push('inactive assignee visible');await page.selectOption('#ntAssignee','2');await act('create_task',()=>page.getByText('Создать задачу',{exact:true}).click());
 await page.click('[data-view="v-profile"]');await page.getByText('Отключённый',{exact:true}).click();if(await page.locator('#mActive').isChecked())errors.push('inactive member shown active');await page.locator('.sheet.on .switch i').click();await act('update_member',()=>page.getByText('Сохранить',{exact:true}).click());
 if(!seen.some(x=>x.action==='record_sale' && x.payload.buyer==='Тест' && x.payload.plan_id===2))errors.push('sale payload');
 if(!seen.some(x=>x.action==='add_expense' && x.payload.amount===12.35))errors.push('expense payload');
 if(!seen.some(x=>x.action==='piggy_out' && x.payload.amount===10))errors.push('piggy payload');
 if(!seen.some(x=>x.action==='create_task' && x.payload.assignee_tg===2))errors.push('task payload');
 if(!seen.some(x=>x.action==='update_member' && x.payload.tg_id===3 && x.payload.is_active===true))errors.push('member restore payload');
 if(errors.length)throw new Error(errors.join('; '));console.log('owner sale, expense, piggy, task and member actions: OK (mock API)');await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
