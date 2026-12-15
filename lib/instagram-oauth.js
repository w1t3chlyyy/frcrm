'use strict';
const crypto=require('node:crypto'),db=require('./supabase'),secrets=require('./social-secrets');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const scopes=['instagram_business_basic','instagram_business_content_publish'];
function config(env=process.env){
 const id=String(env.INSTAGRAM_APP_ID||'').trim(),secret=String(env.INSTAGRAM_APP_SECRET||'').trim();let u;try{u=new URL(String(env.CRM_PUBLIC_URL||''));}catch{throw new Error('Instagram API не настроен.');}
 if(!/^\d{1,32}$/.test(id)||!secret||u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('Instagram API не настроен.');
 return {id,secret,redirect:u.origin+'/api/instagram-oauth-callback'};
}
async function begin(owner,{store=db,env=process.env,now=Date.now()}={}){
 if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Нет доступа.');const c=config(env),state=crypto.randomBytes(32).toString('base64url');
 await store.insert('crm_social_oauth_states',[{state_hash:hash(state),owner_tg:owner,platform:'instagram',expires_at:new Date(now+600000).toISOString()}]);
 const u=new URL('https://www.instagram.com/oauth/authorize');for(const [k,v] of Object.entries({client_id:c.id,redirect_uri:c.redirect,response_type:'code',scope:scopes.join(','),state}))u.searchParams.set(k,v);return u.href;
}
async function finish(state,code,{store=db,env=process.env,request=fetch,now=Date.now()}={}){
 if(!/^[A-Za-z0-9_-]{43}$/.test(String(state||''))||typeof code!=='string'||!code||code.length>4096)throw new Error('Авторизация не завершена.');
 const c=config(env),rows=await store.update('crm_social_oauth_states',{used_at:new Date(now).toISOString()},{state_hash:`eq.${hash(state)}`,platform:'eq.instagram',used_at:'is.null',expires_at:`gt.${new Date(now).toISOString()}`});
 if(rows.length!==1)throw new Error('Ссылка авторизации устарела.');const owner=Number(rows[0].owner_tg);if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('Авторизация не завершена.');
 const body=new FormData();for(const [k,v] of Object.entries({client_id:c.id,client_secret:c.secret,grant_type:'authorization_code',redirect_uri:c.redirect,code}))body.set(k,v);
 const sr=await request('https://api.instagram.com/oauth/access_token',{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(20000)}),shortBody=await sr.json().catch(()=>({}));
 const short=Array.isArray(shortBody.data)?shortBody.data[0]:shortBody;if(!sr.ok||typeof short?.access_token!=='string'||!short.access_token)throw new Error('Instagram не выдал доступ.');
 const granted=short.permissions;if(granted && !scopes.every(x=>(Array.isArray(granted)?granted:String(granted).split(',')).includes(x)))throw new Error('Instagram не выдал разрешение на публикацию.');
 const url=new URL('https://graph.instagram.com/access_token');for(const [k,v] of Object.entries({grant_type:'ig_exchange_token',client_secret:c.secret,access_token:short.access_token}))url.searchParams.set(k,v);
 const lr=await request(url.href,{redirect:'manual',signal:AbortSignal.timeout(20000)}),long=await lr.json().catch(()=>({}));
 if(!lr.ok||typeof long.access_token!=='string'||!long.access_token||!Number.isFinite(Number(long.expires_in)))throw new Error('Не удалось подключить Instagram.');
 const pr=await request('https://graph.instagram.com/v24.0/me?fields=id%2Cusername',{headers:{Authorization:`Bearer ${long.access_token}`},redirect:'manual',signal:AbortSignal.timeout(20000)}),profile=await pr.json().catch(()=>({}));
 if(!pr.ok||!/^\d{1,32}$/.test(String(profile.id||'')))throw new Error('Не удалось получить профиль Instagram.');
 const row={owner_tg:owner,platform:'instagram',account_key:'main',remote_id:String(profile.id),username:String(profile.username||'').slice(0,150),token_box:secrets.seal(long.access_token,{owner,platform:'instagram'},env),token_expires_at:new Date(now+Number(long.expires_in)*1000).toISOString(),connected_at:new Date(now).toISOString()};
 const filter={owner_tg:`eq.${owner}`,platform:'eq.instagram',account_key:'eq.main'};const existing=await store.select('crm_social_accounts',{...filter,select:'id',limit:1});if(existing.length)await store.update('crm_social_accounts',row,filter);else await store.insert('crm_social_accounts',[row]);return {username:row.username};
}
module.exports={config,begin,finish};
