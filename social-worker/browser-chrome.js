'use strict';
// Headless Chromium launcher for VK/Rutube. Experimental: free 0.5GB Railway is tight.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

function chromiumPath(env=process.env){
 const candidates=[env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,env.CHROMIUM_PATH,'/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean);
 for(const c of candidates){try{if(fs.existsSync(c))return c;}catch{}}
 return null;
}

async function launch({storageState,headless=true}={}){
 let playwright;
 try{playwright=require('playwright-core');}
 catch{throw new Error('playwright_not_installed');}
 const executablePath=chromiumPath();
 if(!executablePath)throw new Error('chromium_not_found');
 const browser=await playwright.chromium.launch({
  executablePath,
  headless,
  args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--single-process','--no-zygote'],
 });
 const context=await browser.newContext({
  storageState: storageState?JSON.parse(storageState):undefined,
  userAgent:'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  locale:'ru-RU',
  viewport:{width:1280,height:720},
 });
 context.setDefaultTimeout(45000);
 return {browser,context};
}

async function withPage(fn,{storageState}={}){
 const {browser,context}=await launch({storageState});
 const page=await context.newPage();
 try{return await fn(page,context);}
 finally{await context.close().catch(()=>{});await browser.close().catch(()=>{});}
}

function tempVideo(bytes,ext='mp4'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crm-social-'));
 const file=path.join(dir,`video.${ext}`);
 fs.writeFileSync(file,bytes);
 return {dir,file,cleanup:()=>{try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}};
}

module.exports={launch,withPage,chromiumPath,tempVideo};
