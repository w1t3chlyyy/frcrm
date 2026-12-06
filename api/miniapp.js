// api/miniapp.js — единый API мини-аппа (POST { action, payload }, заголовок x-init-data)

const sb = require('../lib/supabase');
const finance = require('../lib/finance');
const { validateInitData } = require('../lib/miniapp-auth');
const { createTask, recordSaleAndNotify, ownerId, getMember } = require('./bot');

// Имя бота для пригласительных ссылок (спрашиваем Telegram, кэшируем в crm_settings)
async function botUsername() {
  const rows = await sb.select('crm_settings', { key: 'eq.bot_username', limit: 1 });
  if (rows[0]?.value?.username) return rows[0].value.username;
  const info = await require('../lib/telegram').call('getMe');
  if (info?.username) {
    await sb.insert('crm_settings', [{ key: 'bot_username', value: { username: info.username } }], true);
    return info.username;
  }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type,x-init-data');

  const auth = validateInitData(req.headers['x-init-data'] || '');
  if (!auth.ok || !auth.user) return res.status(401).json({ ok: false, error: 'unauthorized' });
  const tgId = auth.user.id;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, payload = {} } = body;
    const me = await getMember(tgId);
    if (!me) return res.json({ ok: true, needs_registration: true });
    const isOwner = me.role === 'owner';

    const owners = async () => {
      if (!isOwner) throw new Error('Только для владельца');
    };
    switch (action) {
      // ---------- Данные для всего мини-аппа ----------
      case 'state': {
        // Цены тарифов подтягиваются из таблицы проекта frccd (если настроен источник)
        require('../lib/plans-sync').syncPlans().catch(() => {});
        const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
        const accrual = await finance.memberAccrual(tgId, weekAgo, new Date().toISOString());
        const myTasks = await sb.select('tasks', { assignee_tg: `eq.${tgId}`, status: 'in.(open,reported)', order: 'deadline.asc', limit: 20 });
        const recentSales = await sb.select('sales', { order: 'created_at.desc', limit: 10 });
        const piggy = await finance.piggyBalance();
        const bank = await finance.bankBalance();
        const plans = await sb.select('plans', { is_active: 'eq.true', order: 'sort.asc' });
        const monthStart = new Date(now().getFullYear(), now().getMonth(), 1).toISOString();
        const monthSales = (await sb.select('sales', { order: 'created_at.desc', limit: 100 })).filter((s) => s.created_at >= monthStart);
        const members = isOwner ? await sb.select('members', { is_active: 'eq.true', order: 'role.desc' }) : undefined;
        const tasksAll = isOwner ? await sb.select('tasks', { status: 'in.(open,reported)', order: 'deadline.asc', limit: 30 }) : undefined;
        const bankTx = await sb.select('bank_tx', { order: 'created_at.desc', limit: 30 });
        const myPayouts = await sb.select('payouts', { member_tg: `eq.${tgId}`, order: 'period_end.desc', limit: 5 });
        const pendingPayouts = isOwner ? await sb.select('payouts', { status: 'eq.pending', order: 'period_end.desc' }) : undefined;
        const source = isOwner ? await require('../lib/plans-sync').getSource().catch(() => ({})) : {};
        const invites = isOwner
          ? (await sb.select('crm_settings', { key: 'like.invite:*', order: 'key.asc' })).map((r) => ({ code: String(r.key).slice('invite:'.length), ...(r.value || {}) }))
          : undefined;
        const botName = isOwner ? await botUsername().catch(() => null) : null;
        return res.json({
          ok: true,
          me, members, plans,
          plansSource: source.table || null,
          invites, botUsername: botName,
          accrual, myTasks, tasksAll,
          recentSales, monthSalesCount: monthSales.length, monthSalesSum: monthSales.reduce((s, x) => s + Number(x.amount), 0),
          piggy, bank, bankTx, myPayouts, pendingPayouts,
        });
      }

      // ---------- Участник ----------
      case 'set_details': {
        await sb.update('members', { bank_details: String(payload.bank_details || '').slice(0, 500) }, { tg_id: `eq.${tgId}` });
        return res.json({ ok: true });
      }
      case 'report_task': {
        const task = (await sb.select('tasks', { id: `eq.${payload.task_id}`, limit: 1 }))[0];
        if (!task || task.assignee_tg !== tgId) return res.json({ ok: false, error: 'не твоя задача' });
        await sb.update('tasks', { status: 'reported', report_text: payload.text, reported_at: new Date().toISOString() }, { id: `eq.${task.id}` });
        const owner = await ownerId();
        await require('../lib/telegram').send(
          owner,
          `<b>Отчёт по задаче #${task.id}</b>\n\n<b>${task.title}</b>\nОт: ${me.name}\n\n${payload.text}`,
          { reply_markup: { inline_keyboard: [[{ text: 'Принять', callback_data: `accept:${task.id}` }]] } }
        );
        return res.json({ ok: true });
      }

      // ---------- Владелец: продажи ----------
      case 'record_sale': {
        await owners();
        const plan = (await sb.select('plans', { id: `eq.${payload.plan_id}`, limit: 1 }))[0];
        if (!plan) return res.json({ ok: false, error: 'тариф не найден' });
        const { sale, profits } = await recordSaleAndNotify({ plan, buyer: payload.buyer || '—', createdBy: tgId, source: 'miniapp' });
        return res.json({ ok: true, sale, profits });
      }
      case 'add_expense': {
        await owners();
        await sb.insert('bank_tx', [
          {
            type: payload.from_piggy ? 'piggy_out' : 'expense',
            amount: Number(payload.amount),
            title: payload.title || 'Расход',
            member_tg: payload.member_tg || null,
            created_by: tgId,
          },
        ]);
        return res.json({ ok: true });
      }
      case 'piggy_out': {
        await owners();
        await sb.insert('bank_tx', [{ type: 'piggy_out', amount: Number(payload.amount), title: payload.title || 'Закуп', created_by: tgId }]);
        return res.json({ ok: true });
      }

      // ---------- Владелец: задачи ----------
      case 'create_task': {
        await owners();
        const task = await createTask({
          title: payload.title,
          details: payload.details || '',
          assigneeTg: payload.assignee_tg || null,
          deadline: payload.deadline || null,
          needsReport: payload.needs_report !== false,
          createdBy: tgId,
        });
        return res.json({ ok: true, task });
      }
      case 'accept_task': {
        await owners();
        await sb.update('tasks', { status: 'done' }, { id: `eq.${payload.task_id}` });
        return res.json({ ok: true });
      }

      // ---------- Владелец: команда и тарифы ----------
      case 'update_member': {
        await owners();
        const patch = {};
        if (payload.share !== undefined) patch.share = Number(payload.share);
        if (payload.bank_details !== undefined) patch.bank_details = payload.bank_details;
        if (payload.is_active !== undefined) patch.is_active = !!payload.is_active;
        if (payload.role !== undefined) patch.role = payload.role;
        await sb.update('members', patch, { tg_id: `eq.${payload.tg_id}` });
        return res.json({ ok: true });
      }
      case 'update_plan': {
        await owners();
        const patch = {};
        if (payload.name !== undefined) patch.name = payload.name;
        if (payload.price !== undefined) patch.price = Number(payload.price);
        if (payload.piggy_amount !== undefined) patch.piggy_amount = Number(payload.piggy_amount);
        if (payload.is_active !== undefined) patch.is_active = !!payload.is_active;
        await sb.update('plans', patch, { id: `eq.${payload.id}` });
        return res.json({ ok: true });
      }
      case 'set_plans_source': {
        await owners();
        const table = String(payload.table || '').trim();
        if (table) {
          const rows = await sb.select(table, { limit: 1 });
          if (!Array.isArray(rows)) throw new Error('Таблица не найдена в Supabase');
          await sb.insert('crm_settings', [{ key: 'plans_source', value: { table } }], true);
        } else {
          await sb.remove('crm_settings', { key: 'eq.plans_source' });
        }
        const changed = table ? await require('../lib/plans-sync').syncPlans() : null;
        return res.json({ ok: true, changed: changed ? changed.changed : 0 });
      }

      // ---------- Владелец: пригласительные ссылки ----------
      case 'create_invite': {
        await owners();
        const code = require('crypto').randomBytes(4).toString('hex').toUpperCase();
        await sb.insert('crm_settings', [{ key: `invite:${code}`, value: {
          max_uses: Math.max(1, Math.min(50, Number(payload.max_uses) || 1)),
          uses: 0,
          active: true,
          created_at: new Date().toISOString(),
        } }]);
        return res.json({ ok: true, code });
      }
      case 'toggle_invite': {
        await owners();
        const key = `invite:${String(payload.code || '').toUpperCase()}`;
        const rows = await sb.select('crm_settings', { key: `eq.${key}`, limit: 1 });
        if (!rows.length) return res.json({ ok: false, error: 'Ссылка не найдена' });
        await sb.insert('crm_settings', [{ key, value: { ...rows[0].value, active: !!payload.active } }], true);
        return res.json({ ok: true });
      }
      case 'mark_paid': {
        await owners();
        await sb.update('payouts', { status: 'paid', paid_at: new Date().toISOString() }, { id: `eq.${payload.payout_id}` });
        const payout = (await sb.select('payouts', { id: `eq.${payload.payout_id}`, limit: 1 }))[0];
        if (payout) await require('../lib/telegram').send(payout.member_tg, `Выплата отправлена: <b>${finance.fmt(payout.amount)} ₽</b>. Проверь счёт!`);
        return res.json({ ok: true });
      }

      default:
        return res.json({ ok: false, error: 'unknown action' });
    }
  } catch (e) {
    console.error('miniapp error:', e.message);
    return res.json({ ok: false, error: e.message });
  }
};

function now() {
  return new Date();
}
