'use strict';
const crypto=require('node:crypto'),db=require('../lib/supabase'),secrets=require('../lib/social-secrets'),queue=require('../lib/social-queue'),content=require('../lib/threads-content'),{createClient}=require('../lib/threads-api');
function candidate(post,own,now=Date.now()){
 const created=Date.parse(post?.timestamp||''),text=String(post?.text||'').trim(),author=String(post?.username||'').trim();
 if(!/^\d{1,32}$/.test(String(post?.id||''))||!author||author.toLowerCase()===String(own||'').toLowerCase()||!Number.isFinite(created)||created>now||now-created>48*3600000||text.length<50||text.length>3000||post.is_reply===true)return null;
 if(/https?:\/\/|t\.me\/|купи|подпишись|розыгрыш|18\+/i.test(text))return null;
 return {id:String(post.id),author,created:new Date(created).toISOString(),text};
}
async function enqueueAuto(data,store){
 const row=queue.validate(data),rows=await store.rpc('crm_threads_autopilot_enqueue',{p_job:row});
 if(!Array.isArray(rows)||!rows.length)throw new Error('autopilot_paused');return rows[0];
}
async function tick({store=db,open=secrets.open,client=createClient,generatePost=content.generatePost,generateReply=content.generateReply,enqueue=enqueueAuto,now=Date.now()}={}){
 const claims=await store.rpc('crm_threads_autopilot_claim',{p_now:new Date(now).toISOString()}),cfg=Array.isArray(claims)?claims[0]:null;
 if(!cfg)return {status:'idle'};
 const owner=Number(cfg.owner_tg);
 try{
  const account=(await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:'eq.threads',account_key:'eq.main',select:'remote_id,username,token_box,token_expires_at',limit:1}))[0];
  if(!account)throw new Error('not_connected');if(account.token_expires_at&&Date.parse(account.token_expires_at)<=now)throw new Error('token_expired');
  const recent=await store.select('crm_social_jobs',{owner_tg:`eq.${owner}`,platform:'eq.threads',account_key:'eq.main',created_at:`gte.${new Date(now-24*3600000).toISOString()}`,status:'in.(queued,processing,published,uncertain)',select:'kind,target_id,target_author,created_at',limit:100});
  const pending=recent.filter(j=>j.kind==='post').length;
  const keywords=Array.isArray(cfg.keywords)?cfg.keywords.filter(x=>typeof x==='string'&&x.trim()).slice(0,6):[];
  if(!keywords.length)throw new Error('missing_keywords');
  const topic=keywords[Math.floor(now/(4*3600000))%keywords.length];
  if(pending<1){
   const text=await generatePost(topic);
   await enqueue({ownerTg:owner,requestId:crypto.randomUUID(),platform:'threads',accountKey:'main',kind:'post',body:text,generated:true},store);
   await store.update('crm_threads_autopilot',{last_error:null},{owner_tg:`eq.${owner}`});return {status:'post_queued'};
  }
  if(recent.filter(j=>j.kind==='reply').length>=3)return {status:'daily_limit'};
  const token=open(account.token_box,{owner,platform:'threads'}),api=client({accessToken:token,userId:account.remote_id});
  const list=await api.search(topic);const already=new Set(recent.map(x=>String(x.target_id||''))),authors=new Set(recent.map(x=>String(x.target_author||'').toLowerCase()));
  const target=list.map(p=>candidate(p,account.username,now)).find(p=>p&&!already.has(p.id)&&!authors.has(p.author.toLowerCase()));
  if(!target)return {status:'no_candidate'};
  const text=await generateReply(target.text);
  await enqueue({ownerTg:owner,requestId:crypto.randomUUID(),platform:'threads',accountKey:'main',kind:'reply',body:text,targetId:target.id,targetAuthor:target.author,targetCreatedAt:target.created,generated:true},store);
  await store.update('crm_threads_autopilot',{last_error:null},{owner_tg:`eq.${owner}`});return {status:'reply_queued'};
 }catch(error){
  // Never store or return provider bodies, credentials or discovered post text.
  const code=['not_connected','token_expired','missing_keywords','autopilot_paused'].includes(error?.message)?error.message:'autopilot_unavailable';
  await store.update('crm_threads_autopilot',{last_error:code},{owner_tg:`eq.${owner}`}).catch(()=>{});return {status:code};
 }
}
module.exports={candidate,tick};
