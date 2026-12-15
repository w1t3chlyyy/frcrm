'use strict';
// Independent cloud browser login for VK/Rutube. Phone mini-app login is not enough.
const db=require('../lib/supabase');
const session=require('../lib/browser-session');
const chrome=require('./browser-chrome');

const LOGIN_URL={
 instagram:'https://www.instagram.com/accounts/login/',
 threads:'https://www.threads.net/login',
 vk:'https://vk.com/',
 rutube:'https://rutube.ru/login/',
};

async function saveAccount(owner,platform,storageState,username,store){
 const box=session.sealState(storageState,{owner,platform});
 const row={owner_tg:owner,platform,account_key:'main',remote_id:'main',username:String(username||platform).slice(0,150),token_box:box,token_expires_at:null,connected_at:new Date().toISOString()};
 const filter={owner_tg:`eq.${owner}`,platform:`eq.${platform}`,account_key:'eq.main'};
 const existing=await store.select('crm_social_accounts',{...filter,select:'id',limit:1});
 if(existing.length)await store.update('crm_social_accounts',row,filter);else await store.insert('crm_social_accounts',[row]);
}

async function detectChallenge(page,platform){
 const url=page.url();
 const text=await page.locator('body').innerText().catch(()=>'');
 const codeInput=await page.locator('input[name*="code"],input[autocomplete="one-time-code"],input[aria-label*="код" i],input[placeholder*="код" i]').count().catch(()=>0);
 if(/captcha|hcaptcha|recaptcha/i.test(url)||await page.locator('iframe[src*="captcha" i],iframe[src*="recaptcha" i],[class*="captcha" i]').count().catch(()=>0))return 'awaiting_captcha';
 if(platform==='vk' && (/act=authcheck|authcheck_code|two.?factor|2fa|otp/i.test(url+text)||codeInput))return 'awaiting_2fa';
 if(/otp|2fa|код подтверждения|verification code/i.test(text)&&codeInput)return 'awaiting_2fa';
 return null;
}

async function isLoggedIn(page,platform){
 const cookies=await page.context().cookies().catch(()=>[]);
 if(platform==='vk'){
  await page.goto('https://vk.com/',{waitUntil:'domcontentloaded'}).catch(()=>{});
  if(cookies.some(c=>c.name==='remixsid'||c.name==='remixnsid'))return true;
  return !!(await page.locator('#top_profile_link, [data-testid="leftmenuitem-user"], .TopNavBtn__profile').count().catch(()=>0));
 }
 if(platform==='instagram'){
  await page.goto('https://www.instagram.com/',{waitUntil:'domcontentloaded'}).catch(()=>{});
  if(cookies.some(c=>c.name==='sessionid'&&/instagram|\.instagram\.com$/i.test(c.domain)))return true;
  return !!(await page.locator('a[href*="/accounts/edit"],a[href*="/direct/"],svg[aria-label*="Profile"],svg[aria-label*="Профиль"]').count().catch(()=>0));
 }
 if(platform==='threads'){
  await page.goto('https://www.threads.net/',{waitUntil:'domcontentloaded'}).catch(()=>{});
  if(cookies.some(c=>/sessionid|ig_did|ds_user_id/i.test(c.name)))return true;
  return !!(await page.locator('a[href*="/activity"],a[href*="/settings"],button:has-text("New thread"),button:has-text("Новая ветка")').count().catch(()=>0));
 }
 await page.goto('https://rutube.ru/',{waitUntil:'domcontentloaded'}).catch(()=>{});
 if(cookies.some(c=>/auth|token|session/i.test(c.name)&&c.value.length>8)){
  const hasUser=await page.locator('[class*="avatar"],[data-testid*="avatar"],a[href*="/profile"]').count().catch(()=>0);
  if(hasUser)return true;
 }
 return false;
}

async function fillLogin(page,platform,login,password){
 if(platform==='vk'){
  await page.goto('https://vk.com/',{waitUntil:'domcontentloaded'});
  // New VK login may redirect to id.vk.com
  const email=page.locator('input[name="login"],input[name="email"],input[type="tel"],input[type="text"]').first();
  await email.waitFor({state:'visible',timeout:20000});
  await email.fill(login);
  const next=page.locator('button[type="submit"],button:has-text("Войти"),button:has-text("Continue"),button:has-text("Далее")').first();
  if(await next.count())await next.click().catch(()=>{});
  const pass=page.locator('input[name="password"],input[type="password"]').first();
  await pass.waitFor({state:'visible',timeout:20000});
  await pass.fill(password);
  await page.locator('button[type="submit"],button:has-text("Войти"),button:has-text("Continue")').first().click();
  await page.waitForTimeout(3000);
  return;
 }
 await page.goto(LOGIN_URL[platform]||LOGIN_URL.rutube,{waitUntil:'domcontentloaded'});
 const user=page.locator('input[name="username"],input[name="login"],input[name="email"],input[type="email"],input[type="tel"],input[type="text"]').first();
 await user.waitFor({state:'visible',timeout:30000});
 await user.fill(login);
 const next=page.locator('button[type="submit"],button:has-text("Войти"),button:has-text("Continue"),button:has-text("Далее"),button:has-text("Продолжить")').first();
 if(await next.count())await next.click().catch(()=>{});
 const passwordInput=page.locator('input[name="password"],input[type="password"]').first();
 await passwordInput.waitFor({state:'visible',timeout:30000});
 await passwordInput.fill(password);
 await page.locator('button[type="submit"],button:has-text("Войти"),button:has-text("Continue"),button:has-text("Продолжить")').first().click().catch(()=>{});
 await page.waitForTimeout(3000);
}

async function submitCode(page,platform,code){
 const input=page.locator('input[name*="code"],input[autocomplete="one-time-code"],input[type="tel"],input[type="text"]').first();
 await input.waitFor({state:'visible',timeout:15000});
 await input.fill(code);
 await page.locator('button[type="submit"],button:has-text("Подтвердить"),button:has-text("Continue"),button:has-text("Далее")').first().click().catch(()=>{});
 await page.waitForTimeout(3000);
}

async function processTicket(ticket,{store=db,browser=chrome,openCred=session.openCredential,openCode=session.openCode,now=Date.now()}={}){
 const owner=Number(ticket.owner_tg),platform=ticket.platform;
 if(!Number.isSafeInteger(owner)||owner<=0||!['instagram','threads','vk','rutube'].includes(platform))throw new Error('invalid_ticket');
 let stage='start';
 try{
  if(ticket.storage_box){
   // Cookie/import path: verify and promote.
   const state=session.openState(ticket.storage_box,{owner,platform});
   const ok=await browser.withPage(async(page)=>{
    return isLoggedIn(page,platform);
   },{storageState:state});
   if(!ok)throw new Error('session_invalid');
   await saveAccount(owner,platform,state,platform,store);
   await store.update('crm_social_browser_logins',{status:'connected',credential_box:null,code_box:null,error_code:null,updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`});
   return {status:'connected'};
  }
  if(!ticket.credential_box)throw new Error('missing_credentials');
  const cred=openCred(ticket.credential_box,{owner,platform});
  const result=await browser.withPage(async(page,context)=>{
   if(ticket.status==='awaiting_2fa'||(ticket.code_box&&ticket.error_code==='awaiting_2fa')){
    // Re-open is imperfect after reclaim; prefer code on a fresh login when possible.
   }
   stage='login';
   await fillLogin(page,platform,cred.login,cred.password);
   let challenge=await detectChallenge(page,platform);
   if(challenge==='awaiting_2fa'){
    if(!ticket.code_box){
     await store.update('crm_social_browser_logins',{status:'awaiting_2fa',error_code:'awaiting_2fa',updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`,status:'eq.processing'});
     return {status:'awaiting_2fa'};
    }
    stage='2fa';
    await submitCode(page,platform,openCode(ticket.code_box,{owner,platform}));
    challenge=await detectChallenge(page,platform);
   }
   if(challenge==='awaiting_captcha'){
    await store.update('crm_social_browser_logins',{status:'awaiting_captcha',error_code:'awaiting_captcha',updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`});
    return {status:'awaiting_captcha'};
   }
   if(challenge==='awaiting_2fa'){
    await store.update('crm_social_browser_logins',{status:'awaiting_2fa',error_code:'awaiting_2fa',updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`});
    return {status:'awaiting_2fa'};
   }
   stage='verify';
   const logged=await isLoggedIn(page,platform);
   if(!logged)throw new Error('login_failed');
   const storageState=JSON.stringify(await context.storageState());
   return {status:'connected',storageState};
  });
  if(result.status!=='connected')return result;
  await saveAccount(owner,platform,result.storageState,platform,store);
  await store.update('crm_social_browser_logins',{status:'connected',credential_box:null,code_box:null,storage_box:null,error_code:null,updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`});
  return {status:'connected'};
 }catch(error){
  const code=['session_invalid','missing_credentials','login_failed','playwright_not_installed','chromium_not_found'].includes(error?.message)?error.message:(stage==='2fa'?'2fa_failed':'login_failed');
  await store.update('crm_social_browser_logins',{status:'failed',error_code:code,credential_box:null,code_box:null,updated_at:new Date(now).toISOString()},{id:`eq.${ticket.id}`}).catch(()=>{});
  return {status:'failed',errorCode:code};
 }
}

async function tick({store=db}={}){
 const rows=await store.rpc('crm_social_browser_login_claim',{p_now:new Date().toISOString()});
 const ticket=Array.isArray(rows)?rows[0]:null;
 if(!ticket)return {status:'idle'};
 return processTicket(ticket,{store});
}

module.exports={processTicket,tick,isLoggedIn,detectChallenge,fillLogin,saveAccount};
