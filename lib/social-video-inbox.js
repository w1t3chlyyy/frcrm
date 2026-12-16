'use strict';
// Telegram bot intake. Stores Telegram's file ID, not a tokenised download URL.
const db=require('./supabase');
const LIMIT=20*1024*1024;
function parseMessage(msg,owner) {
 if(!Number.isSafeInteger(owner)||owner<=0||Number(msg?.from?.id)!==owner||msg?.chat?.type!=='private'||Number(msg.chat.id)!==owner||!Number.isSafeInteger(msg.message_id)||msg.message_id<=0)throw new Error('Видео можно отправить только владельцу в личном чате.');
 const video=msg.video||(msg.document?.mime_type?.startsWith('video/')?msg.document:null);
 if(!video)return null;
 if(typeof video.file_id!=='string'||!video.file_id||video.file_id.length>1024)throw new Error('Telegram не передал идентификатор видео.');
 if(!Number.isSafeInteger(video.file_size)||video.file_size<=0||video.file_size>LIMIT)throw new Error('Видео должно быть не больше 20 МБ: это ограничение скачивания Telegram Bot API.');
 const mime=video.mime_type||'video/mp4';if(!/^video\/[a-z0-9.+-]{1,60}$/i.test(mime))throw new Error('Неподдерживаемый формат видео.');
 const caption=typeof msg.caption==='string'?msg.caption.trim():'';
 if(caption.length>5000)throw new Error('Описание слишком длинное.');
 return {owner_tg:owner,source_chat_id:msg.chat.id,source_message_id:msg.message_id,telegram_file_id:video.file_id,mime_type:mime,file_size:video.file_size,caption};
}
async function receive(msg,owner,{store=db}={}) {
 const row=parseMessage(msg,owner);if(!row)return null;
 let media;
 try {const rows=await store.insert('crm_social_media',[row]);if(!rows?.[0])throw new Error('Не удалось сохранить видео.');media=rows[0];}
 catch(error){
  const rows=await store.select('crm_social_media',{owner_tg:`eq.${owner}`,source_chat_id:`eq.${row.source_chat_id}`,source_message_id:`eq.${row.source_message_id}`,limit:1}).catch(()=>[]);
  if(rows?.length&&rows[0].telegram_file_id===row.telegram_file_id&&rows[0].caption===row.caption)media=rows[0];
  else throw error;
 }
 try {
  const existing=await store.select('crm_social_manual_videos',{media_id:`eq.${media.id}`,limit:1});
  if(!existing.length)await store.insert('crm_social_manual_videos',[{owner_tg:owner,media_id:media.id}]);
 } catch(error) { throw new Error('Видео сохранено, но не удалось зарегистрировать ручное напоминание.'); }
 return media;
}
async function enqueueEnabled(owner,media,{store=db}={}) {
 if(!Number.isSafeInteger(owner)||owner<=0||Number(media?.owner_tg)!==owner)throw new Error('Нет доступа.');
 // Compatibility shim: old callers are allowed to register the reminder, but
 // this function can never create a provider publishing job.
 const existing=await store.select('crm_social_manual_videos',{media_id:`eq.${media.id}`,limit:1});
 if(!existing.length)await store.insert('crm_social_manual_videos',[{owner_tg:owner,media_id:media.id}]);
 return [];
}
module.exports={LIMIT,parseMessage,receive,enqueueEnabled};
