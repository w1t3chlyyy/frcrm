// api/cron-daily.js — ежедневные напоминания по задачам (Vercel Cron, 9:00)
// 1) участникам: задачи с дедлайном сегодня
// 2) владельцу: просроченные задачи

const sb = require('../lib/supabase');
const tg = require('../lib/telegram');
const esc = (s) => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'CRON_SECRET не настроен' });
  if (secret) {
    const auth = (req.headers.authorization || '').replace('Bearer ', '');
    if (auth !== secret) return res.status(401).json({ ok: false });
  }

  try {
    const now = new Date(Date.now() + 3 * 3600000);
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 3 * 3600000;
    const todayStart = new Date(start).toISOString();
    const dayEnd = new Date(start + 86400000 - 1).toISOString();

    // Задачи, дедлайн которых сегодня или просрочен, но статус ещё открыт
    const tasks = await sb.select('tasks', { status: 'eq.open', order: 'deadline.asc', limit: 100 });

    let reminded = 0;
    for (const t of tasks) {
      if (!t.deadline || !t.assignee_tg) continue;
      if (t.deadline >= todayStart && t.deadline <= dayEnd) {
        await tg.send(
          t.assignee_tg,
          `<b>Напоминание</b>\n\nСегодня дедлайн: <b>${esc(t.title)}</b>\nДедлайн: ${new Date(t.deadline).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' })}\n\n${t.needs_report ? 'Не забудь отправить отчёт!' : 'Отметь выполнение, когда задача будет готова.'}`,
          { reply_markup: { inline_keyboard: [[{ text: t.needs_report ? 'Отчитаться' : 'Выполнено', callback_data: `${t.needs_report ? 'report' : 'complete'}:${t.id}` }]] } }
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
          t += `• <b>${esc(task.title)}</b> — ${esc(assignee?.name || 'не назначен')} (дедлайн ${new Date(task.deadline).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})\n`;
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
