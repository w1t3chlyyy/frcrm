// Owner-only CRM assistant. The provider receives the user request, not raw database contents or secrets.
const sb = require('./supabase');
const gemini = require('./gemini');
const finance = require('./finance');
const projectContext = require('./project-context');
const crypto = require('node:crypto');
const SYSTEM = `Контекст продукта:\n${projectContext}\n\nТы помощник владельца CRM. Верни строго JSON: {"answer":"краткий ответ на русском","action":null} или {"answer":"пояснение","action":{...}}. Действия: {"type":"add_to_piggy","amount":число,"source":"external" или "bank" или null}, {"type":"list_plans"}, {"type":"list_members"}, {"type":"list_tasks"}, {"type":"create_task","title":"...","assignee":"имя или @username, либо null","deadline":"ISO дата или null","needs_report":true}, {"type":"update_plan","plan":"точное название тарифа","name":"новое имя (необязательно)","price":число (необязательно),"piggy_amount":число (необязательно),"is_active":true/false (необязательно)}. Для пополнения копилки укажи source="external" только если явно сказано, что это новые деньги извне, "bank" только если явно сказано, что из общего банка, иначе null. Если сумму указали, а источник не указан, верни add_to_piggy с source=null; приложение само уточнит источник. Не угадывай источник, сумму, задачи и тарифы. При неоднозначности или неподдерживаемом действии запроси уточнение. Только одно действие. Все изменения подтверждает пользователь. Не предлагай SQL, иные движения денег, реквизиты или секреты.`;
async function propose(prompt) {
  const raw=await gemini.ask(prompt,{json:true,system:SYSTEM,timeoutMs:195000});
  if(!raw) return {answer:'AI не настроен: нужен ключ Gemini или RusApix.',action:null};
  let result; try { result=JSON.parse(raw); } catch { throw new Error('Не удалось разобрать ответ нейросети. Попробуйте уточнить запрос.'); }
  const a=result.action;
  return {answer:String(result.answer || 'Уточните запрос.').slice(0,1000),action:a && typeof a==='object' && !Array.isArray(a) ? a : null};
}
async function prepare(a) {
  if (!a || typeof a !== 'object') throw new Error('Неверное действие');
  if (a.type==='add_to_piggy') {
    if (!finance.validMoney(a.amount, false) || Number(a.amount)>999999999999.99) throw new Error('Укажите положительную сумму с точностью до копейки.');
    if (a.source === 'bank') return {text:'Перевод из общего банка в копилку через AI пока не поддерживается. Внешние деньги без вашего подтверждения записаны не будут.'};
    if (a.source != null && a.source !== 'external') throw new Error('Не удалось определить источник пополнения. Уточните запрос.');
    return {action:{type:'add_to_piggy',amount:Number(a.amount),source:'external',needs_source_confirmation:a.source == null}};
  }
  if (a.type==='list_plans') {
    const rows=await sb.select('plans',{is_active:'eq.true',select:'id,name,price,piggy_amount',order:'sort.asc',limit:50});
    return {text: rows.map(p=>`${p.name}: ${p.price} ₽, в копилку ${p.piggy_amount} ₽`).join('\n') || 'Тарифов нет.'};
  }
  if (a.type==='list_members') {
    const rows=await sb.select('members',{is_active:'eq.true',select:'name,share',limit:50});
    return {text: rows.map(m=>`${m.name}: доля ${m.share}%`).join('\n') || 'Участников нет.'};
  }
  if (a.type==='list_tasks') {
    const rows=await sb.select('tasks',{status:'in.(open,reported)',select:'title,status',limit:50});
    return {text: rows.map(t=>`${t.title} — ${t.status==='reported'?'отчёт отправлен':'в работе'}`).join('\n') || 'Открытых задач нет.'};
  }
  if (a.type==='create_task') {
    const title=String(a.title || '').trim(); if(!title || title.length>200) throw new Error('Уточните название задачи.');
    let member=null;
    if (a.assignee) {
      const members=await sb.select('members',{is_active:'eq.true',select:'tg_id,name,username',limit:50});
      const name=String(a.assignee).trim().replace(/^@/,'').toLocaleLowerCase('ru');
      const matches=members.filter(m=>[m.name,m.username].some(s=>s && s.toLocaleLowerCase('ru')===name));
      if(matches.length!==1) throw new Error('Исполнитель не найден или имя неоднозначно. Уточните полное имя или @username.'); member=matches[0];
    }
    let deadline=null; if(a.deadline) { const d=new Date(a.deadline); if(isNaN(d.getTime())) throw new Error('Уточните срок задачи.'); deadline=d.toISOString(); }
    return {action:{type:'create_task',title,assignee_tg:member?.tg_id??null,assignee_name:member?.name??null,deadline,needs_report:a.needs_report!==false}};
  }
  if (a.type==='update_plan') {
    const plans=await sb.select('plans',{is_active:'eq.true',select:'id,name,price,piggy_amount,is_active',limit:50});
    const name=String(a.plan||'').trim().toLocaleLowerCase('ru');
    const matches=plans.filter(p=>p.name.trim().toLocaleLowerCase('ru')===name);
    if(matches.length!==1) throw new Error('Тариф не найден или название неоднозначно.');
    return {action:validatePlan(a,matches[0])};
  }
  throw new Error('Такое действие не разрешено. Поддерживаются просмотр и изменение тарифов, просмотр команды и задач, создание задачи и внешнее пополнение копилки.');
}
function validatePlan(a,old) {
  const patch={};
  if(a.name!==undefined) {const name=String(a.name).trim(); if(!name||name.length>80) throw new Error('Некорректное название тарифа.'); patch.name=name;}
  if(a.price!==undefined) patch.price=Number(a.price);
  if(a.piggy_amount!==undefined) patch.piggy_amount=Number(a.piggy_amount);
  if(a.is_active!==undefined) {if(typeof a.is_active!=='boolean') throw new Error('Некорректный статус тарифа.'); patch.is_active=a.is_active;}
  if(!Object.keys(patch).length || !finance.validMoney(patch.price ?? Number(old.price),false) || !finance.validMoney(patch.piggy_amount ?? Number(old.piggy_amount),true) || (patch.piggy_amount ?? Number(old.piggy_amount)) > (patch.price ?? Number(old.price))) throw new Error('Проверьте цену и вычет в копилку.');
  return {type:'update_plan',id:old.id,patch,plan_name:old.name};
}
function preview(a) {
  if(a.type==='add_to_piggy') return `Внешнее пополнение: ${finance.fmt(a.amount)} ₽\nКопилка: +${finance.fmt(a.amount)} ₽\nОбщий банк: +${finance.fmt(a.amount)} ₽\nЭто новые деньги извне, а не перевод из общего банка.`;
  if(a.type==='create_task') return `Создать задачу: ${a.title}\nИсполнитель: ${a.assignee_name || 'не указан'}\nСрок: ${a.deadline || 'без срока'}\nОтчёт: ${a.needs_report ? 'нужен' : 'не нужен'}`;
  return `Изменить тариф ${a.plan_name}:\n${Object.entries(a.patch).map(([k,v])=>`${{name:'Название',price:'Цена, ₽',piggy_amount:'В копилку, ₽',is_active:'Активен'}[k]}: ${v}`).join('\n')}`;
}
async function savePending(chatId, owner, action) {
  const nonce=crypto.randomBytes(8).toString('hex');
  await sb.insert('crm_settings',[{key:`ai_pending:${chatId}`,value:{nonce,owner,action,expires:Date.now()+300000}}],true); return nonce;
}
async function takePending(chatId, owner, nonce) {
  if(!/^[0-9a-f]{16}$/.test(nonce)) return null;
  const rows=await sb.remove('crm_settings',{key:`eq.ai_pending:${chatId}`,'value->>nonce':`eq.${nonce}`,'value->>owner':`eq.${owner}`});
  const v=rows[0]?.value; return v && v.expires>Date.now() ? v.action : null;
}
async function execute(a, createTask, owner, nonce) {
  if(a.type==='add_to_piggy') {
    if(a.source!=='external' || !finance.validMoney(a.amount,false) || Number(a.amount)>999999999999.99 || !/^[0-9a-f]{16}$/.test(String(nonce||''))) throw new Error('Некорректное пополнение.');
    const result=await sb.rpc('crm_ai_piggy_deposit',{p_nonce:nonce,p_owner_tg:owner,p_amount:Number(a.amount),p_source:'external'});
    if (!result || !['recorded','already_recorded'].includes(result.status)) throw new Error('Не удалось подтвердить запись пополнения.');
    return result;
  }
  if(a.type==='create_task') {
    if(a.assignee_tg) { const m=await sb.select('members',{tg_id:`eq.${a.assignee_tg}`,is_active:'eq.true',limit:1}); if(!m.length) throw new Error('Исполнитель больше не активен.'); }
    return createTask({title:a.title,assigneeTg:a.assignee_tg,deadline:a.deadline,needsReport:a.needs_report,createdBy:owner});
  }
  if(a.type==='update_plan') {
    const plans=await sb.select('plans',{id:`eq.${a.id}`,limit:1}); if(!plans.length) throw new Error('Тариф не найден.');
    const valid=validatePlan(a.patch,plans[0]); return sb.update('plans',valid.patch,{id:`eq.${a.id}`});
  }
  throw new Error('Действие не разрешено.');
}
module.exports={propose,prepare,preview,savePending,takePending,execute};
