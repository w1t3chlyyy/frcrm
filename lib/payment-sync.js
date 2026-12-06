// Доставка подтверждённых оплат frccd. Повторная обработка идемпотентна в Postgres.
const sb=require('./supabase');
const tg=require('./telegram');
const finance=require('./finance');
const APP_URL=(process.env.APP_URL||'').replace(/\/$/,'');
async function processPayment(id) {
  const result=await sb.rpc('crm_process_payment_event',{p_payment_id:id});
  if (!result || !['recorded','already_recorded','pending','not_found'].includes(result.status)) throw new Error('Некорректный ответ CRM');
  return result;
}
async function deliverNotifications(limit=5) {
  const rows=await sb.rpc('crm_claim_payment_notifications',{p_limit:limit}) || [];
  let sent=0;
  for(const row of rows) {
    try {
      const [event]=await sb.select('crm_payment_events',{payment_id:`eq.${row.payment_id}`,limit:1});
      const [sale]=event?.sale_id ? await sb.select('sales',{id:`eq.${event.sale_id}`,limit:1}) : [];
      const [member]=await sb.select('members',{tg_id:`eq.${row.member_tg}`,is_active:'eq.true',limit:1});
      if(!sale) throw new Error('Продажа не найдена');
      if(!member) { await sb.update('crm_payment_notifications',{sent_at:new Date().toISOString(),last_error:'участник отключён'},{id:`eq.${row.id}`,sent_at:'is.null'}); continue; }
      await tg.sendAnimation(row.member_tg,`${APP_URL}/animations/duck_2.webp`,finance.saleMessage(sale,sale.member_profits||[],sale.piggy_amount,member));
      await sb.update('crm_payment_notifications',{sent_at:new Date().toISOString(),last_error:null},{id:`eq.${row.id}`,sent_at:'is.null'});sent++;
    } catch(e) {
      try { await sb.update('crm_payment_notifications',{last_error:String(e.message).slice(0,250)},{id:`eq.${row.id}`,sent_at:'is.null'}); } catch {}
      console.error('payment notification failed:',String(e.message).slice(0,120));
    }
  }
  return sent;
}
async function drain(limit=5) {
  const events=await sb.select('crm_payment_events',{sale_id:'is.null',next_attempt:`lte.${new Date().toISOString()}`,order:'next_attempt.asc',limit});
  let recorded=0,pending=0;
  for(const event of events) {const r=await processPayment(event.payment_id);if(r.status==='recorded') recorded++; else if(r.status==='pending') pending++;}
  const sent=await deliverNotifications(limit);
  return {recorded,pending,sent};
}
module.exports={processPayment,deliverNotifications,drain};
