// api/hooks/sale.js — интеграция с основным проектом (frccd) через общую Supabase
// POST /api/hooks/sale  + заголовок x-hook-secret
// Body: { plan_name: "Подписка Premium", buyer_name: "Иван", amount: 3150, piggy_amount: 300 }
// Основной проект вызывает этот endpoint, когда человек купил подписку.

const sb = require('../../lib/supabase');
const finance = require('../../lib/finance');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const secret = process.env.FRCCD_HOOK_SECRET;
  if (!secret || req.headers['x-hook-secret'] !== secret) {
    return res.status(401).json({ ok: false });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { plan_name, buyer_name, amount } = body;
    if (!plan_name || !buyer_name || !finance.validMoney(amount, false) || (body.piggy_amount != null && (!finance.validMoney(body.piggy_amount, true) || Number(body.piggy_amount) > Number(amount)))) {
      return res.status(400).json({ ok: false, error: 'plan_name, buyer_name, amount required' });
    }

    // Ищем тариф по названию; если нет — создаём с переданными ценами
    let plans = await sb.select('plans', { name: `eq.${plan_name}`, limit: 1 });
    if (!plans.length) {
      plans = await sb.insert('plans', [
        { name: plan_name, price: Number(amount), piggy_amount: Number(body.piggy_amount) || 0, sort: 10 },
      ]);
    }

    const members = await sb.select('members', { is_active: 'eq.true' });
    if (!members.length) return res.status(503).json({ ok: false, error: 'no active members: sale not recorded' });

    const { sale } = await finance.recordSale({
      plan: { ...plans[0], price: Number(amount), piggy_amount: body.piggy_amount == null ? plans[0].piggy_amount : Number(body.piggy_amount) },
      buyer: buyer_name,
      members,
      createdBy: members.find((m) => m.role === 'owner')?.tg_id || null,
      source: 'frccd',
    });

    // Уведомления с анимацией
    const tg = require('../../lib/telegram');
    const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
    for (const member of members) {
      try { await tg.sendAnimation(member.tg_id, `${APP_URL}/animations/duck_2.webp`, finance.saleMessage(sale, sale.member_profits, sale.piggy_amount, member)); }
      catch (e) { console.error('sale notification:', e.message); }
    }

    return res.status(200).json({ ok: true, sale_id: sale.id });
  } catch (e) {
    console.error('hook sale error:', e.message);
    return res.status(500).json({ ok: false, error: e.message });
  }
};
