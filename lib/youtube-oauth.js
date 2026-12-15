'use strict';
// Offline OAuth for the owner's own channel. Never return tokens to browser.
const crypto=require('node:crypto');
const db=require('./supabase');
const secrets=require('./social-secrets');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const scope='https://www.googleapis.com/auth/youtube.upload';
function clientConfig(env=process.env){
 const id=String(env.YOUTUBE_CLIENT_ID||'').trim(),secret=String(env.YOUTUBE_CLIENT_SECRET||'').trim();
 if(!id||!secret)throw new Error('YouTube API не настроен.');
 return {id,secret};
}
function config(env=process.env){
 const {id,secret}=clientConfig(env);
 let base;try{base=new URL(String(env.CRM_PUBLIC_URL||''));}catch{throw new Error('Адрес CRM не настроен.');}
 if(base.protocol!=='https:'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw new Error('YouTube API не настроен.');
 return {id,secret,redirect:base.origin+'/api/youtube-oauth-callback'};
}
async function begin(owner,{env=process.env,store=db,now=Date.now()}={}){
 if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Нет доступа.');
 const c=config(env),state=crypto.randomBytes(32).toString('base64url');
 await store.insert('crm_social_oauth_states',[{state_hash:hash(state),owner_tg:owner,platform:'youtube',expires_at:new Date(now+600000).toISOString()}]);
 const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 for(const [key,value] of Object.entries({client_id:c.id,redirect_uri:c.redirect,response_type:'code',scope,access_type:'offline',prompt:'consent',state}))url.searchParams.set(key,value);
 return url.href;
}
async function finish(state,code,{env=process.env,store=db,request=fetch,now=Date.now()}={}){
 if(!/^[A-Za-z0-9_-]{43}$/.test(String(state||''))||typeof code!=='string'||!code||code.length>4096)throw new Error('Авторизация не завершена.');
 const c=config(env),rows=await store.update('crm_social_oauth_states',{used_at:new Date(now).toISOString()},{state_hash:`eq.${hash(state)}`,platform:'eq.youtube',used_at:'is.null',expires_at:`gt.${new Date(now).toISOString()}`});
 if(rows.length!==1)throw new Error('Ссылка авторизации устарела.');
 const owner=Number(rows[0].owner_tg);if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Авторизация не завершена.');
 const body=new URLSearchParams({client_id:c.id,client_secret:c.secret,code,grant_type:'authorization_code',redirect_uri:c.redirect});
 const res=await request('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),redirect:'manual',signal:AbortSignal.timeout(20000)});
 const token=await res.json().catch(()=>({}));
 if(!res.ok||typeof token.refresh_token!=='string'||!token.refresh_token||!String(token.scope||'').split(' ').includes(scope))throw new Error('Google не выдал доступ для публикации. Подключите канал заново.');
 const row={owner_tg:owner,platform:'youtube',account_key:'main',remote_id:'main',username:'YouTube',token_box:secrets.seal(token.refresh_token,{owner,platform:'youtube'},env),token_expires_at:null,connected_at:new Date(now).toISOString()};
 const filter={owner_tg:`eq.${owner}`,platform:'eq.youtube',account_key:'eq.main'};
 const existing=await store.select('crm_social_accounts',{...filter,select:'id',limit:1});
 if(existing.length)await store.update('crm_social_accounts',row,filter);else await store.insert('crm_social_accounts',[row]);
 return {connected:true};
}
async function accessToken(owner,box,{env=process.env,request=fetch}={}){
 const c=clientConfig(env),refresh=secrets.open(box,{owner,platform:'youtube'},env);
 const body=new URLSearchParams({client_id:c.id,client_secret:c.secret,refresh_token:refresh,grant_type:'refresh_token'});
 const res=await request('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),redirect:'manual',signal:AbortSignal.timeout(20000)});
 const data=await res.json().catch(()=>({}));
 if(!res.ok||typeof data.access_token!=='string'||!data.access_token)throw new Error('Не удалось обновить доступ YouTube.');
 return data.access_token;
}
module.exports={config,begin,finish,accessToken};