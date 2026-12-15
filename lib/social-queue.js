'use strict';
const db = require('./supabase');
const platforms=new Set(['threads','instagram','youtube','vk','rutube']);
const kinds=new Set(['post','reply','video']);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function checkedText(value,max,required=false) {
  if(value==null && !required) return null;
  if(typeof value!=='string' || value.length>max || (required&&!value.trim()) || /[\u0000]/.test(value)) throw new Error('Некорректные данные публикации.');
  return value.trim();
}
function validate(data) {
  if(!data || !Number.isSafeInteger(data.ownerTg) || data.ownerTg<=0 || !uuid.test(String(data.requestId||'')) || !platforms.has(data.platform) || !kinds.has(data.kind)) throw new Error('Некорректные данные публикации.');
  const account=checkedText(data.accountKey,150,true), body=checkedText(data.body||'',10000), media=checkedText(data.mediaKey,512);
  if(data.kind==='video'&&!media) throw new Error('Добавьте видео.');
  if(data.kind!=='video'&&!body) throw new Error('Добавьте текст.');
  const row={owner_tg:data.ownerTg,request_id:data.requestId,account_key:account,platform:data.platform,kind:data.kind,body:body||'',media_key:media,generated:data.generated===true};
  if(data.kind==='reply') {
    if(data.platform!=='threads' || !/^\d{1,32}$/.test(String(data.targetId||'')) || !data.targetAuthor || !Number.isFinite(Date.parse(data.targetCreatedAt))) throw new Error('Некорректная ветка для ответа.');
    row.target_id=String(data.targetId);row.target_author=checkedText(data.targetAuthor,150,true);row.target_created_at=new Date(data.targetCreatedAt).toISOString();
  }
  if(data.scheduledAt) {const date=new Date(data.scheduledAt);if(!Number.isFinite(date.getTime()))throw new Error('Некорректное время публикации.');row.scheduled_at=date.toISOString();}
  return row;
}
async function enqueue(data, store=db) {
 const row=validate(data);
 try {const rows=await store.insert('crm_social_jobs',[row]);return rows[0];}
 catch(error) {
  // An insert can succeed even if its response is lost. Return the same job
  // on retry, never silently accept a reused request id with different content.
  const found=await store.select('crm_social_jobs',{owner_tg:`eq.${row.owner_tg}`,request_id:`eq.${row.request_id}`,platform:`eq.${row.platform}`,account_key:`eq.${row.account_key}`,select:'id,kind,body,media_key',limit:1}).catch(()=>[]);
  if(found.length && found[0].kind===row.kind && found[0].body===row.body && (found[0].media_key||null)===(row.media_key||null))return found[0];
  throw error;
 }
}
async function list(ownerTg, store=db) {
 if(!Number.isSafeInteger(ownerTg)||ownerTg<=0)throw new Error('Нет доступа.');
 return store.select('crm_social_jobs',{owner_tg:`eq.${ownerTg}`,select:'id,platform,kind,status,body,scheduled_at,created_at,remote_url,error_code',order:'created_at.desc',limit:50});
}
// A claim that timed out is uncertain, never automatically resent. The caller
// must reconcile it with the platform before allowing a human-directed retry.
async function claim(store=db) {const rows=await store.rpc('crm_social_claim',{});return Array.isArray(rows)?rows[0]||null:null;}
async function finish(id, patch, store=db) {
 if(!uuid.test(String(id||'')) || !patch || !['published','failed','uncertain'].includes(patch.status))throw new Error('Некорректный статус.');
 const update={status:patch.status,finished_at:new Date().toISOString()};
 if(patch.remoteId)update.remote_id=checkedText(patch.remoteId,256,true);
 if(patch.remoteUrl){const u=new URL(patch.remoteUrl);if(u.protocol!=='https:'||u.username||u.password)throw new Error('Некорректная ссылка.');update.remote_url=u.href;}
 if(patch.errorCode)update.error_code=checkedText(patch.errorCode,150,true);
 const rows=await store.update('crm_social_jobs',update,{id:`eq.${id}`,status:'eq.processing'});
 if(!rows.length)throw new Error('Публикация уже завершена или требует проверки.');
 return rows[0];
}
module.exports={validate,enqueue,list,claim,finish};
