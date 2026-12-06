const {test}=require('node:test');const assert=require('node:assert/strict');process.env.CRON_SECRET='secret';
const sb=require('../lib/supabase'),tg=require('../lib/telegram');let messages=[];
sb.select=async(table)=>table==='tasks'?[{id:1,title:'Без отчёта',assignee_tg:7,needs_report:false,deadline:new Date().toISOString()},{id:2,title:'С отчётом',assignee_tg:7,needs_report:true,deadline:new Date().toISOString()}]:[];
tg.send=async(chat,text,extra)=>{messages.push({chat,text,extra})};
const handler=require('../api/cron-daily');
test('daily reminders use appropriate inline buttons',async()=>{messages=[];const r={status(){return this},json(b){this.body=b;return this}};await handler({headers:{authorization:'Bearer secret'}},r);assert.equal(r.body.ok,true);assert.equal(messages.length,2);assert.equal(messages[0].extra.reply_markup.inline_keyboard[0][0].callback_data,'complete:1');assert.equal(messages[1].extra.reply_markup.inline_keyboard[0][0].callback_data,'report:2');});
