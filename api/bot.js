// api/bot.js — вебхук Telegram-бота CRM команды
// Vercel: POST /api/bot

const sb = require('../lib/supabase');
const tg = require('../lib/telegram');
const finance = require('../lib/finance');
const ai = require('../lib/ai-assistant');
const content = require('../lib/content-work');
const { waitUntil } = require('@vercel/functions');
const esc = (s) => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));

const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
const OWNER_ID = process.env.TELEGRAM_OWNER_ID;
const ANIM = {
  welcome: `${APP_URL}/animations/duck_1.webp`,
  sale: `${APP_URL}/animations/duck_2.webp`,
  bank: `${APP_URL}/animations/duck_3.webp`,
  tasks: `${APP_URL}/animations/duck_4.webp`,
  done: `${APP_URL}/animations/duck_5.webp`,
};

// Диалоги храним в settings (Vercel-функции stateless)
async function getConv(chatId) {
  const rows = await sb.select('crm_settings', { key: `eq.conv:${chatId}`, limit: 1 });
  return rows[0]?.value || null;
}
async function setConv(chatId, value) {
  if (value === null) {
    await sb.remove('crm_settings', { key: `eq.conv:${chatId}` });
    return;
  }
  await sb.insert('crm_settings', [{ key: `conv:${chatId}`, value }], true);
}

async function getMembers(activeOnly = true) {
  const params = activeOnly ? { is_active: 'eq.true', order: 'role.desc' } : {};
  return sb.select('members', params);
}

async function getMember(tgId) {
  const rows = await sb.select('members', { tg_id: `eq.${tgId}`, limit: 1 });
  return rows[0] || null;
}

async function upsertMember(from) {
  const existing = await getMember(from.id);
  if (existing) return existing;
  const isFirst = (await sb.select('members', { limit: 1 })).length === 0;
  const isOwner = OWNER_ID ? String(from.id) === String(OWNER_ID) : isFirst;
  const [m] = await sb.insert('members', [
    {
      tg_id: from.id,
      name: [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || `id${from.id}`,
      username: from.username || '',
      role: isOwner ? 'owner' : 'member',
      share: 0,
    },
  ], true);
  return m;
}

// Только inline-кнопки: WebApp с reply-клавиатуры не получает initData.
const mainKeyboard = (isOwner) => ({
  inline_keyboard: [
    ...(APP_URL.startsWith('https://') ? [[{ text: 'Открыть CRM', web_app: { url: APP_URL } }]] : []),
    ...(isOwner ? [[{ text: 'Продана подписка', callback_data: 'menu:sale' }]] : []),
    [{ text: 'Работа с контентом', callback_data: 'menu:content' }],
    [{ text: 'Мои задачи', callback_data: 'menu:tasks' }, { text: 'Баланс', callback_data: 'menu:balance' }],
  ],
});

// Убираем ранее настроенную отдельную WebApp-кнопку меню: действия доступны под сообщением.
let menuBtnDone = false;
async function ensureMenuButton() {
  if (menuBtnDone) return;
  try {
    await tg.call('setChatMenuButton', { menu_button: { type: 'commands' } });
    menuBtnDone = true;
  } catch (e) {
    console.error('setChatMenuButton:', e.message);
  }
}

const salePlansKeyboard = async () => {
  const plans = await sb.select('plans', { is_active: 'eq.true', order: 'sort.asc' });
  return {
    inline_keyboard: plans.map((p) => [
      { text: `${p.name} — ${finance.fmt(p.price)} ₽`, callback_data: `sale:${p.id}` },
    ]),
  };
};

// ===== Зафиксировать продажу =====
async function recordSaleAndNotify({ plan, buyer, createdBy, source }) {
  const members = await getMembers();
  const { sale, profits, piggy } = await finance.recordSale({ plan, buyer, members, createdBy, source });
  for (const member of members) {
    try { await tg.sendAnimation(member.tg_id, ANIM.sale, finance.saleMessage(sale, profits, piggy, member)); }
    catch (e) { console.error('sale notification:', e.message); }
  }
  return { sale, profits };
}

// ===== Задача: создать + уведомить исполнителя =====
async function createTask({ title, details = '', assigneeTg, deadline, needsReport = true, createdBy }) {
  const [task] = await sb.insert('tasks', [
    { title, details, assignee_tg: assigneeTg || null, deadline: deadline || null, needs_report: needsReport, created_by: createdBy },
  ]);
  if (assigneeTg) {
    const assignee = await getMember(assigneeTg);
    if (assignee) {
      let t = `<b>Новая задача</b>\n\n<b>${esc(title)}</b>`;
      if (details) t += `\n${esc(details)}`;
      if (deadline) t += `\nДедлайн: ${new Date(deadline).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`;
      if (needsReport) t += `\n\n<i>По выполнению отправь отчёт владельцу (кнопка ниже).</i>`;
      try { await tg.sendAnimation(assigneeTg, ANIM.tasks, t, {
        reply_markup: { inline_keyboard: [[{ text: needsReport ? 'Отчитаться' : 'Выполнено', callback_data: `${needsReport ? 'report' : 'complete'}:${task.id}` }]] },
      }); } catch (e) { console.error('task notification:', e.message); }
    }
  }
  return task;
}

async function ownerId() {
  const owner = await sb.select('members', { role: 'eq.owner', limit: 1 });
  return owner[0]?.tg_id;
}

// ===== Обработка команды /start =====
async function handleStart(msg) {
  if (msg.chat.type && msg.chat.type !== 'private') return;
  const code = (msg.text || '').trim().split(/\s+/)[1] || '';
  let m = await getMember(msg.from.id);
  let inv = null;
  if (!m && OWNER_ID && String(msg.from.id) === String(OWNER_ID)) m = await upsertMember(msg.from);
  if (!m && code) {
    inv = await sb.rpc('crm_join_by_invite', {
      p_code: code, p_tg_id: msg.from.id,
      p_name: [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || `id${msg.from.id}`,
      p_username: msg.from.username || '',
    });
    m = inv?.member;
  }
  if (!m) return tg.send(msg.chat.id, 'Доступ только по действующей пригласительной ссылке от владельца.', { reply_markup: { remove_keyboard: true } });
  if (!m.is_active) return tg.send(msg.chat.id, 'Доступ к CRM отключён владельцем.', { reply_markup: { remove_keyboard: true } });
  if (inv?.joined) {
    const owner = OWNER_ID || await ownerId();
    if (owner && Number(owner) !== Number(m.tg_id)) {
      try { await tg.send(owner, `По приглашению в команду вступил <b>${esc(m.name)}</b>. Осталось использований: ${inv.left}.`); }
      catch (e) { console.error('invite notification:', e.message); }
    }
  }
  let text;
  if (m.role === 'owner') {
    text =
      `<b>CRM команды запущена!</b>\n\n` +
      `Ты владелец. Что умеет бот:\n\n` +
      `<b>Продана подписка</b> — зафиксировать покупку. Бот разложит деньги (копилка + доли) и уведомит команду.\n` +
      `<b>Задачи</b> — в мини-аппе создаёшь задачи на день, бот напомнит о дедлайнах.\n` +
      `<b>Банк</b> — доходы, расходы и копилка. В воскресенье пришлю сводку выплат с реквизитами.\n` +
      `<b>/ai + текст</b> — посмотреть данные, предложить задачу или изменить тариф с подтверждением.\n\n` +
      `Доли участников и тарифы настраиваются в мини-аппе → Профиль.`;
  } else {
    text =
      `Привет, ${esc(m.name)}!\n\n` +
      `Ты в команде. Здесь видно твой баланс, задачи на день и копилку команды.\n` +
      `Не забудь указать <b>реквизиты для выплат</b> в мини-аппе → Профиль.`;
  }
  if (m.role === 'owner' && !APP_URL.startsWith('https://')) text += `\n\n<i>Кнопка мини-аппа не появится, пока не задана переменная APP_URL в настройках Vercel.</i>`;
  // У существующих пользователей может сохраниться старая reply-клавиатура.
  await tg.send(msg.chat.id, 'Меню теперь под сообщением ↓', { reply_markup: { remove_keyboard: true } });
  const extra = { reply_markup: mainKeyboard(m.role === 'owner') };
  const banner = process.env.START_BANNER_URL || '';
  if (banner.startsWith('https://')) await tg.sendPhoto(msg.chat.id, banner, text, extra);
  else await tg.send(msg.chat.id, text, extra);
}

// ===== Текстовые сообщения =====
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const text = (msg.text || '').trim();

  if (text.startsWith('/start')) return handleStart(msg);

  const me = await getMember(from.id);
  if (!me) return tg.send(chatId, 'Доступ только по действующей пригласительной ссылке от владельца.');
  if (!me.is_active) return tg.send(chatId, 'Доступ к CRM отключён владельцем.');
  const isOwner = me.role === 'owner';

  // Preview is deliberately opt-in: no video is ever published by intake alone.
  if (process.env.SOCIAL_FEATURE_PREVIEW === 'true' && isOwner && msg.chat.type === 'private' && (msg.video || msg.document?.mime_type?.startsWith('video/'))) {
    try {
      const inbox = require('../lib/social-video-inbox');
      const item = await inbox.receive(msg, from.id);
      await inbox.enqueueEnabled(from.id, item);
      return tg.send(chatId, 'Видео сохранено. Автопубликация отключена: каждый день до 16:00 пришлю кнопки для ручной публикации в нужных соцсетях.');
    } catch (error) {
      return tg.send(chatId, `Не удалось завершить обработку: ${esc(String(error.message).slice(0, 180))}`);
    }
  }

  if ((msg.chat.type === 'private' || !msg.chat.type) && text === 'Работа с контентом') {
    const styleInfo = isOwner ? 'Чтобы добавить старый пример, перешли пост боту и ответь на него командой /пример. Для новых постов подключи канал в настройках.' : 'Примеры и подключение канала настраивает владелец.';
    return tg.send(chatId, `<b>Работа с контентом</b>\n\n/post тема — подготовить пост в стиле канала.\n/article площадка и тема — статья DOCX с баннером под каждый абзац.\n\n${styleInfo} Черновики бот отправляет тебе, не публикует.`, {reply_markup:{inline_keyboard:[[{text:'Как написать пост',callback_data:'content:post'},{text:'Как написать статью',callback_data:'content:article'}]]}});
  }
  if (isOwner && (msg.chat.type === 'private' || !msg.chat.type) && /^\/channelid(?:@\w+)?$/i.test(text)) {
    const f = msg.reply_to_message;
    const chat = f?.forward_origin?.chat || f?.forward_from_chat;
    if (chat?.type === 'channel' && /^-100\d+$/.test(String(chat.id))) return tg.send(chatId, `ID канала для CONTENT_CHANNEL_ID: <code>${esc(chat.id)}</code>`);
    return tg.send(chatId, 'Перешлите пост из канала и ответьте на него командой /channelid. Если источник скрыт, ID таким способом определить не получится.');
  }
  if (isOwner && (msg.chat.type === 'private' || !msg.chat.type) && /^\/пример(?:@\w+)?$/.test(text)) {
    try { await content.rememberExample(msg); return tg.send(chatId,'Пример сохранён для стиля.'); }
    catch (e) { return tg.send(chatId,esc(e.message)); }
  }
  if ((msg.chat.type === 'private' || !msg.chat.type) && /^\/(?:post|article)(?:@\w+)?(?:\s|$)/i.test(text)) {
    const match = text.match(/^\/(post|article)(?:@\w+)?\s+([\s\S]+)/i);
    if (!match || !match[2].trim() || match[2].length>3000) return tg.send(chatId,'Укажите тему после команды, до 3000 символов. Например: /post обновление Fracs');
    await tg.send(chatId, 'Готовлю черновик. Это может занять несколько минут.');
    try {
      if (match[1].toLowerCase()==='post') await content.generatePost(chatId,match[2].trim());
      else await content.generateArticle(chatId,match[2].trim());
    } catch (e) { console.error('Content generation:',String(e.message).slice(0,200)); await tg.send(chatId,`Не удалось подготовить черновик: ${esc(String(e.message).slice(0,180))}`); }
    return;
  }

  // Веб-кнопка «Открыть CRM» / «Продана подписка» / «Мои задачи» / «Баланс»
  if (text === 'Открыть CRM') {
    if (!APP_URL.startsWith('https://')) return tg.send(chatId, 'Адрес CRM не настроен: нужен HTTPS APP_URL.');
    return tg.send(chatId, 'Открываю CRM', {
      reply_markup: { inline_keyboard: [[{ text: 'Открыть CRM', web_app: { url: APP_URL } }]] },
    });
  }
  if (text === 'Продана подписка') {
    if (!isOwner) return tg.send(chatId, 'Фиксирует продажи только владелец.');
    await setConv(chatId, { step: 'sale_plan' });
    return tg.send(chatId, 'Какую подписку продали?', { reply_markup: await salePlansKeyboard() });
  }
  if (text === 'Мои задачи') {
    const tasks = await sb.select('tasks', { assignee_tg: `eq.${from.id}`, status: 'in.(open,reported)', order: 'deadline.asc', limit: 10 });
    if (!tasks.length) return tg.sendAnimation(chatId, ANIM.done, 'На сегодня задач нет — отдыхай');
    let t = '<b>Твои задачи</b>\n\n';
    for (const task of tasks) {
      const dl = task.deadline ? new Date(task.deadline).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
      t += `• <b>${esc(task.title)}</b>\n  Дедлайн: ${dl} · ${task.status === 'reported' ? 'отчёт отправлен ✓' : (task.needs_report ? 'ждёт отчёта' : 'в работе')}\n\n`;
    }
    return tg.sendAnimation(chatId, ANIM.tasks, t, {
      reply_markup: { inline_keyboard: tasks.filter(task => task.status === 'open').map(task => [{ text: `${task.needs_report ? 'Отчитаться' : 'Выполнено'}: ${task.title}`.slice(0, 64), callback_data: `${task.needs_report ? 'report' : 'complete'}:${task.id}` }]) },
    });
  }
  if (text === 'Баланс') {
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const now = new Date().toISOString();
    const accrual = await finance.memberAccrual(from.id, weekAgo, now);
    const piggy = await finance.piggyBalance();
    let t = `<b>Твой баланс за 7 дней</b>\n\n`;
    t += `Продаж: <b>${accrual.sales}</b>\nНачислено: <b>+${finance.fmt(accrual.earned)} ₽</b>\n`;
    if (accrual.spent) t += `Расходы на тебя: <b>−${finance.fmt(accrual.spent)} ₽</b>\n`;
    t += `К выплате: <b>${finance.fmt(accrual.total)} ₽</b>\n\nКопилка команды: <b>${finance.fmt(piggy)} ₽</b>`;
    if (!me.bank_details) t += `\n\nРеквизиты не указаны — добавь в мини-аппе → Профиль`;
    return tg.sendAnimation(chatId, ANIM.bank, t);
  }

  // Активный диалог?
  const conv = await getConv(chatId);
  if (conv) return handleConversation(msg, conv);

  // Команды владельца
  if (isOwner && text.startsWith('/задача ')) {
    // Формат: /задача Название | @username | 07.12 20:00
    const [title, user, dl] = text.slice('/задача '.length).split('|').map((s) => s.trim());
    let assigneeTg = null;
    if (user) {
      const uname = user.replace('@', '').toLowerCase();
      const target = (await getMembers(false)).find((m) => m.username.toLowerCase() === uname || m.name.toLowerCase() === uname);
      assigneeTg = target?.tg_id;
    }
    let deadline = null;
    if (dl) {
      const mMatch = dl.match(/(\d{1,2})\.(\d{1,2})\s+(\d{1,2}):(\d{2})/);
      if (mMatch) {
        const now = new Date();
        deadline = new Date(now.getFullYear(), Number(mMatch[2]) - 1, Number(mMatch[1]), Number(mMatch[3]), Number(mMatch[4])).toISOString();
      }
    }
    const task = await createTask({ title, assigneeTg, deadline, createdBy: from.id });
    return tg.send(chatId, `Задача #${task.id} создана${assigneeTg ? ' и отправлена исполнителю' : ''}.`);
  }

  if (isOwner && text.startsWith('/выплачено ')) {
    const uname = text.slice('/выплачено '.length).replace('@', '').toLowerCase();
    const target = (await getMembers(false)).find((m) => m.username.toLowerCase() === uname || m.name.toLowerCase() === uname);
    if (!target) return tg.send(chatId, 'Участник не найден.');
    const pending = await sb.select('payouts', { member_tg: `eq.${target.tg_id}`, status: 'eq.pending', order: 'period_end.desc', limit: 1 });
    if (!pending.length) return tg.send(chatId, `У ${target.name} нет ожидающих выплат.`);
    await sb.update('payouts', { status: 'paid', paid_at: new Date().toISOString() }, { id: `eq.${pending[0].id}` });
    await tg.send(target.tg_id, `Выплата отправлена: <b>${finance.fmt(pending[0].amount)} ₽</b> за период ${pending[0].period_start} — ${pending[0].period_end}. Проверь счёт!`);
    return tg.send(chatId, `Выплата ${finance.fmt(pending[0].amount)} ₽ для ${target.name} отмечена.`);
  }

  if (isOwner && text.startsWith('/ai ')) {
    if (msg.chat.type && msg.chat.type !== 'private') return tg.send(chatId, 'Команда AI доступна только в личном чате с ботом.');
    try {
      try { await tg.call('sendChatAction', { chat_id: chatId, action: 'typing' }); } catch {}
      const result = await ai.propose(text.slice(4));
      if (!result.action) return tg.send(chatId, esc(result.answer));
      const prepared = await ai.prepare(result.action);
      if (prepared.text) return tg.send(chatId, esc(prepared.text.slice(0, 3000)));
      const nonce = await ai.savePending(chatId, from.id, prepared.action);
      return tg.send(chatId, `${prepared.action.type==='add_to_piggy' ? 'Уточните источник денег.' : esc(result.answer)}\n\n<b>Подтвердите изменение:</b>\n${esc(ai.preview(prepared.action))}`, {
        reply_markup: { inline_keyboard: [[{text:prepared.action.type==='add_to_piggy' ? 'Да, это новые деньги' : 'Подтвердить',callback_data:`ai_confirm:${nonce}`},{text:'Отмена',callback_data:`ai_cancel:${nonce}`}]] },
      });
    } catch (e) {
      console.error('AI error:', e.message);
      return tg.send(chatId, `AI недоступен: ${esc(String(e.message).slice(0, 200))}`);
    }
  }

  // Короткая запись денег: «+899р» — доход, «-1500 руб» — расход
  const money = text.match(/^([+-])\s?(\d[\d\s]*)(?:[.,](\d{1,2}))?\s*(?:р|руб|рубл\w*|₽|rub)?\s*$/i);
  if (money) {
    if (!isOwner) return tg.send(chatId, 'Финансы записывает владелец.');
    const amount = Number(money[2].replace(/\s/g, '') + (money[3] ? '.' + money[3] : ''));
    if (!isFinite(amount) || amount <= 0) return tg.send(chatId, 'Не понял сумму. Пример: <b>+899р</b>');
    const isIncome = money[1] === '+';
    await sb.insert('bank_tx', [{
      type: isIncome ? 'income' : 'expense',
      amount,
      title: isIncome ? 'Доход вручную' : 'Расход вручную',
      created_by: from.id,
    }]);
    const bank = await finance.bankBalance();
    return tg.send(chatId, `${isIncome ? 'Доход' : 'Расход'} <b>${finance.fmt(amount)} ₽</b> записан в банк.\nОбщий банк: <b>${finance.fmt(bank)} ₽</b>`);
  }

  return tg.send(
    chatId,
    `Не понял. Основное — в CRM (кнопка «Открыть CRM»).` +
      (isOwner ? `\nКоманды: /задача, /выплачено, /ai — деньги: «+899р» или «-1500 руб».` : `\nКнопки под сообщением: задачи и баланс.`)
  );
}

// ===== Диалоги (продажа, отчёт) =====
async function handleConversation(msg, conv) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const text = (msg.text || '').trim();

  if (conv.step === 'sale_plan') {
    // ожидаем callback — текст игнорируем
    return;
  }

  if (conv.step === 'sale_buyer') {
    const plans = await sb.select('plans', { id: `eq.${conv.plan_id}`, limit: 1 });
    if (!plans.length) {
      await setConv(chatId, null);
      return tg.send(chatId, 'Тариф не найден, попробуй ещё раз.');
    }
    await setConv(chatId, null);
    const { sale } = await recordSaleAndNotify({ plan: plans[0], buyer: text, createdBy: from.id, source: 'bot' });
    return tg.send(chatId, `Продажа зафиксирована (#${sale.id}). Команда уведомлена, деньги разложены.`);
  }

  if (conv.step === 'report') {
    const task = (await sb.select('tasks', { id: `eq.${conv.task_id}`, limit: 1 }))[0];
    if (!task || task.assignee_tg !== from.id || task.status !== 'open') {
      await setConv(chatId, null);
      return tg.send(chatId, 'Задача не найдена.');
    }
    await sb.update('tasks', { status: 'reported', report_text: text, reported_at: new Date().toISOString() }, { id: `eq.${task.id}` });
    await setConv(chatId, null);
    const owner = await ownerId();
    let t = `<b>Отчёт по задаче #${task.id}</b>\n\n<b>${esc(task.title)}</b>\nОт: ${esc(msg.from.first_name || msg.from.username)}\n\n${esc(text)}`;
    await tg.send(owner, t, { reply_markup: { inline_keyboard: [[{ text: 'Принять', callback_data: `accept:${task.id}` }]] } });
    return tg.send(chatId, 'Отчёт отправлен владельцу ✓');
  }

  await setConv(chatId, null);
  return handleMessage(msg);
}

// ===== Callback-кнопки =====
async function handleCallback(cb) {
  const chatId = cb.message.chat.id;
  const from = cb.from;
  const parts = String(cb.data || '').split(':');
  const action = parts[0];
  const arg = parts.slice(1).join(':');

  if (action === 'svdone' || action === 'thregen') {
    const member = await getMember(from.id);
    if (!member?.is_active || member.role !== 'owner' || (cb.message.chat.type && cb.message.chat.type !== 'private')) {
      return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Действие недоступно' });
    }
    const manual = require('../lib/social-manual');
    const batchId = String(arg || '').split(':')[0];
    const batch = (await sb.select('crm_social_notification_batches', { id: `eq.${batchId}`, owner_tg: `eq.${from.id}`, limit: 1 }))[0];
    if (!batch) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Уведомление устарело' });
    const payload = batch.payload && typeof batch.payload === 'object' ? batch.payload : {};
    if (action === 'svdone') {
      for (const mediaId of Array.isArray(payload.mediaIds) ? payload.mediaIds : []) {
        if (/^[0-9a-f-]{36}$/i.test(String(mediaId))) {
          await sb.update('crm_social_manual_videos', { status: 'done', completed_at: new Date().toISOString() }, { owner_tg: `eq.${from.id}`, media_id: `eq.${mediaId}`, status: 'eq.pending' });
        }
      }
      await sb.update('crm_social_notification_batches', { completed_at: new Date().toISOString() }, { id: `eq.${batch.id}`, owner_tg: `eq.${from.id}` });
      await tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Отмечено как опубликованное' });
      return tg.call('editMessageReplyMarkup', { chat_id: chatId, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    }
    const index = Number(String(arg || '').split(':')[1]);
    const ideas = Array.isArray(payload.ideas) ? payload.ideas : [];
    if (!Number.isInteger(index) || index < 0 || index >= ideas.length || typeof ideas[index] !== 'string') {
      return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Идея устарела' });
    }
    try {
      ideas[index] = await require('../lib/threads-content').regenerateIdea(ideas[index], index);
      payload.ideas = ideas;
      await sb.update('crm_social_notification_batches', { payload }, { id: `eq.${batch.id}`, owner_tg: `eq.${from.id}` });
      await tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Идея переделана' });
      return tg.call('editMessageText', { chat_id: chatId, message_id: cb.message.message_id, text: manual.formatThreadsIdeas(ideas), parse_mode: 'HTML', reply_markup: manual.threadsIdeasKeyboard(batch.id, ideas.length) });
    } catch (error) {
      return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: String(error.message || 'Не удалось переделать').slice(0, 190), show_alert: true });
    }
  }

  if (action === 'ai_confirm' || action === 'ai_cancel') {
    const member = await getMember(from.id);
    if (!member?.is_active || member.role !== 'owner' || (cb.message.chat.type && cb.message.chat.type !== 'private')) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Действие недоступно' });
    const pending = await ai.takePending(chatId, from.id, arg || '');
    if (!pending) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Запрос устарел или уже обработан' });
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
    if (action === 'ai_cancel') return tg.send(chatId, 'Изменение отменено.');
    try { await ai.execute(pending, createTask, from.id, arg); return tg.send(chatId, pending.type==='add_to_piggy' ? `В копилку добавлено <b>${finance.fmt(pending.amount)} ₽</b>. Общий банк увеличен на ту же сумму.` : 'Изменение сохранено в CRM.'); }
    catch (e) {
      if (pending.type==='add_to_piggy') { console.error('AI piggy deposit error:', String(e.message).slice(0, 200)); return tg.send(chatId, 'Не удалось подтвердить результат пополнения. Проверь банк и копилку перед повтором.'); }
      return tg.send(chatId, `Не удалось сохранить: ${esc(String(e.message).slice(0, 200))}`);
    }
  }

  if (action === 'content') {
    const member = await getMember(from.id);
    if (!member?.is_active || (cb.message.chat.type && cb.message.chat.type !== 'private')) return tg.call('answerCallbackQuery',{callback_query_id:cb.id,text:'Действие недоступно'});
    await tg.call('answerCallbackQuery',{callback_query_id:cb.id});
    return tg.send(chatId, arg === 'post' ? 'Напиши: /post тема и пожелания к посту' : 'Напиши: /article Дзен или Хабр, тема и пожелания к статье');
  }

  if (action === 'menu') {
    const member = await getMember(from.id);
    const text = { sale: 'Продана подписка', tasks: 'Мои задачи', balance: 'Баланс', content: 'Работа с контентом' }[arg];
    if (!member?.is_active || !text || (arg === 'sale' && member.role !== 'owner') || (cb.message.chat.type && cb.message.chat.type !== 'private')) {
      return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Действие недоступно' });
    }
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
    return handleMessage({ chat: cb.message.chat, from, text });
  }

  if (action === 'complete') {
    const member = await getMember(from.id);
    const id = Number(arg);
    const task = (await sb.select('tasks', { id: `eq.${id}`, limit: 1 }))[0];
    if (!member?.is_active || !Number.isSafeInteger(id) || !task || task.assignee_tg !== from.id || task.status !== 'open' || task.needs_report) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Задача недоступна' });
    const updated = await sb.update('tasks', { status: 'done' }, { id: `eq.${id}`, assignee_tg: `eq.${from.id}`, status: 'eq.open', needs_report: 'eq.false' });
    if (!updated.length) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Задача уже изменена' });
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Задача выполнена' });
    return tg.send(chatId, 'Задача выполнена ✓');
  }

  if (action === 'sale') {
    const me = await getMember(from.id);
    if (!me?.is_active || me.role !== 'owner') return tg.send(chatId, 'Фиксирует продажи только владелец.');
    await setConv(chatId, { step: 'sale_buyer', plan_id: Number(arg) });
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
    return tg.send(chatId, 'Кто купил подписку? Напиши имя одним сообщением.');
  }

  if (action === 'report') {
    const member = await getMember(from.id);
    const task = (await sb.select('tasks', { id: `eq.${Number(arg)}`, limit: 1 }))[0];
    if (!member?.is_active || !task || task.assignee_tg !== from.id || task.status !== 'open' || !task.needs_report) return tg.call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Задача недоступна' });
    await setConv(chatId, { step: 'report', task_id: Number(arg) });
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
    return tg.send(chatId, 'Напиши отчёт одним сообщением — что сделано.');
  }

  if (action === 'accept') {
    const me = await getMember(from.id);
    if (!me?.is_active || me.role !== 'owner') return;
    await sb.update('tasks', { status: 'done' }, { id: `eq.${arg}` });
    const task = (await sb.select('tasks', { id: `eq.${arg}`, limit: 1 }))[0];
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
    if (task?.assignee_tg) {
      await tg.sendAnimation(task.assignee_tg, ANIM.done, `Задача <b>${esc(task.title)}</b> принята владельцем. Красиво!`);
    }
    return tg.send(chatId, `Задача #${arg} принята ✓`);
  }

  return tg.call('answerCallbackQuery', { callback_query_id: cb.id });
}

// ===== Vercel handler =====
async function botHandler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  // Защита вебхука
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret || req.headers['x-telegram-bot-api-secret-token'] !== secret) {
    return res.status(401).json({ ok: false });
  }
  let update;
  try {
    await ensureMenuButton();
    update = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    // Подтверждаем Telegram быстро, а длительный запрос AI исполняем после ответа.
    // Маркер update_id защищает от повторной обработки при повторах webhook.
    if (update.message && /^\/(?:ai|post|article)(?:@\w+)?\s/i.test(update.message.text || '')) {
      if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) return res.status(400).json({ ok: false });
      try {
        await sb.insert('crm_settings', [{ key: `ai_update:${update.update_id}`, value: { received_at: new Date().toISOString() } }]);
      } catch (e) {
        if (/^Supabase insert crm_settings: 409\b/.test(String(e.message))) return res.status(200).json({ ok: true });
        console.error('AI update registration failed:', e.message);
        return res.status(503).json({ ok: false });
      }
      waitUntil(handleMessage(update.message).catch(async (e) => {
        console.error('AI background error:', String(e.message).slice(0, 200));
        try {
          const fromId = update.message?.from?.id;
          const chatId = update.message?.chat?.id;
          const me = fromId && await getMember(fromId);
          if (chatId && me?.is_active && (me.role === 'owner' || /^\/(?:post|article)(?:@\w+)?\s/i.test(update.message?.text || ''))) await tg.send(chatId, 'Не удалось обработать запрос. Попробуйте ещё раз.');
        } catch (notifyError) { console.error('AI error notification failed:', String(notifyError.message).slice(0, 120)); }
      }));
      return res.status(200).json({ ok: true });
    }
    if (update.channel_post || update.edited_channel_post) await content.rememberChannelPost(update.channel_post || update.edited_channel_post);
    else if (update.message) await handleMessage(update.message);
    else if (update.callback_query) await handleCallback(update.callback_query);
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('bot error:', e.message);
    res.status(200).json({ ok: true }); // Telegram ретраит только при не-200
    // Молчать — плохой ответ: если упало у владельца, покажем ошибку прямо в чат
    try {
      const chatId = update?.message?.chat?.id || update?.callback_query?.message?.chat?.id;
      const fromId = update?.message?.from?.id || update?.callback_query?.from?.id;
      if (chatId && fromId) {
        const me = await getMember(fromId);
        if (me?.role === 'owner') await tg.send(chatId, `Ошибка бота: <code>${esc(String(e.message).slice(0, 300))}</code>`);
      }
    } catch {}
  }
}

// Хелперы нужны мини-аппу (api/miniapp.js) и cron-функциям
module.exports = botHandler;
Object.assign(module.exports, { createTask, recordSaleAndNotify, ownerId, getMember, getMembers });
