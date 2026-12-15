'use strict';
const {SYSTEM, planningPrompt, replyPrompt, postPrompt}=require('./threads-policy');
const model=require('./gemini');

async function generatePlan(notes, ask=model.askRusapix) {
  if (typeof notes!=='string' || notes.length>1200) throw new Error('Пожелания должны быть не длиннее 1200 символов.');
  const out=await ask(planningPrompt(notes),{system:SYSTEM,timeoutMs:195000,maxTokens:2800});
  if (typeof out!=='string' || !out.trim()) throw new Error('RusApix не настроен или вернул пустой ответ.');
  if (out.length>3900) throw new Error('План получился слишком длинным. Попробуйте ещё раз.');
  return out.trim();
}
async function generateReply(post, ask=model.askRusapix) {
  const out=await ask(replyPrompt(post),{system:SYSTEM,timeoutMs:90000,maxTokens:300});
  if (typeof out!=='string'||!out.trim()) throw new Error('RusApix не настроен или вернул пустой ответ.');
  const text=out.trim();
  if (Buffer.byteLength(text,'utf8')>500 || /(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(text)) throw new Error('Черновик ответа нарушает ограничения; требуется пересоздание.');
  return text;
}
async function generatePost(topic, ask=model.askRusapix) {
 const out=await ask(postPrompt(topic),{system:SYSTEM,timeoutMs:90000,maxTokens:350});
 if(typeof out!=='string'||!out.trim())throw new Error('RusApix не настроен или вернул пустой ответ.');
 const text=out.trim();
 if(Buffer.byteLength(text,'utf8')>500 || /(https?:\/\/|www\.|t\.me\/|@[A-Za-z0-9_]+)/i.test(text))throw new Error('Черновик поста нарушает ограничения.');
 return text;
}
module.exports={generatePlan,generateReply,generatePost};
