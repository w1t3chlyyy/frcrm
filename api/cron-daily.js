// api/cron-daily.js — ежедневные напоминания по задачам (Vercel Cron, 9:00)
// 1) участникам: задачи с дедлайном сегодня
// 2) владельцу: просроченные задачи

const sb = require('../lib/supabase');
const tg = require('../lib/telegram');

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = (req.headers.authorization || '').replace('Bearer ', '');
    if (auth !== secret) return res.status(401).json({ ok: false });
  }

  try {
    const now = new Date();
    const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59).toISOString();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

    // Задачи, дедлайн которых сегодня или просрочен, но статус ещё открыт
    const tasks = await sb.select('tasks', { status: 'eq.open', order: 'deadline.asc', limit: 100 });

    let reminded = 0;
    for (const t of tasks) {
      if (!t.deadline || !t.assignee_tg) continue;
      if (t.deadline > todayStart && t.deadline <= dayEnd) {
        await tg.send(
          t.assignee_tg,
          `<b>Напоминание</b>\n\nСегодня дедлайн: <b>${t.title}</b>\nДедлайн: ${new Date(t.deadline).toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit' })}\n\nНе забудь отправить отчёт!`,
          { reply_markup: { inline_keyboard: [[{ text: 'Отчитаться', callback_data: `report:${t.id}` }]] } }
        );
        reminded++;
      }
    }

    // Просроченные — владельцу
    const owner = (await sb.select('members', { role: 'eq.owner', limit: 1 }))[0];
    if (owner) {
      const overdue = tasks.filter((t) => t.deadline && t.deadline < todayStart);
      if (overdue.length) {
        let t = `Дедлайн: <b>Просроченные задачи</b>\n\n`;
        for (const task of overdue) {
          const assignee = (await sb.select('members', { tg_id: `eq.${task.assignee_tg}`, limit: 1 }))[0];
          t += `• <b>${task.title}</b> — ${assignee?.name || 'не назначен'} (дедлайн ${new Date(task.deadline).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})\n`;
        }
        await tg.send(owner.tg_id, t);
      }
    }

    return res.status(200).json({ ok: true, reminded });
  } catch (e) {
    console.error('cron-daily error:', e.message);
    return res.status(500).json({ ok: false, error: e.message });
  }
};
