'use strict';
// Experimental VK Clips / Rutube upload via cloud Chromium + saved storageState.
const queue=require('../lib/social-queue');
const session=require('../lib/browser-session');
const mediaLib=require('./media');
const chrome=require('./browser-chrome');

async function downloadMedia(m,media,request){
 await media.stage(m);
 const fileUrl=await media.signed(m);
 const resp=await request(fileUrl,{redirect:'manual',signal:AbortSignal.timeout(120000)});
 if(!resp.ok||!resp.body)throw new Error('storage_download_failed');
 let size=0,parts=[];for await(const chunk of resp.body){size+=chunk.length;if(size>media.MAX)throw new Error('file_too_large');parts.push(Buffer.from(chunk));}
 if(size!==m.file_size)throw new Error('storage_size_mismatch');
 return Buffer.concat(parts,size);
}

async function uploadVk(page,filePath,caption){
 // Best-effort selectors; VK UI changes. Prefer clips creator if available.
 await page.goto('https://vk.com/clips',{waitUntil:'domcontentloaded'});
 await page.waitForTimeout(2000);
 // Try direct clip creation URLs used historically.
 const tryUrls=['https://vk.com/clips/create','https://vk.com/clip_create','https://vk.com/video'];
 for(const u of tryUrls){
  await page.goto(u,{waitUntil:'domcontentloaded'}).catch(()=>{});
  const input=page.locator('input[type="file"]').first();
  if(await input.count()){await input.setInputFiles(filePath);break;}
 }
 const fileInput=page.locator('input[type="file"]').first();
 if(!(await fileInput.count()))throw new Error('vk_upload_ui_changed');
 // Caption
 const area=page.locator('textarea,div[contenteditable="true"]').first();
 if(await area.count()){
  try{await area.fill(caption);}catch{await area.click();await page.keyboard.type(caption.slice(0,4000),{delay:5});}
 }
 const publish=page.locator('button:has-text("Опубликовать"),button:has-text("Publish"),button:has-text("Готово"),button:has-text("Отправить")').first();
 if(!(await publish.count()))throw new Error('vk_publish_ui_changed');
 await publish.click();
 await page.waitForTimeout(8000);
 const url=page.url();
 return {remoteId:url.slice(0,200),remoteUrl:url.startsWith('https://')?url:null};
}

async function uploadRutube(page,filePath,caption){
 const urls=['https://studio.rutube.ru/','https://rutube.ru/create/','https://rutube.ru/profile/video/'];
 let attached=false;
 for(const u of urls){
  await page.goto(u,{waitUntil:'domcontentloaded'}).catch(()=>{});
  const input=page.locator('input[type="file"]').first();
  if(await input.count()){await input.setInputFiles(filePath);attached=true;break;}
 }
 if(!attached)throw new Error('rutube_upload_ui_changed');
 await page.waitForTimeout(3000);
 const title=caption.split(/\r?\n/).map(s=>s.trim()).find(Boolean)||'Видео';
 const titleBox=page.locator('input[name*="title"],input[placeholder*="Назван"],textarea[name*="title"]').first();
 if(await titleBox.count())await titleBox.fill(title.slice(0,100)).catch(()=>{});
 const desc=page.locator('textarea[name*="description"],textarea[placeholder*="Описан"],div[contenteditable="true"]').first();
 if(await desc.count()){
  try{await desc.fill(caption.slice(0,5000));}catch{await desc.click();await page.keyboard.type(caption.slice(0,2000),{delay:5});}
 }
 const publish=page.locator('button:has-text("Опубликовать"),button:has-text("Загрузить"),button:has-text("Publish"),button:has-text("Сохранить")').first();
 if(!(await publish.count()))throw new Error('rutube_publish_ui_changed');
 await publish.click();
 await page.waitForTimeout(10000);
 const url=page.url();
 return {remoteId:url.slice(0,200),remoteUrl:url.startsWith('https://')?url:null};
}

async function execute(job,{store,media=mediaLib,browser=chrome,openState=session.openState,request=fetch}={}){
 let stage='preparing',tmp=null;
 try{
  const owner=Number(job.owner_tg),platform=job.platform;
  if(!['vk','rutube'].includes(platform))throw new Error('unsupported');
  const account=(await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:`eq.${platform}`,account_key:`eq.${job.account_key}`,select:'token_box,username',limit:1}))[0];
  if(!account)throw new Error('not_connected');
  const m=(await store.select('crm_social_media',{id:`eq.${job.media_key}`,owner_tg:`eq.${owner}`,limit:1}))[0];
  if(!m)throw new Error('missing_video');
  const bytes=await downloadMedia(m,media,request);
  const ext=(String(m.mime_type).split('/')[1]||'mp4').replace(/[^a-z0-9]/gi,'')||'mp4';
  tmp=browser.tempVideo(bytes,ext);
  const storageState=openState(account.token_box,{owner,platform});
  stage='uploading';
  const result=await browser.withPage(async(page)=>{
   // Session check first — never upload while logged out.
   await page.goto(platform==='vk'?'https://vk.com/':'https://rutube.ru/',{waitUntil:'domcontentloaded'});
   const cookies=await page.context().cookies();
   if(platform==='vk' && !cookies.some(c=>c.name==='remixsid'||c.name==='remixnsid'))throw new Error('session_expired');
   return platform==='vk'?uploadVk(page,tmp.file,job.body):uploadRutube(page,tmp.file,job.body);
  },{storageState});
  const patch={status:'published',remoteId:result.remoteId||'ok'};
  if(result.remoteUrl)try{patch.remoteUrl=result.remoteUrl;}catch{}
  await queue.finish(job.id,patch,store);
  try{await media.cleanupIfDone(m,{store});}catch{}
  return {status:'published'};
 }catch(error){
  const status=stage==='uploading'?'uncertain':'failed';
  const errorCode=['not_connected','missing_video','session_expired','vk_upload_ui_changed','rutube_upload_ui_changed','playwright_not_installed','chromium_not_found'].includes(error?.message)?error.message:(stage==='uploading'?'publish_needs_review':'prepare_failed');
  try{await queue.finish(job.id,{status,errorCode},store);}catch{}
  return {status,errorCode};
 }finally{if(tmp)tmp.cleanup();}
}

module.exports={execute,uploadVk,uploadRutube,downloadMedia};