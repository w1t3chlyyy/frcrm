'use strict';
const db=require('../lib/supabase');
const secrets=require('../lib/social-secrets');
const queue=require('../lib/social-queue');
const {createClient}=require('../lib/threads-api');

async function processOne({store=db,open=secrets.open,client=createClient,now=Date.now(),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
 const claimed=await store.rpc('crm_social_claim',{p_platforms:['threads','youtube','instagram','vk','rutube'],p_kinds:['post','reply','video']});
 const job=Array.isArray(claimed)?claimed[0]:null;
 if(!job)return {status:'idle'};
 if(job.platform==='youtube' && job.kind==='video')return require('./youtube-executor').execute(job,{store});
 if(job.platform==='instagram' && job.kind==='video'){const a=(await store.select('crm_social_accounts',{owner_tg:`eq.${job.owner_tg}`,platform:'eq.instagram',account_key:`eq.${job.account_key}`,select:'remote_id',limit:1}))[0];if(a?.remote_id==='main')return require('./browser-social-executor').execute(job,{store});return require('./instagram-executor').execute(job,{store});}
 if((job.platform==='vk'||job.platform==='rutube') && job.kind==='video')return require('./browser-video').execute(job,{store});
 if(job.platform==='threads' && ['post','reply'].includes(job.kind)){const rows=await store.select('crm_social_accounts',{owner_tg:`eq.${job.owner_tg}`,platform:'eq.threads',account_key:`eq.${job.account_key}`,select:'remote_id',limit:1});if(rows[0]?.remote_id==='main')return require('./browser-social-executor').execute(job,{store});}
 if(job.platform!=='threads' || !['post','reply'].includes(job.kind))return {status:'unsupported'};
 let stage='before_publish';
 try {
  const accounts=await store.select('crm_social_accounts',{owner_tg:`eq.${job.owner_tg}`,platform:'eq.threads',account_key:`eq.${job.account_key}`,select:'remote_id,token_box,token_expires_at',limit:1});
  const acc=accounts[0];if(!acc)throw Object.assign(new Error('not_connected'),{safe:true});
  if(acc.token_expires_at && Date.parse(acc.token_expires_at)<=now)throw Object.assign(new Error('token_expired'),{safe:true});
  const token=open(acc.token_box,{owner:Number(job.owner_tg),platform:'threads'});
  const api=client({accessToken:token,userId:acc.remote_id});
  const container=await api.createText(job.body,{...(job.kind==='reply'?{replyToId:job.target_id}:{}),generated:job.generated===true});
  const saved=await store.update('crm_social_jobs',{container_id:container},{id:`eq.${job.id}`,status:'eq.processing'});
  if(!saved.length)throw Object.assign(new Error('claim_lost'),{safe:true});
  await wait(30000);
  stage='publishing';
  const remoteId=await api.publish(container);
  await queue.finish(job.id,{status:'published',remoteId},store);
  return {status:'published'};
 } catch(error) {
  const status=stage==='publishing'?'uncertain':'failed';
  const errorCode=error?.message==='not_connected'?'not_connected':error?.message==='token_expired'?'token_expired':stage==='publishing'?'publish_needs_review':'prepare_failed';
  try {await queue.finish(job.id,{status,errorCode},store);} catch { /* never resubmit */ }
  return {status};
 }
}
module.exports={processOne};
