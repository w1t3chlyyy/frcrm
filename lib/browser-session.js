'use strict';
// Encrypted Playwright storageState for VK/Rutube cloud browser sessions.
// Login on a phone does NOT grant the worker access. A separate session is required.
const secrets=require('./social-secrets');
const zlib=require('node:zlib');
const PLATFORMS=new Set(['instagram','threads','vk','rutube']);
const PACK_PREFIX='z1:';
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
function essentialCookies(cookies,platform){
 const names={
  vk:/^(remixsid|remixnsid|remixsts|httoken|p|remixcav|remixuacck|remixstlid|remixstid)$/i,
  rutube:/^(jwt|refreshToken|csrftoken|session_id|oauth2_|canary1|trcv|IDP_ID|lftc|psid2|mdd)$/i,
  instagram:/^(sessionid|ds_user_id|csrftoken|rur|mid|ig_did|ig_nrcb|datr|wd|dpr)$/i,
  threads:/^(sessionid|ds_user_id|csrftoken|rur|mid|ig_did|ig_nrcb|datr|wd|dpr)$/i,
 }[platform];
 if(!names)return cookies;
 return cookies.filter(c=>names.test(c.name));
}
function packState(raw,platform){
 const data=JSON.parse(raw);
 const normal={cookies:essentialCookies(data.cookies,platform),origins:data.origins};
 let packed=PACK_PREFIX+zlib.deflateRawSync(Buffer.from(JSON.stringify(normal),'utf8')).toString('base64url');
 if(Buffer.byteLength(packed)>15000){
  packed=PACK_PREFIX+zlib.deflateRawSync(Buffer.from(JSON.stringify({cookies:normal.cookies,origins:[]}),'utf8')).toString('base64url');
 }
 if(Buffer.byteLength(packed)>15000)throw new Error('browser_state_too_large');
 return packed;
}
function unpackState(raw){
 if(!raw.startsWith(PACK_PREFIX))return raw;
 try{return zlib.inflateRawSync(Buffer.from(raw.slice(PACK_PREFIX.length),'base64url')).toString('utf8');}
 catch{throw new Error('invalid_browser_state');}
}
function sealState(raw,{owner,platform},env=process.env){
 if(!PLATFORMS.has(platform))throw new Error('invalid_platform');
 return secrets.seal(packState(parseState(raw,platform),platform),{owner,platform},env);
}
function openState(box,{owner,platform},env=process.env){
 if(!PLATFORMS.has(platform))throw new Error('invalid_platform');
 return parseState(unpackState(secrets.open(box,{owner,platform},env)));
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
