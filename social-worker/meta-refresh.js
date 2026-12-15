'use strict';
const db=require('../lib/supabase'),secrets=require('../lib/social-secrets');
async function refreshDue({store=db,open=secrets.open,seal=secrets.seal,request=fetch,now=Date.now()}={}){
 const low=new Date(now).toISOString(),high=new Date(now+7*86400000).toISOString();
 const list=await store.select('crm_social_accounts',{platform:'in.(threads,instagram)',and:`(token_expires_at.gt.${low},token_expires_at.lt.${high})`,order:'token_expires_at.asc',limit:1});
 const a=list[0];if(!a)return {status:'idle'};
 const owner=Number(a.owner_tg),platform=a.platform;if(!Number.isSafeInteger(owner)||owner<=0||!['threads','instagram'].includes(platform))throw new Error('invalid_account');
 const token=open(a.token_box,{owner,platform});const base=platform==='threads'?'https://graph.threads.com/refresh_access_token':'https://graph.instagram.com/refresh_access_token';
 const u=new URL(base);u.searchParams.set('grant_type',platform==='threads'?'th_refresh_token':'ig_refresh_token');u.searchParams.set('access_token',token);
 const res=await request(u.href,{redirect:'manual',signal:AbortSignal.timeout(20000)}),data=await res.json().catch(()=>({}));
 const seconds=Number(data.expires_in);if(!res.ok||typeof data.access_token!=='string'||!data.access_token||!Number.isFinite(seconds)||seconds<=0||seconds>90*86400)throw new Error('meta_refresh_failed');
 const box=seal(data.access_token,{owner,platform});
 // If the owner reconnected while the request was in flight, never overwrite it.
 const rows=await store.update('crm_social_accounts',{token_box:box,token_expires_at:new Date(now+seconds*1000).toISOString()},{id:`eq.${a.id}`,token_box:`eq.${a.token_box}`});
 return {status:rows.length?'refreshed':'changed'};
}
module.exports={refreshDue};
