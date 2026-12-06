// lib/miniapp-auth.js — проверка подписи Telegram WebApp initData (HMAC-SHA256)

const crypto = require('crypto');

// initData: строка из Telegram.WebApp.initData (window)
// Возвращает { ok, user, data } или { ok: false }
function validateInitData(initData) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !initData) return { ok: false };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false };

  // Проверка свежести (24 часа)
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) return { ok: false };

  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const ok = computed === hash;
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch {}
  return { ok, user, data: params };
}

module.exports = { validateInitData };
