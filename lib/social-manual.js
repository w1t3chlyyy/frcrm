'use strict';
const db=require('./supabase');
const tg=require('./telegram');
const {generateDailyIdeas}=require('./threads-content');
const PLATFORMS=[
 {id:'youtube',label:'YouTube',url:'https://studio.youtube.com/channel/UC/videos/upload'},
 {id:'instagram',label:'Instagram',url:'https://www.instagram.com/'},
 {id:'vk',label:'VK',url:'https://vk.com/clips'},
 {id:'rutube',label:'Rutube',url:'https://studio.rutube.ru/'},
 {id:'threads',label:'Threads',url:'https://www.threads.net/'},
];
const esc=s=>String(s??'').replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const moscowDate=(date=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
async function owners(){return db.select('members',{role:'eq.owner',is_active:'eq.true',select:'tg_id',limit:100});}
// Идеи Threads получают все активные участники, которым начисляется доля с продаж.
async function salesShareMembers(){return db.select('members',{is_active:'eq.true',share:'gt.0',select:'tg_id,share',limit:100});}
async function claimBatch(ownerTg,kind,date,payload){
 const params={owner_tg:`eq.${ownerTg}`,kind:`eq.${kind}`,local_date:`eq.${date}`,limit:1};
 const existing=await db.select('crm_social_notification_batches',params);if(existing[0])return {row:existing[0],created:false};
 try{const rows=await db.insert('crm_social_notification_batches',[{owner_tg:ownerTg,kind,local_date:date,payload}]);return {row:rows[0],created:true};}
 catch(error){const raced=await db.select('crm_social_notification_batches',params).catch(()=>[]);if(raced[0])return {row:raced[0],created:false};throw error;}
}
function videoKeyboard(id){const rows=[];for(let i=0;i<PLATFORMS.length;i+=2)rows.push(PLATFORMS.slice(i,i+2).map(p=>({text:`Открыть ${p.label}`,url:p.url})));rows.push([{text:'✅ Отметить опубликованным',callback_data:`svdone:${id}`}]);return {inline_keyboard:rows};}
function threadsIdeasKeyboard(id,count){const rows=[];for(let i=0;i<count;i+=2)rows.push([{text:`🔄 Переделать #${i+1}`,callback_data:`thregen:${id}:${i}`},...(i+1<count?[{text:`🔄 Переделать #${i+2}`,callback_data:`thregen:${id}:${i+1}`}]:[])]);rows.push([{text:'Открыть Threads',url:'https://www.threads.net/'}]);return {inline_keyboard:rows};}
function formatThreadsIdeas(ideas){return `<b>5 идей для Threads</b>\n\n${ideas.map((idea,i)=>`<b>${i+1}.</b> ${esc(idea)}`).join('\n\n')}\n\n<i>Черновики нужно проверить и опубликовать вручную. Без ссылок и спама.</i>`;}
async function sendVideoReminder(ownerTg,date){
 const videos=await db.select('crm_social_manual_videos',{owner_tg:`eq.${ownerTg}`,status:'eq.pending',order:'created_at.asc',limit:5});if(!videos.length)return false;
 const mediaIds=videos.map(v=>v.media_id).filter(Boolean);const media=await db.select('crm_social_media',{id:`in.(${mediaIds.join(',')})`,order:'created_at.asc',limit:5});
 const batch=await claimBatch(ownerTg,'video',date,{mediaIds});if(!batch.created)return false;
 const body=media.map((row,i)=>`${i+1}. ${esc(row.caption||'без описания')}`).join('\n');
 await tg.send(ownerTg,`<b>Пора вручную опубликовать видео</b>\n\n${body||'Видео сохранено в очереди.'}\n\n<i>Автопубликация отключена, чтобы сохранять ваш обычный IP и контроль над аккаунтами.</i>`,{reply_markup:videoKeyboard(batch.row.id)});return true;
}
async function sendThreadsIdeas(ownerTg,date){
 const batch=await claimBatch(ownerTg,'threads_ideas',date,{ideas:[]});if(!batch.created)return false;
 try{const ideas=await generateDailyIdeas();await db.update('crm_social_notification_batches',{payload:{ideas}},{id:`eq.${batch.row.id}`,owner_tg:`eq.${ownerTg}`});await tg.send(ownerTg,formatThreadsIdeas(ideas),{reply_markup:threadsIdeasKeyboard(batch.row.id,ideas.length)});return true;}
 catch(error){await db.update('crm_social_notification_batches',{completed_at:new Date().toISOString(),payload:{ideas:[],error:String(error.message||'generation_failed').slice(0,180)}},{id:`eq.${batch.row.id}`,owner_tg:`eq.${ownerTg}`}).catch(()=>{});throw error;}
}
async function runVideoReminders(){const date=moscowDate();let sent=0;for(const owner of await owners())if(Number.isSafeInteger(Number(owner.tg_id))&&await sendVideoReminder(owner.tg_id,date))sent++;return {date,sent};}
async function runThreadsIdeas(){const date=moscowDate();let sent=0;for(const member of await salesShareMembers())if(Number.isSafeInteger(Number(member.tg_id)))try{if(await sendThreadsIdeas(member.tg_id,date))sent++;}catch(error){console.error('threads ideas:',error.message);}return {date,sent};}
module.exports={PLATFORMS,moscowDate,formatThreadsIdeas,threadsIdeasKeyboard,runVideoReminders,runThreadsIdeas};
