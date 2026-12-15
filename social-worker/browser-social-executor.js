'use strict';
// Chromium publishing for Instagram Reels and Threads browser sessions.
const fs=require('node:fs');
const queue=require('../lib/social-queue');
const session=require('../lib/browser-session');
const mediaLib=require('./media');
const chrome=require('./browser-chrome');
const {isLoggedIn}=require('./browser-login');
async function bytesFor(m,media,request){await media.stage(m);const url=await media.signed(m);const r=await request(url,{redirect:'manual',signal:AbortSignal.timeout(120000)});if(!r.ok)throw new Error('storage_download_failed');const parts=[];let n=0;for await(const c of r.body){n+=c.length;if(n>media.MAX)throw new Error('file_too_large');parts.push(Buffer.from(c));}if(n!==m.file_size)throw new Error('storage_size_mismatch');return Buffer.concat(parts,n);}
async function instagram(page,file,caption){
 await page.goto('https://www.instagram.com/create/reel/',{waitUntil:'domcontentloaded'});await page.waitForTimeout(2500);
 const input=page.locator('input[type=file]').first();if(!await input.count())throw new Error('instagram_upload_ui_changed');await input.setInputFiles(file);await page.waitForTimeout(2500);
 const next=page.getByRole('button',{name:/next|далее/i}).first();if(await next.count())await next.click().catch(()=>{});await page.waitForTimeout(1200);if(await next.count())await next.click().catch(()=>{});
 const cap=page.locator('textarea,div[contenteditable=true]').first();if(await cap.count()){try{await cap.fill(caption.slice(0,2200));}catch{}}
 const share=page.getByRole('button',{name:/share|поделиться|опубликовать/i}).first();if(!await share.count())throw new Error('instagram_publish_ui_changed');await share.click();await page.waitForTimeout(8000);return {remoteId:page.url().slice(0,200),remoteUrl:page.url()};
}
async function threads(page,caption){
 await page.goto('https://www.threads.net/',{waitUntil:'domcontentloaded'});await page.waitForTimeout(2500);
 const open=page.getByRole('button',{name:/new thread|новая ветка|создать|опубликовать/i}).first();
 if(await open.count())await open.click().catch(()=>{});
 else {
  const trigger=page.getByText(/что нового\?/i).first();
  if(await trigger.count())await trigger.click().catch(()=>{});
 }
 await page.waitForTimeout(1200);
 const editor=page.locator('textarea:visible,div[contenteditable="true"]:visible,[role="textbox"]:visible').first();
 if(!await editor.count())throw new Error('threads_publish_ui_changed');
 try{await editor.fill(caption.slice(0,500));}catch{await editor.click();await page.keyboard.type(caption.slice(0,500));}
 const post=page.getByRole('button',{name:/post|опубликовать|поделиться/i}).last();
 if(!await post.count())throw new Error('threads_publish_ui_changed');
 await post.click();await page.waitForTimeout(6000);return {remoteId:page.url().slice(0,200),remoteUrl:page.url()};
}
async function execute(job,{store,request=fetch,media=mediaLib,browser=chrome}={} ){
 let stage='preparing',tmp=null;try{const owner=Number(job.owner_tg);const acc=(await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:`eq.${job.platform}`,account_key:`eq.${job.account_key}`,select:'token_box,remote_id',limit:1}))[0];if(!acc||acc.remote_id!=='main')throw new Error('not_browser_session');const m=job.kind==='video'?(await store.select('crm_social_media',{id:`eq.${job.media_key}`,owner_tg:`eq.${owner}`,limit:1}))[0]:null;if(job.kind==='video'&&!m)throw new Error('missing_video');if(m){tmp=browser.tempVideo(await bytesFor(m,media,request),(String(m.mime_type).split('/')[1]||'mp4'));}
 const state=session.openState(acc.token_box,{owner,platform:job.platform});stage='checking_session';const result=await browser.withPage(async page=>{
  if(!await isLoggedIn(page,job.platform))throw new Error('session_expired');
  stage='publishing';
  return job.platform==='instagram'?instagram(page,tmp.file,job.body):threads(page,job.body);
 },{storageState:state});await queue.finish(job.id,{status:'published',remoteId:result.remoteId,remoteUrl:result.remoteUrl},store);if(m)await media.cleanupIfDone(m,{store}).catch(()=>{});return {status:'published'};
 }catch(e){
  const status=stage==='publishing'?'uncertain':'failed';
  const errorCode=e?.message==='session_expired'?'session_expired':'browser_publish_failed';
  try{await queue.finish(job.id,{status,errorCode},store);}catch{}
  return {status,errorCode};
 }finally{tmp?.cleanup();}}
module.exports={execute};