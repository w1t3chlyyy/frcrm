'use strict';
const queue=require('../lib/social-queue');
const youtube=require('../lib/youtube-upload');
const oauth=require('../lib/youtube-oauth');
const mediaLib=require('./media');
async function execute(job,{store,media=mediaLib,video=youtube,auth=oauth,request=fetch}={}) {
 let stage='preparing';
 try {
  const owner=Number(job.owner_tg);if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('invalid_owner');
  const accounts=await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:'eq.youtube',account_key:`eq.${job.account_key}`,select:'token_box',limit:1});
  if(!accounts[0])throw new Error('not_connected');
  const rows=await store.select('crm_social_media',{id:`eq.${job.media_key}`,owner_tg:`eq.${owner}`,limit:1});
  const m=rows[0];if(!m)throw new Error('missing_video');
  await media.stage(m);
  const fileUrl=await media.signed(m);
  const resp=await request(fileUrl,{redirect:'manual',signal:AbortSignal.timeout(120000)});
  if(!resp.ok||!resp.body)throw new Error('storage_download_failed');
  let size=0,parts=[];for await(const piece of resp.body){size+=piece.length;if(size>media.MAX)throw new Error('file_too_large');parts.push(Buffer.from(piece));}
  if(size!==m.file_size)throw new Error('storage_size_mismatch');const bytes=Buffer.concat(parts,size);parts=[];
  const token=await auth.accessToken(owner,accounts[0].token_box);
  // Public is the explicit requested action; Google may impose account restrictions.
  const session=await video.start({token,size,mime:m.mime_type,caption:job.body,privacy:'public'});
  stage='uploading';
  let offset=0,result;
  while(offset<size){
   const chunk=bytes.subarray(offset,Math.min(offset+video.CHUNK,size));
   result=await video.sendChunk({url:session,token,size,offset,bytes:chunk,mime:m.mime_type});
   if(result.complete){await queue.finish(job.id,{status:'published',remoteId:result.id,remoteUrl:`https://www.youtube.com/watch?v=${result.id}`},store);try{await media.cleanupIfDone(m,{store});}catch{}return {status:'published'};}
   if(!Number.isSafeInteger(result.offset)||result.offset<=offset||result.offset>size)throw new Error('invalid_upload_progress');
   offset=result.offset;
  }
  throw new Error('missing_upload_result');
 } catch(error){
  // A transport error after upload began may mean the platform accepted it.
  const status=stage==='uploading'?'uncertain':'failed';
  const raw=String(error?.message||'');
  const known=new Set(['invalid_owner','not_connected','missing_video','storage_download_failed','file_too_large','storage_size_mismatch','invalid_upload_progress','missing_upload_result']);
  const errorCode=stage==='uploading'?'publish_needs_review':known.has(raw)?raw:raw.includes('YouTube API')||raw.includes('CRM')?'youtube_api_not_configured':raw.includes('обновить доступ YouTube')?'youtube_token_refresh_failed':'prepare_failed';
  try{await queue.finish(job.id,{status,errorCode},store);}catch{}
  return {status,errorCode};
 }
}
module.exports={execute};