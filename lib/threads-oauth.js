'use strict';
const crypto=require('node:crypto');
const db=require('./supabase');
const {seal}=require('./social-secrets');
const BASE_SCOPE=['threads_basic','threads_content_publish','threads_read_replies','threads_manage_replies'];
function scopes(env=process.env){
 const list=BASE_SCOPE.slice();
 // Keyword search often needs advanced Meta access. Opt-in only so basic connect can succeed.
 if(String(env.THREADS_INCLUDE_KEYWORD_SEARCH||'')==='true')list.push('threads_keyword_search');
 return list;
}
function configuration(env=process.env) {
 const appId=String(env.THREADS_APP_ID||'').trim(), secret=String(env.THREADS_APP_SECRET||'').trim(), publicUrl=String(env.CRM_PUBLIC_URL||'').trim();
 if(!/^\d{1,32}$/.test(appId)||!secret||secret.length>1000)throw new Error('Threads API ещё не настроен.');
 let url;try{url=new URL(publicUrl)}catch{throw new Error('Адрес CRM ещё не настроен.');}
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Неверный адрес CRM.');
 return {appId,secret,redirectUri:url.origin+'/api/threads-oauth-callback'};
}
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
async function begin(owner,{store=db,env=process.env,now=Date.now()}={}) {
 if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Нет доступа.');
 const c=configuration(env),state=crypto.randomBytes(32).toString('base64url');
 await store.insert('crm_social_oauth_states',[{state_hash:hash(state),owner_tg:owner,platform:'threads',expires_at:new Date(now+10*60*1000).toISOString()}]);
 const u=new URL('https://threads.com/oauth/authorize');
 for(const [k,v] of Object.entries({client_id:c.appId,redirect_uri:c.redirectUri,scope:scopes(env).join(','),response_type:'code',state}))u.searchParams.set(k,v);
 return u.href;
}
async function finish(state,code,{store=db,env=process.env,request=fetch,now=Date.now()}={}) {
 if(!/^[A-Za-z0-9_-]{43}$/.test(String(state||'')) || typeof code!=='string' || !code || code.length>4096)throw new Error('Авторизация не завершена.');
 const c=configuration(env);
 const rows=await store.update('crm_social_oauth_states',{used_at:new Date(now).toISOString()},{state_hash:`eq.${hash(state)}`,platform:'eq.threads',used_at:'is.null',expires_at:`gt.${new Date(now).toISOString()}`});
 if(rows.length!==1)throw new Error('Ссылка авторизации устарела. Начните подключение заново.');
 const owner=Number(rows[0].owner_tg);if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Авторизация не завершена.');
 const body=new URLSearchParams({client_id:c.appId,client_secret:c.secret,code,grant_type:'authorization_code',redirect_uri:c.redirectUri});
 const shortResp=await request('https://graph.threads.com/oauth/access_token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),signal:AbortSignal.timeout(20000)});
 const short=await shortResp.json().catch(()=>({}));if(!shortResp.ok||typeof short.access_token!=='string')throw new Error('Не удалось подключить Threads. Проверьте настройки приложения Meta.');
 const exchange=new URL('https://graph.threads.com/access_token');for(const [k,v] of Object.entries({grant_type:'th_exchange_token',client_secret:c.secret,access_token:short.access_token}))exchange.searchParams.set(k,v);
 const longResp=await request(exchange.href,{signal:AbortSignal.timeout(20000)}), long=await longResp.json().catch(()=>({}));
 if(!longResp.ok||typeof long.access_token!=='string'||!Number.isFinite(Number(long.expires_in)))throw new Error('Не удалось завершить подключение Threads.');
 const profileResp=await request('https://graph.threads.com/v1.0/me?fields=id%2Cusername',{headers:{Authorization:`Bearer ${long.access_token}`},signal:AbortSignal.timeout(20000)}),profile=await profileResp.json().catch(()=>({}));
 if(!profileResp.ok||typeof profile.id!=='string'||!/^\d{1,32}$/.test(profile.id))throw new Error('Не удалось получить профиль Threads.');
 const row={owner_tg:owner,platform:'threads',account_key:'main',remote_id:profile.id,username:String(profile.username||'').slice(0,150),token_box:seal(long.access_token,{owner,platform:'threads'},env),token_expires_at:new Date(now+Number(long.expires_in)*1000).toISOString(),connected_at:new Date(now).toISOString()};
 const filter={owner_tg:`eq.${owner}`,platform:'eq.threads',account_key:'eq.main'};
 const existing=await store.select('crm_social_accounts',{...filter,select:'id',limit:1});
 if(existing.length)await store.update('crm_social_accounts',row,filter);else await store.insert('crm_social_accounts',[row]);
 return {username:row.username};
}
module.exports={begin,finish,configuration};
