'use strict';
const {SYSTEM, planningPrompt, replyPrompt, postPrompt, dailyIdeasPrompt, regenerateIdeaPrompt}=require('./threads-policy');
const model=require('./gemini');

function parseJson(text) {
 const clean=String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 try{return JSON.parse(clean);}catch{throw new Error('RusApix вернул невалидный JSON.');}
}

async function generatePlan(notes, ask=model.ask) {
  if (typeof notes!=='string' || notes.length>1200) throw new Error('Пожелания должны быть не длиннее 1200 символов.');
  const out=await ask(planningPrompt(notes),{system:SYSTEM,timeoutMs:195000,maxTokens:2800});
  if (typeof out!=='string' || !out.trim()) throw new Error('RusApix не настроен или вернул пустой ответ.');
  if (out.length>3900) throw new Error('План получился слишком длинным. Попробуйте ещё раз.');
  return out.trim();
}
async function generateReply(post, ask=model.ask) {
  const out=await ask(replyPrompt(post),{system:SYSTEM,timeoutMs:90000,maxTokens:300});
  if (typeof out!=='string'||!out.trim()) throw new Error('RusApix не настроен или вернул пустой ответ.');
  const text=out.trim();
  if (Buffer.byteLength(text,'utf8')>500 || /(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(text)) throw new Error('Черновик ответа нарушает ограничения; требуется пересоздание.');
  return text;
}
async function generatePost(topic, ask=model.ask) {
 const out=await ask(postPrompt(topic),{system:SYSTEM,timeoutMs:90000,maxTokens:350});
 if(typeof out!=='string'||!out.trim())throw new Error('RusApix не настроен или вернул пустой ответ.');
 const text=out.trim();
 if(Buffer.byteLength(text,'utf8')>500 || /(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(text))throw new Error('Черновик поста нарушает ограничения.');
 return text;
}
async function generateDailyIdeas(ask=model.ask) {
 const out=await ask(dailyIdeasPrompt(),{system:SYSTEM,timeoutMs:195000,maxTokens:1800,json:true});
 const parsed=parseJson(out);const ideas=Array.isArray(parsed)?parsed:parsed?.ideas;
 if(!Array.isArray(ideas)||ideas.length!==5)throw new Error('Нужно ровно 5 идей для Threads.');
 const result=ideas.map(item=>typeof item==='string'?item:item?.text).map(v=>String(v||'').trim());
 if(result.some(v=>!v||Buffer.byteLength(v,'utf8')>500||/(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(v)))throw new Error('Идеи Threads нарушают ограничения.');
 return result;
}
async function regenerateIdea(previous,index,ask=model.ask) {
 const out=await ask(regenerateIdeaPrompt(previous,index),{system:SYSTEM,timeoutMs:90000,maxTokens:450});
 const text=String(out||'').trim().replace(/^["']|["']$/g,'');
 if(!text||Buffer.byteLength(text,'utf8')>500||/(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(text))throw new Error('Новый черновик нарушает ограничения.');
 return text;
}
module.exports={generatePlan,generateReply,generatePost,generateDailyIdeas,regenerateIdea};
