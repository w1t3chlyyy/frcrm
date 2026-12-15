'use strict';
const secrets=require('../lib/social-secrets'),queue=require('../lib/social-queue'),{createClient}=require('../lib/instagram-api'),mediaLib=require('./media');
async function execute(job,{store,open=secrets.open,client=createClient,media=mediaLib,now=Date.now()}={}){
 let stage='preparing';
 try{
  const owner=Number(job.owner_tg),account=(await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:'eq.instagram',account_key:`eq.${job.account_key}`,select:'remote_id,token_box,token_expires_at',limit:1}))[0];
  if(!account)throw new Error('not_connected');if(account.token_expires_at&&Date.parse(account.token_expires_at)<=now)throw new Error('token_expired');
  const api=client({accessToken:open(account.token_box,{owner,platform:'instagram'}),userId:account.remote_id});
  let container=job.container_id;
  if(!container){
   const m=(await store.select('crm_social_media',{id:`eq.${job.media_key}`,owner_tg:`eq.${owner}`,limit:1}))[0];if(!m)throw new Error('missing_video');
   await media.stage(m);const url=await media.signed(m);container=await api.createReel({url,caption:job.body});
   const rows=await store.update('crm_social_jobs',{status:'queued',container_id:container,scheduled_at:new Date(now+60000).toISOString(),error_code:null},{id:`eq.${job.id}`,status:'eq.processing'});
   if(!rows.length)throw new Error('claim_lost');return {status:'preparing'};
  }
  const status=await api.status(container);
  if(status==='IN_PROGRESS'){
   const polls=(Number(job.poll_count)||0)+1;if(polls>5)throw new Error('processing_timeout');
   const rows=await store.update('crm_social_jobs',{status:'queued',poll_count:polls,scheduled_at:new Date(now+60000).toISOString()},{id:`eq.${job.id}`,status:'eq.processing'});
   if(!rows.length)throw new Error('claim_lost');return {status:'preparing'};
  }
  if(status==='PUBLISHED'){stage='publishing';throw new Error('already_published');}
  if(status!=='FINISHED')throw new Error('instagram_processing_failed');
  stage='publishing';const remoteId=await api.publish(container);await queue.finish(job.id,{status:'published',remoteId},store);try{const m=(await store.select('crm_social_media',{id:`eq.${job.media_key}`,owner_tg:`eq.${owner}`,limit:1}))[0];if(m)await media.cleanupIfDone(m,{store});}catch{}return {status:'published'};
 }catch(error){
  const status=stage==='publishing'?'uncertain':'failed',errorCode=error?.message==='not_connected'?'not_connected':error?.message==='token_expired'?'token_expired':stage==='publishing'?'publish_needs_review':'prepare_failed';
  try{await queue.finish(job.id,{status,errorCode},store);}catch{}return {status};
 }
}
module.exports={execute};
