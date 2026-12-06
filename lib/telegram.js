// lib/telegram.js — вызовы Telegram Bot API через fetch

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const API = () => `https://api.telegram.org/bot${TOKEN}`;

async function call(method, payload = {}) {
  if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN не настроен');
  const res = await fetch(`${API()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(3000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  return data.result;
}

async function send(chatId, text, extra = {}) {
  return call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra });
}

async function sendAnimation(chatId, animationUrl, caption = '', extra = {}) {
  try {
    return await call('sendAnimation', { chat_id: chatId, animation: animationUrl, caption, parse_mode: 'HTML', ...extra });
  } catch {
    // если анимация не смогла отправиться — шлём текст
    return send(chatId, caption || '', extra);
  }
}

async function sendPhoto(chatId, photoUrl, caption = '', extra = {}) {
  try {
    return await call('sendPhoto', { chat_id: chatId, photo: photoUrl, caption, parse_mode: 'HTML', ...extra });
  } catch {
    return send(chatId, caption || '', extra);
  }
}

// Уведомить всех активных участников
async function notifyAll(members, text, animationUrl = null) {
  const results = [];
  for (const m of members) {
    try {
      const r = animationUrl
        ? await sendAnimation(m.tg_id, animationUrl, text)
        : await send(m.tg_id, text);
      results.push({ tg_id: m.tg_id, ok: true });
    } catch (e) {
      results.push({ tg_id: m.tg_id, ok: false, error: e.message });
    }
  }
  return results;
}

module.exports = { call, send, sendAnimation, sendPhoto, notifyAll };
