// lib/miniapp-auth.js — проверка подписи Telegram WebApp initData (HMAC-SHA256)

const crypto = require('crypto');

// initData: строка из Telegram.WebApp.initData (window)
// Возвращает { ok, user, data } или { ok: false }
function validateInitData(initData) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, reason: 'CONFIG_ERROR' };
  if (!initData) return { ok: false, reason: 'INIT_DATA_MISSING' };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'INIT_DATA_INVALID' };

  // Проверка свежести (24 часа)
  const authDate = Number(params.get('auth_date') || 0);
  if (!Number.isFinite(authDate) || authDate <= 0 || authDate > Date.now() / 1000 + 60) return { ok: false, reason: 'INIT_DATA_INVALID' };
  if (Date.now() / 1000 - authDate > 86400) return { ok: false, reason: 'INIT_DATA_EXPIRED' };

  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const ok = /^[a-f0-9]{64}$/i.test(hash) && crypto.timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(hash, 'hex'));
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch {}
  return ok && user && Number.isSafeInteger(user.id) && user.id > 0
    ? { ok: true, user, data: params }
    : { ok: false, reason: 'INIT_DATA_INVALID' };
}

module.exports = { validateInitData };
