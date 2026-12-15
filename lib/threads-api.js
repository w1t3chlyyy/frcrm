'use strict';
const API='https://graph.threads.com/v1.0/';
const asId=(id)=>{const s=String(id||'');if(!/^\d{1,32}$/.test(s))throw new Error('invalid_threads_id');return s;};
const textValue=(value)=>{const s=String(value||'').trim();if(!s || Buffer.byteLength(s,'utf8')>500)throw new Error('invalid_threads_text');return s;};
function createClient({accessToken, userId, request=fetch}) {
  if(typeof accessToken!=='string'||!accessToken.trim()||accessToken.length>8192) throw new Error('threads_not_connected');
  const user=asId(userId), token=accessToken.trim();
  async function call(path,{query,body}={}) {
    const u=new URL(path,API);
    if(query) for(const [k,v] of Object.entries(query))u.searchParams.set(k,String(v));
    const options={method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(20000)};
    if(body) { options.headers['Content-Type']='application/x-www-form-urlencoded';options.body=new URLSearchParams(body).toString(); }
    const response=await request(u.toString(),options);
    const data=await response.json().catch(()=>({}));
    if(!response.ok || data.error) { const e=new Error('threads_api_error');e.status=response.status;e.code=Number(data.error?.code)||null;throw e; }
    return data;
  }
  return {
    async search(query) {
      const q=String(query||'').trim();if(!q||q.length>100)throw new Error('invalid_query');
      const data=await call('keyword_search',{query:{q,search_type:'RECENT',limit:20,fields:'id,text,media_type,permalink,timestamp,username,is_reply'}});
      return Array.isArray(data.data)?data.data:[];
    },
    async createVideo(text,url) {
      let u;try{u=new URL(url)}catch{throw new Error('invalid_video_url');}
      if(u.protocol!=='https:'||u.username||u.password||u.port||!u.hostname.endsWith('.supabase.co')||!u.pathname.startsWith('/storage/v1/object/sign/'))throw new Error('invalid_video_url');
      const data=await call(`${user}/threads`,{body:{media_type:'VIDEO',video_url:u.href,text:textValue(text)}});return asId(data.id);
    },
    async status(containerId) {
      const data=await call(asId(containerId),{query:{fields:'status'}}),status=String(data.status||'');
      if(!['EXPIRED','ERROR','FINISHED','IN_PROGRESS','PUBLISHED'].includes(status))throw new Error('invalid_threads_status');return status;
    },
    // Creates only a draft container. Publication is a separate explicit call.
    async createText(text,{replyToId,generated=false}={}) {
      const body={media_type:'TEXT',text:textValue(text)};
      if(replyToId)body.reply_to_id=asId(replyToId);
      if(generated)body.is_made_with_ai='true';
      const data=await call(`${user}/threads`,{body});return asId(data.id);
    },
    async publish(containerId) {
      // No automatic retry: a timeout can still mean that the post was created.
      const data=await call(`${user}/threads_publish`,{body:{creation_id:asId(containerId)}});return asId(data.id);
    },
  };
}
module.exports={createClient};
