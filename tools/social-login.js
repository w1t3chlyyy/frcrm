#!/usr/bin/env node
'use strict';

// Local browser handoff. The remote Railway browser cannot be shown to a user,
// so authentication is completed in a local Chromium and its storageState is
// then imported into the CRM.
const fs=require('node:fs');
const path=require('node:path');
const readline=require('node:readline');
const {chromium}=require('playwright-core');

const args=process.argv.slice(2);
const platform=String(args.find(x=>!x.startsWith('--'))||'').toLowerCase();
const targets={
  vk:{url:'https://vk.com/login',file:'storage-state-vk.json'},
  rutube:{url:'https://rutube.ru/login/',file:'storage-state-rutube.json'},
  instagram:{url:'https://www.instagram.com/accounts/login/',file:'storage-state-instagram.json'},
  threads:{url:'https://www.threads.net/login',file:'storage-state-threads.json'},
};
if(!targets[platform]){
  console.error('Использование: node tools/social-login.js vk|rutube|instagram|threads [--out путь.json]');
  process.exit(2);
}

const outIndex=args.indexOf('--out');
const outputFile=outIndex>=0&&args[outIndex+1]
  ? path.resolve(args[outIndex+1])
  : path.resolve(targets[platform].file);
const candidates=[
  process.env.CHROMIUM_PATH,
  process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Google','Chrome','Application','chrome.exe'),
  process.env.PROGRAMFILES&&path.join(process.env.PROGRAMFILES,'Google','Chrome','Application','chrome.exe'),
  process.env['PROGRAMFILES(X86)']&&path.join(process.env['PROGRAMFILES(X86)'],'Google','Chrome','Application','chrome.exe'),
  process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Chromium','Application','chrome.exe'),
  '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const executable=candidates.find(fs.existsSync);
if(!executable){
  console.error('Не найден Chromium. Укажите CHROMIUM_PATH.');
  process.exit(2);
}

function waitForEnter(){
  return new Promise(resolve=>{
    const rl=readline.createInterface({input:process.stdin,output:process.stdout});
    rl.question('\nПосле входа, 2FA и капчи нажмите Enter здесь.\n',()=>{
      rl.close();
      resolve();
    });
  });
}

(async()=>{
  const browser=await chromium.launch({
    headless:false,
    executablePath:executable,
    args:['--disable-dev-shm-usage'],
  });
  const context=await browser.newContext({locale:'ru-RU',viewport:{width:1365,height:850}});
  const page=await context.newPage();
  await page.goto(targets[platform].url,{waitUntil:'domcontentloaded',timeout:60000}).catch(()=>{});
  console.log(`Открылся ${platform} в отдельном окне Chromium.`);
  console.log('Пройдите регистрацию/вход вручную. Пароль этим скриптом не сохраняется.');
  await waitForEnter();
  const state=await context.storageState();
  if(!Array.isArray(state.cookies)||!state.cookies.length){
    throw new Error('Браузер не вернул cookies. Убедитесь, что вход завершён.');
  }
  fs.mkdirSync(path.dirname(outputFile),{recursive:true});
  fs.writeFileSync(outputFile,JSON.stringify(state,null,2),'utf8');
  await browser.close();
  console.log(`Готово: ${outputFile}`);
  console.log('Загрузите этот JSON в CRM через «Импорт browser-сессии».');
})().catch(err=>{
  console.error(err.message);
  process.exit(1);
});
