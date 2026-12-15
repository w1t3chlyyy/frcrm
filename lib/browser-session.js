'use strict';
// Encrypted Playwright storageState for VK/Rutube cloud browser sessions.
// Login on a phone does NOT grant the worker access. A separate session is required.
const secrets=require('./social-secrets');
const PLATFORMS=new Set(['instagram','threads','vk','rutube']);
function parseState(raw){
 // Chrome exports can be 100–200 KB because they include cross-site cookies.
 if(typeof raw!=='string'||!raw||raw.length>250000)throw new Error('invalid_browser_state');
 let data;try{data=JSON.parse(raw);}catch{throw new Error('invalid_browser_state');}
 if(!data||typeof data!=='object'||!Array.isArray(data.cookies))throw new Error('invalid_browser_state');
 if(data.cookies.length>500)throw new Error('invalid_browser_state');
 for(const c of data.cookies){
  if(!c||typeof c.name!=='string'||typeof c.value!=='string'||typeof c.domain!=='string')throw new Error('invalid_browser_state');
  if(c.name.length>200||c.value.length>4096||c.domain.length>200)throw new Error('invalid_browser_state');
 }
 return JSON.stringify({cookies:data.cookies,origins:Array.isArray(data.origins)?data.origins:[]});
}
function sealState(raw,{owner,platform},env=process.env){
 if(!PLATFORMS.has(platform))throw new Error('invalid_platform');
 return secrets.seal(parseState(raw),{owner,platform},env);
}
function openState(box,{owner,platform},env=process.env){
 if(!PLATFORMS.has(platform))throw new Error('invalid_platform');
 return parseState(secrets.open(box,{owner,platform},env));
}
function sealCredential(login,password,{owner,platform},env=process.env){
 if(!PLATFORMS.has(platform)||typeof login!=='string'||typeof password!=='string')throw new Error('invalid_credentials');
 const l=login.trim(),p=password;
 if(!l||l.length>200||!p||p.length>200||/[\u0000\r\n]/.test(l+p))throw new Error('invalid_credentials');
 return secrets.seal(JSON.stringify({login:l,password:p}),{owner,platform},env);
}
function openCredential(box,{owner,platform},env=process.env){
 const raw=secrets.open(box,{owner,platform},env);let data;try{data=JSON.parse(raw);}catch{throw new Error('invalid_credentials');}
 if(!data||typeof data.login!=='string'||typeof data.password!=='string')throw new Error('invalid_credentials');
 return {login:data.login,password:data.password};
}
function sealCode(code,{owner,platform},env=process.env){
 const c=String(code||'').trim();if(!/^[0-9A-Za-z-]{4,12}$/.test(c))throw new Error('invalid_code');
 return secrets.seal(c,{owner,platform},env);
}
function openCode(box,{owner,platform},env=process.env){
 const c=secrets.open(box,{owner,platform},env);if(!/^[0-9A-Za-z-]{4,12}$/.test(c))throw new Error('invalid_code');return c;
}
module.exports={parseState,sealState,openState,sealCredential,openCredential,sealCode,openCode,PLATFORMS};
