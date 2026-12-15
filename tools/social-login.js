#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const readline=require('node:readline');
const {chromium}=require('playwright');

const platform=String(process.argv[2]||'').toLowerCase();
const targets={
  vk:{url:'https://vk.com/login',file:'storage-state-vk.json'},
  rutube:{url:'https://rutube.ru/login/',file:'storage-state-rutube.json'},
  instagram:{url:'https://www.instagram.com/accounts/login/',file:'storage-state-instagram.json'},
  threads:{url:'https://www.threads.net/login',file:'storage-state-threads.json'},
};
if(!targets[platform]){console.error('Использование: node tools/social-login.js vk|rutube|instagram|threads');process.exit(2);}
const winCandidates=[
 process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Google','Chrome','Application','chrome.exe'),
 process.env.PROGRAMFILES&&path.join(process.env.PROGRAMFILES,'Google','Chrome','Application','chrome.exe'),
 process.env['PROGRAMFILES(X86)']&&path.join(process.env['PROGRAMFILES(X86)'],'Google','Chrome','Application','chrome.exe'),
 process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Chromium','Application','chrome.exe')
].filter(Boolean);
const executable=process.env.CHROMIUM_PATH||[
 ...winCandidates,
 '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'
].find(fs.existsSync);
if(!executable){console.error('Не найден Chromium. Укажите CHROMIUM_PATH.');process.exit(2);}
(async()=>{
 const browser=await chromium.launch({headless:false,executablePath:executable});
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.goto(targets[platform].url,{waitUntil:'domcontentloaded'}).catch(()=>{});
 console.log(`Открылся ${platform} в Chromium.`);
 console.log('Выполните вход в открытом окне, затем вернитесь в этот терминал и нажмите Enter.');
 await new Promise(resolve=>{const rl=readline.createInterface({input:process.stdin,output:process.stdout});rl.question('',()=>{rl.close();resolve();});});
 const output=path.resolve(targets[platform].file);
 fs.writeFileSync(output,JSON.stringify(await context.storageState(),null,2),'utf8');
 await browser.close();
 console.log(`Готово: ${output}`);
 console.log('Загрузите этот JSON в CRM через «Импорт browser-сессии».');
})().catch(err=>{console.error(err.message);process.exit(1);});
