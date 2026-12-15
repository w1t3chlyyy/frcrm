'use strict';
const db=require('./supabase');
const ALLOWED=new Set(['youtube','instagram','vk','rutube']);
async function set(owner,platform,enabled,store=db){
 if(!Number.isSafeInteger(owner)||owner<=0||!ALLOWED.has(platform)||typeof enabled!=='boolean')throw new Error('Некорректная настройка.');
 if(enabled){
  const rows=await store.select('crm_social_accounts',{owner_tg:`eq.${owner}`,platform:`eq.${platform}`,account_key:'eq.main',select:'id',limit:1});
  if(!rows.length)throw new Error('Сначала подключите аккаунт.');
 }
 const patch={[`${platform}_enabled`]:enabled,updated_at:new Date().toISOString()},filter={owner_tg:`eq.${owner}`};
 let rows=await store.update('crm_social_settings',patch,filter);if(rows.length)return rows[0];
 try{await store.insert('crm_social_settings',[{owner_tg:owner,...patch}]);}
 catch(error){rows=await store.update('crm_social_settings',patch,filter);if(!rows.length)throw error;}
 return rows?.[0]||null;
}
module.exports={set,ALLOWED};
