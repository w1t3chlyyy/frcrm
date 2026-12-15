'use strict';
// Telegram file paths and signed Storage URLs are credentials. Never log them.
const MAX=20*1024*1024;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function config(env=process.env){
 let u;try{u=new URL(String(env.SUPABASE_URL||''));}catch{throw new Error('storage_not_configured');}
 if(u.protocol!=='https:'||!u.hostname.endsWith('.supabase.co')||u.username||u.password||u.port||u.pathname!=='/'||u.search||u.hash||!env.SUPABASE_SERVICE_ROLE_KEY||!/^\d+:[A-Za-z0-9_-]+$/.test(String(env.TELEGRAM_BOT_TOKEN||'')))throw new Error('storage_not_configured');
 return {base:u.origin,key:env.SUPABASE_SERVICE_ROLE_KEY,token:env.TELEGRAM_BOT_TOKEN};
}
function objectPath(media){
 if(!UUID.test(String(media?.id||''))||!Number.isSafeInteger(Number(media?.owner_tg))||Number(media.owner_tg)<=0)throw new Error('invalid_media');
 return `${Number(media.owner_tg)}/${media.id}`;
}
function headers(c,extra={}){return {apikey:c.key,Authorization:`Bearer ${c.key}`,...extra};}
async function responseBytes(res,max){
 if(!res.ok||!res.body)throw new Error('telegram_download_failed');
 const len=Number(res.headers.get('content-length'));if(Number.isFinite(len)&&len>max)throw new Error('telegram_file_too_large');
 const chunks=[];let total=0;
 for await(const chunk of res.body){total+=chunk.length;if(total>max)throw new Error('telegram_file_too_large');chunks.push(Buffer.from(chunk));}
 return Buffer.concat(chunks,total);
}
async function stage(media,{env=process.env,request=fetch}={}){
 const c=config(env),path=objectPath(media),obj=`${c.base}/storage/v1/object/crm-social-media/${path}`;
 if(!Number.isSafeInteger(media.file_size)||media.file_size<=0||media.file_size>MAX||typeof media.telegram_file_id!=='string'||!media.telegram_file_id||!/^video\/[A-Za-z0-9.+-]+$/.test(String(media.mime_type||'')))throw new Error('invalid_media');
 const check=await request(obj,{method:'HEAD',headers:headers(c),redirect:'manual',signal:AbortSignal.timeout(15000)});
 if(check.ok){const n=Number(check.headers.get('content-length'));if(n===media.file_size)return path;throw new Error('storage_size_mismatch');}
 if(check.status!==404)throw new Error('storage_access_failed');
 const info=await request('https://api.telegram.org/bot'+c.token+'/getFile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({file_id:media.telegram_file_id}),redirect:'manual',signal:AbortSignal.timeout(20000)});
 const json=await info.json().catch(()=>({})),f=json?.result;
 if(!info.ok||!json.ok||typeof f?.file_path!=='string'||!/^[-A-Za-z0-9_./]+$/.test(f.file_path)||f.file_path.startsWith('/')||f.file_path.split('/').includes('..')||(f.file_size&&f.file_size!==media.file_size))throw new Error('telegram_getfile_failed');
 const res=await request('https://api.telegram.org/file/bot'+c.token+'/'+f.file_path,{redirect:'manual',signal:AbortSignal.timeout(120000)});
 const data=await responseBytes(res,MAX);if(data.length!==media.file_size)throw new Error('telegram_size_mismatch');
 const put=await request(obj,{method:'POST',headers:headers(c,{'Content-Type':media.mime_type,'x-upsert':'false'}),body:data,redirect:'manual',signal:AbortSignal.timeout(120000)});
 if(!put.ok){
  // Another worker may have uploaded the same immutable object concurrently.
  if(put.status!==409)throw new Error('storage_upload_failed');
  const existing=await request(obj,{method:'HEAD',headers:headers(c),redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!existing.ok||Number(existing.headers.get('content-length'))!==media.file_size)throw new Error('storage_upload_failed');
 }return path;
}
async function signed(media,{env=process.env,request=fetch,expires=3600}={}){
 const c=config(env),path=objectPath(media);if(!Number.isInteger(expires)||expires<60||expires>86400)throw new Error('invalid_expiry');
 const res=await request(`${c.base}/storage/v1/object/sign/crm-social-media/${path}`,{method:'POST',headers:headers(c,{'Content-Type':'application/json'}),body:JSON.stringify({expiresIn:expires}),redirect:'manual',signal:AbortSignal.timeout(15000)});
 const data=await res.json().catch(()=>({}));if(!res.ok||typeof data.signedURL!=='string')throw new Error('storage_sign_failed');
 const location=data.signedURL.startsWith('/object/sign/') ? '/storage/v1'+data.signedURL : data.signedURL;
 const url=new URL(location,`${c.base}/storage/v1/`);
 if(url.origin!==c.base||!url.pathname.startsWith('/storage/v1/object/sign/crm-social-media/'))throw new Error('storage_sign_failed');return url.href;
}
async function removeObject(media,{env=process.env,request=fetch}={}){
 const c=config(env),path=objectPath(media);
 const res=await request(`${c.base}/storage/v1/object/crm-social-media/${path}`,{method:'DELETE',headers:headers(c),redirect:'manual',signal:AbortSignal.timeout(20000)});
 if(!res.ok && res.status!==404)throw new Error('storage_delete_failed');
 return true;
}
// Delete staged object only when every job for this media is terminal and none processing.
async function cleanupIfDone(media,{store,env=process.env,request=fetch}={}){
 if(!media?.id||!Number.isSafeInteger(Number(media.owner_tg)))return false;
 const jobs=await store.select('crm_social_jobs',{owner_tg:`eq.${Number(media.owner_tg)}`,media_key:`eq.${media.id}`,select:'status',limit:50});
 if(!jobs.length)return false;
 if(jobs.some(j=>['queued','processing'].includes(j.status)))return false;
 if(!jobs.every(j=>['published','failed','uncertain','cancelled'].includes(j.status)))return false;
 // Keep object if any uncertain publish may still need re-check against the file.
 if(jobs.some(j=>j.status==='uncertain'))return false;
 await removeObject(media,{env,request});
 return true;
}
module.exports={stage,signed,objectPath,MAX,removeObject,cleanupIfDone};
