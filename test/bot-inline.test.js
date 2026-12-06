const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
process.env.APP_URL='https://example.com';process.env.WEBHOOK_SECRET='secret';process.env.TELEGRAM_BOT_TOKEN='token';
const sb=require('../lib/supabase'),tg=require('../lib/telegram');
let messages,calls,writes,role,active,tasks;
beforeEach(()=>{
 messages=[];calls=[];writes=[];role='owner';active=true;tasks=[];
 sb.select=async(table,query)=>{
  if(table==='members')return [{tg_id:7,name:'Тимур',username:'timur',role,is_active:active}];
  if(table==='tasks')return query.id ? tasks.filter(t=>t.id===Number(query.id.slice(3))) : tasks;
  if(table==='plans')return [{id:1,name:'Start',price:990}];
  return [];
 };
 sb.insert=async(table,rows)=>{writes.push({table,rows});return rows};
 sb.update=async(table,patch,where)=>{writes.push({table,patch,where});return [patch]};
 tg.send=async(chat,text,extra={})=>{messages.push({chat,text,extra});return {}};
 tg.sendAnimation=async(chat,url,text,extra={})=>{messages.push({chat,text,extra,animation:url});return {}};
 tg.call=async(method,payload)=>{calls.push({method,payload});return {}};
});
const handler=require('../api/bot');
function response(){return {status(n){this.code=n;return this},json(v){this.body=v;return this}}}
async function run(update){const res=response();await handler({method:'POST',headers:{'x-telegram-bot-api-secret-token':'secret'},body:update},res);assert.equal(res.body.ok,true);}
const chat={id:7,type:'private'},user={id:7,first_name:'Тимур'};
const message=text=>({message:{chat,from:user,text}});
const callback=data=>({callback_query:{id:'cb',message:{chat},from:user,data}});
test('start removes old reply keyboard and sends inline webapp and owner actions',async()=>{
 await run(message('/start'));
 const removal=messages.find(m=>m.extra.reply_markup?.remove_keyboard);assert.ok(removal);
 const menu=messages.find(m=>m.extra.reply_markup?.inline_keyboard)?.extra.reply_markup.inline_keyboard.flat();
 assert.ok(menu);assert.equal(menu.find(b=>b.text==='Открыть CRM').web_app.url,'https://example.com');
 assert.equal(menu.find(b=>b.text==='Продана подписка').callback_data,'menu:sale');
 assert.ok(menu.every(b=>!b.keyboard));
});
test('member menu excludes sale and crafted owner callback is denied',async()=>{
 role='member';await run(message('/start'));
 const menu=messages.find(m=>m.extra.reply_markup?.inline_keyboard).extra.reply_markup.inline_keyboard.flat();
 assert.equal(menu.some(b=>b.callback_data==='menu:sale'),false);
 writes=[];calls=[];await run(callback('menu:sale'));assert.equal(writes.length,0);assert.equal(calls.at(-1).payload.text,'Действие недоступно');
});
test('owner inline sale opens inline plans and acknowledges callback',async()=>{
 await run(callback('menu:sale'));assert.ok(calls.some(c=>c.method==='answerCallbackQuery'));
 assert.equal(messages.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data,'sale:1');
});
test('task list uses inline complete or report only for open tasks',async()=>{
 role='member';tasks=[{id:4,title:'Обычная',assignee_tg:7,status:'open',needs_report:false},{id:5,title:'С отчётом',assignee_tg:7,status:'open',needs_report:true},{id:6,title:'Отправлена',assignee_tg:7,status:'reported',needs_report:true}];
 await run(callback('menu:tasks'));const keys=messages.at(-1).extra.reply_markup.inline_keyboard.flat();
 assert.deepEqual(keys.map(x=>x.callback_data),['complete:4','report:5']);
});
test('complete callback only updates own open task with no report',async()=>{
 role='member';tasks=[{id:4,title:'Обычная',assignee_tg:7,status:'open',needs_report:false}];
 await run(callback('complete:4'));assert.equal(writes[0].patch.status,'done');assert.equal(writes[0].where.assignee_tg,'eq.7');
 writes=[];tasks[0].assignee_tg=8;await run(callback('complete:4'));assert.equal(writes.length,0);assert.equal(calls.at(-1).payload.text,'Задача недоступна');
});
test('inactive members cannot open menu through callbacks or start',async()=>{
 active=false;await run(callback('menu:balance'));assert.equal(calls.at(-1).payload.text,'Действие недоступно');
 await run(message('/start'));assert.match(messages.at(-1).text,/отключён/);assert.equal(messages.at(-1).extra.reply_markup.remove_keyboard,true);
});
test('new tasks without report have inline completion button',async()=>{
 sb.insert=async(table,rows)=>table==='tasks'?[{id:42,...rows[0]}]:rows;
 await handler.createTask({title:'Тест',assigneeTg:7,needsReport:false,createdBy:7});
 assert.deepEqual(messages.at(-1).extra.reply_markup.inline_keyboard[0][0],{text:'Выполнено',callback_data:'complete:42'});
});
