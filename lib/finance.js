// lib/finance.js — распределение продажи подписки: копилка + доли участников

const sb = require('./supabase');

const fmt = (n) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n);

// Основная функция: зафиксировать продажу подписки и разложить деньги
// plan    — {id, name, price, piggy_amount}
// buyer   — имя покупателя
// members — активные участники [{tg_id, name, share, role}]
// Вернёт запись продажи с начислениями
async function recordSale({ plan, buyer, members, createdBy, source }) {
  const piggy = Number(plan.piggy_amount) || 0;
  const price = Number(plan.price);
  const remainder = price - piggy; // делится по долям
  const totalShare = members.reduce((s, m) => s + Number(m.share || 0), 0);

  const profits = members.map((m) => {
    const share = totalShare > 0 ? Number(m.share) / totalShare : 0;
    return {
      tg_id: m.tg_id,
      name: m.name,
      role: m.role,
      amount: Math.round(remainder * share * 100) / 100,
    };
  });

  const [sale] = await sb.insert('sales', [
    {
      plan_id: plan.id,
      plan_name: plan.name,
      buyer_name: buyer,
      amount: price,
      piggy_amount: piggy,
      member_profits: profits,
      source,
      created_by: createdBy,
    },
  ]);

  // Банк: доход + пополнение копилки
  await sb.insert('bank_tx', [
    { type: 'income', amount: price, title: `Подписка ${plan.name} — ${buyer}`, sale_id: sale.id, created_by: createdBy },
    { type: 'piggy_in', amount: piggy, title: `Копилка: вычет с подписки ${plan.name} — ${buyer}`, sale_id: sale.id, created_by: createdBy },
  ]);

  return { sale, profits, piggy };
}

// Текущий баланс копилки
async function piggyBalance() {
  const tx = await sb.select('bank_tx', { type: 'in.(piggy_in,piggy_out)', order: 'created_at.desc' });
  return tx.reduce((s, t) => s + (t.type === 'piggy_in' ? Number(t.amount) : -Number(t.amount)), 0);
}

// Общий баланс банка (доходы - расходы, копилка внутри)
async function bankBalance() {
  const tx = await sb.select('bank_tx', { order: 'created_at.desc' });
  return tx.reduce((s, t) => {
    const a = Number(t.amount);
    if (t.type === 'income') return s + a;
    if (t.type === 'expense' || t.type === 'piggy_out') return s - a;
    return s; // piggy_in — внутренний перевод, не меняет общий баланс
  }, 0);
}

// Начисления участника за период (продажи - расходы, назначенные на него)
async function memberAccrual(tgId, from, to) {
  const sales = await sb.select('sales', {
    created_at: `gte.${from}`,
    order: 'created_at.desc',
  });
  let earned = 0;
  let count = 0;
  for (const s of sales) {
    if (new Date(s.created_at) > new Date(to)) continue;
    const mine = (s.member_profits || []).find((p) => p.tg_id === Number(tgId));
    if (mine) { earned += Number(mine.amount); count += 1; }
  }
  const expenses = await sb.select('bank_tx', {
    type: 'eq.expense',
    member_tg: `eq.${tgId}`,
    created_at: `gte.${from}`,
  });
  let spent = 0;
  for (const e of expenses) {
    if (new Date(e.created_at) > new Date(to)) continue;
    spent += Number(e.amount);
  }
  return { earned, spent, total: earned - spent, sales: count };
}

// Сводка для сообщения о продаже
function saleMessage(sale, profits, piggy, me) {
  const mine = profits.find((p) => p.tg_id === Number(me.tg_id));
  const others = profits.filter((p) => p.tg_id !== Number(me.tg_id));
  let t = `🦆 <b>Новая подписка!</b>\n\n`;
  t += `<b>${sale.plan_name}</b> — ${fmt(sale.amount)} ₽\n`;
  t += `Покупатель: ${sale.buyer_name}\n`;
  t += `В копилку: +${fmt(piggy)} ₽`;
  if (mine) t += `\nТвои: +${fmt(mine.amount)} ₽`;
  if (others.length) t += `\nКоманде: ${others.map((o) => `${o.name} ${fmt(o.amount)}₽`).join(', ')}`;
  t += `\n\n<i>Уведомление отправлено всем участникам</i>`;
  return t;
}

module.exports = { recordSale, piggyBalance, bankBalance, memberAccrual, saleMessage, fmt };
