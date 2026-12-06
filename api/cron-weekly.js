// api/cron-weekly.js — воскресная сводка выплат владельцу (Vercel Cron)
// Расписание в vercel.json: каждый воскресенье 20:00 UTC

const sb = require('../lib/supabase');
const tg = require('../lib/telegram');
const finance = require('../lib/finance');
const gemini = require('../lib/gemini');

module.exports = async (req, res) => {
  // Защита: Vercel Cron шлёт Authorization: Bearer CRON_SECRET
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = (req.headers.authorization || '').replace('Bearer ', '');
    if (auth !== secret) return res.status(401).json({ ok: false });
  }

  try {
    const to = new Date(); // воскресенье
    const from = new Date(to.getTime() - 6 * 86400000);
    const fromIso = new Date(from.getFullYear(), from.getMonth(), from.getDate()).toISOString();
    const toIso = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59).toISOString();

    const members = await sb.select('members', { is_active: 'eq.true' });
    const owner = members.find((m) => m.role === 'owner');
    const workers = members.filter((m) => m.role !== 'owner' && m.tg_id !== Number(owner?.tg_id));

    if (!owner) return res.status(200).json({ ok: true, note: 'owner not registered yet' });

    const periodStart = from.toISOString().slice(0, 10);
    const periodEnd = to.toISOString().slice(0, 10);

    let msg = `🦆 <b>Воскресная сводка выплат</b>\n<i>${periodStart} — ${periodEnd}</i>\n\n`;
    const stats = [];
    const payoutsCreated = [];

    for (const m of workers) {
      const a = await finance.memberAccrual(m.tg_id, fromIso, toIso);
      if (a.sales === 0 && a.total === 0) {
        msg += `👤 <b>${m.name}</b> — нет начислений за неделю\n`;
        continue;
      }
      // Записываем выплату в статусе "ожидает перевода"
      const [payout] = await sb.insert('payouts', [
        {
          member_tg: m.tg_id,
          amount: a.total,
          period_start: periodStart,
          period_end: periodEnd,
          bank_details: m.bank_details || '',
        },
      ]);
      payoutsCreated.push(payout);

      msg += `👤 <b>${m.name}</b>\n`;
      msg += `   Продаж: ${a.sales} · Начислено: ${finance.fmt(a.earned)} ₽\n`;
      if (a.spent) msg += `   Расходы на него: −${finance.fmt(a.spent)} ₽\n`;
      msg += `   💸 <b>К выплате: ${finance.fmt(a.total)} ₽</b>\n`;
      msg += `   💳 ${m.bank_details || '⚠️ реквизиты НЕ указаны — запроси в личке'}\n\n`;
      stats.push(`${m.name}: продаж ${a.sales}, начислено ${a.earned} ₽`);

      // Участнику — его сумма
      await tg.send(m.tg_id, `🦆 <b>Итог недели</b> (${periodStart} — ${periodEnd})\n\nТвоя выплата: <b>${finance.fmt(a.total)} ₽</b>\nРеквизиты отправлены владельцу. Перевод — вручную.`);
    }

    const piggy = await finance.piggyBalance();
    const bank = await finance.bankBalance();
    msg += `🏦 Копилка: <b>${finance.fmt(piggy)} ₽</b>\n💵 Банк общий: <b>${finance.fmt(bank)} ₽</b>\n\n`;

    // Gemini-инсайты
    if (stats.length && process.env.GEMINI_API_KEY) {
      try {
        const insight = await gemini.weekInsights(
          `Неделя ${periodStart}-${periodEnd}. Команда подписок. ${stats.join('; ')}. Копилка ${piggy} ₽, банк ${bank} ₽.`
        );
        if (insight) msg += `🤖 <b>Анализ недели</b>\n${insight}\n`;
      } catch (e) {
        console.error('gemini insight failed:', e.message);
      }
    }

    msg += `\n<i>Выплаты делаешь вручную. После перевода: /выплачено @username</i>`;
    await tg.send(owner.tg_id, msg);

    return res.status(200).json({ ok: true, payouts: payoutsCreated.length });
  } catch (e) {
    console.error('cron-weekly error:', e.message);
    return res.status(500).json({ ok: false, error: e.message });
  }
};
