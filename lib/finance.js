// lib/finance.js — распределение продажи подписки: копилка + доли участников

const sb = require('./supabase');

const escapeHtml = (s) => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const validMoney = (n, allowZero = false) => {
  if (n === '' || n == null || typeof n === 'boolean') return false;
  const v = Number(n), cents = v * 100;
  return Number.isFinite(v) && (allowZero ? v >= 0 : v > 0) && Number.isSafeInteger(Math.round(cents)) && Math.abs(cents - Math.round(cents)) < 1e-7;
};
const fmt = (n) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n);

// Основная функция: зафиксировать продажу подписки и разложить деньги
// plan    — {id, name, price, piggy_amount}
// buyer   — имя покупателя
// members — активные участники [{tg_id, name, share, role}]
// Вернёт запись продажи с начислениями
async function recordSale({ plan, buyer, members, createdBy, source }) {
  const piggy = Number(plan.piggy_amount);
  const price = Number(plan.price);
  const cents = Math.round(price * 100);
  const piggyCents = Math.round(piggy * 100);
  if (!validMoney(price, false) || !validMoney(piggy, true) || piggyCents > cents) throw new Error('Некорректная цена или вычет в копилку');
  const shares = members.map(m => Number(m.share));
  const totalShare = shares.reduce((a, b) => a + b, 0);
  if (!members.length || shares.some(x => !Number.isFinite(x) || x < 0) || Math.abs(totalShare - 100) > 0.001) throw new Error('Настройте доли активных участников: сумма должна быть 100%');
  const remainder = cents - piggyCents;
  const parts = members.map((m, i) => {
    const exact = remainder * shares[i] / totalShare;
    return { m, i, cents: Math.floor(exact), fraction: exact - Math.floor(exact) };
  });
  let left = remainder - parts.reduce((n, p) => n + p.cents, 0);
  for (const part of [...parts].sort((a, b) => b.fraction - a.fraction || a.i - b.i)) {
    if (left-- <= 0) break;
    part.cents++;
  }
  const profits = parts.map(({m, cents}) => ({ tg_id: m.tg_id, name: m.name, role: m.role, amount: cents / 100 }));
  const sale = await sb.rpc('crm_record_sale', {
    p_plan_id: plan.id, p_plan_name: plan.name, p_buyer: buyer,
    p_amount: cents / 100, p_piggy: piggyCents / 100, p_profits: profits,
    p_source: source, p_created_by: createdBy || null,
  });
  if (!sale?.id) throw new Error('Продажа не записана: проверьте миграцию crm_record_sale');

  return { sale, profits, piggy };
}

// Текущий баланс копилки
async function piggyBalance() {
  const tx = await sb.selectAll('bank_tx', { type: 'in.(piggy_in,piggy_out)', order: 'created_at.desc' });
  return tx.reduce((s, t) => s + (t.type === 'piggy_in' ? 1 : -1) * Math.round(Number(t.amount) * 100), 0) / 100;
}

// Общий баланс банка (доходы - расходы, копилка внутри)
async function bankBalance() {
  const tx = await sb.selectAll('bank_tx', { order: 'created_at.desc' });
  return tx.reduce((s, t) => {
    const a = Math.round(Number(t.amount) * 100);
    if (t.type === 'income') return s + a;
    if (t.type === 'expense' || t.type === 'piggy_out') return s - a;
    return s; // piggy_in — внутренний перевод, не меняет общий баланс
  }, 0) / 100;
}

// Начисления участника за период (продажи - расходы, назначенные на него)
async function memberAccrual(tgId, from, to) {
  const sales = await sb.selectAll('sales', {
    created_at: `gte.${from}`,
    order: 'created_at.desc',
  });
  let earned = 0;
  let count = 0;
  for (const s of sales) {
    if (new Date(s.created_at) >= new Date(to)) continue;
    const mine = (s.member_profits || []).find((p) => p.tg_id === Number(tgId));
    if (mine) { earned += Math.round(Number(mine.amount) * 100); count += 1; }
  }
  const expenses = await sb.selectAll('bank_tx', {
    type: 'eq.expense',
    member_tg: `eq.${tgId}`,
    created_at: `gte.${from}`,
  });
  let spent = 0;
  for (const e of expenses) {
    if (new Date(e.created_at) >= new Date(to)) continue;
    spent += Math.round(Number(e.amount) * 100);
  }
  return { earned: earned / 100, spent: spent / 100, total: (earned - spent) / 100, sales: count };
}

// Сводка для сообщения о продаже
function saleMessage(sale, profits, piggy, me) {
  const mine = profits.find((p) => p.tg_id === Number(me.tg_id));
  const others = profits.filter((p) => p.tg_id !== Number(me.tg_id));
  let t = `<b>Новая подписка!</b>\n\n`;
  t += `<b>${escapeHtml(sale.plan_name)}</b> — ${fmt(sale.amount)} ₽\n`;
  t += `Покупатель: ${escapeHtml(sale.buyer_name)}\n`;
  t += `В копилку: +${fmt(piggy)} ₽`;
  if (mine) t += `\nТвои: +${fmt(mine.amount)} ₽`;
  if (others.length) t += `\nКоманде: ${others.map((o) => `${escapeHtml(o.name)} ${fmt(o.amount)}₽`).join(', ')}`;
  t += `\n\n<i>Уведомление отправлено всем участникам</i>`;
  return t;
}

module.exports = { recordSale, piggyBalance, bankBalance, memberAccrual, saleMessage, fmt, validMoney };
