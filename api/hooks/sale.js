// api/hooks/sale.js — интеграция с основным проектом (frccd) через общую Supabase
// POST /api/hooks/sale  + заголовок x-hook-secret
// Body: { plan_name: "Подписка Premium", buyer_name: "Иван", amount: 3150, piggy_amount: 300 }
// Основной проект вызывает этот endpoint, когда человек купил подписку.

const sb = require('../../lib/supabase');
const finance = require('../../lib/finance');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const secret = process.env.FRCCD_HOOK_SECRET;
  if (secret && req.headers['x-hook-secret'] !== secret) {
    return res.status(401).json({ ok: false });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { plan_name, buyer_name, amount } = body;
    if (!plan_name || !buyer_name || !amount) {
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
    if (!members.length) return res.status(200).json({ ok: true, note: 'no members yet' });

    const { sale } = await finance.recordSale({
      plan: plans[0],
      buyer: buyer_name,
      members,
      createdBy: members.find((m) => m.role === 'owner')?.tg_id || null,
      source: 'frccd',
    });

    // Уведомления с анимацией
    const tg = require('../../lib/telegram');
    const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
    const me = members[0];
    await tg.notifyAll(members, finance.saleMessage(sale, sale.member_profits, sale.piggy_amount, me), `${APP_URL}/animations/duck_2.webp`);

    return res.status(200).json({ ok: true, sale_id: sale.id });
  } catch (e) {
    console.error('hook sale error:', e.message);
    return res.status(500).json({ ok: false, error: e.message });
  }
};
