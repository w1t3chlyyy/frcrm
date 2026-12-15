'use strict';
// Low-level Instagram Reels API; requires an authorised professional account.
// The caller must persist a container ID before publishing and must not blindly
// retry an ambiguous publish request. This module is not wired to the UI yet.
const ROOT='https://graph.instagram.com/v24.0/';
function id(value){const s=String(value||'');if(!/^\d{1,32}$/.test(s))throw new Error('invalid_instagram_id');return s;}
function videoUrl(value){let u;try{u=new URL(value);}catch{throw new Error('invalid_video_url');}if(u.protocol!=='https:'||u.username||u.password||u.port||!u.hostname.endsWith('.supabase.co')||!u.pathname.startsWith('/storage/v1/object/sign/'))throw new Error('invalid_video_url');return u.href;}
function createClient({accessToken,userId,request=fetch}){
 if(typeof accessToken!=='string'||!accessToken||/[\r\n]/.test(accessToken))throw new Error('invalid_instagram_token');
 const user=id(userId);
 async function call(path,{query,body}={}){
  const u=new URL(path,ROOT);if(query)for(const [k,v] of Object.entries(query))u.searchParams.set(k,v);
  const opts={method:body?'POST':'GET',redirect:'manual',headers:{Authorization:`Bearer ${accessToken}`},signal:AbortSignal.timeout(20000)};
  if(body){opts.headers['Content-Type']='application/json';opts.body=JSON.stringify(body);}
  const res=await request(u.href,opts),result=await res.json().catch(()=>({}));
  if(!res.ok||result.error)throw Object.assign(new Error('instagram_api_error'),{status:res.status,code:Number(result.error?.code)||null});
  return result;
 }
 return {
  async createReel({url,caption}){
   if(typeof caption!=='string'||caption.length>2200)throw new Error('invalid_instagram_caption');
   return id((await call(`${user}/media`,{body:{media_type:'REELS',video_url:videoUrl(url),caption}})).id);
  },
  async status(container){
   const status=String((await call(id(container),{query:{fields:'status_code'}})).status_code||'');
   if(!['EXPIRED','ERROR','FINISHED','IN_PROGRESS','PUBLISHED'].includes(status))throw new Error('invalid_instagram_status');
   return status;
  },
  async publish(container){return id((await call(`${user}/media_publish`,{body:{creation_id:id(container)}})).id);},
 };
}
module.exports={createClient};
