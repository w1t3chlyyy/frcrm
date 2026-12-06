// lib/plans-sync.js — подтягивание цен тарифов из таблицы проекта frccd (общая Supabase)
// Владелец один раз указывает имя таблицы в мини-аппе (Профиль → Источник тарифов),
// дальше CRM при каждом открытии сверяет цены: name/title + price/cost + piggy…

const sb = require('./supabase');

const NAME_COLS = ['name', 'title', 'plan_name', 'tariff'];
const PRICE_COLS = ['price', 'cost', 'amount', 'price_rub', 'price_rubles', 'rub'];
const PIGGY_COLS = ['piggy', 'piggy_amount', 'piggy_amount_rub', 'piggy_rub', 'savings', 'deduction'];

async function getSource() {
  const rows = await sb.select('settings', { key: 'eq.plans_source', limit: 1 });
  const v = rows[0]?.value || {};
  return typeof v === 'string' ? { table: v } : v;
}

function pick(row, cols) {
  for (const c of cols) {
    if (row[c] !== undefined && row[c] !== null && String(row[c]).trim() !== '') return row[c];
  }
  return undefined;
}

// Возвращает { changed } или null (источник не задан / не читается — работаем на локальных тарифах)
async function syncPlans() {
  try {
    const src = await getSource();
    if (!src.table) return null;
    const remote = await sb.select(src.table, { limit: 50 });
    if (!Array.isArray(remote) || !remote.length) return null;

    let changed = 0;
    for (const row of remote) {
      const name = pick(row, NAME_COLS);
      const price = Number(pick(row, PRICE_COLS));
      if (!name || !isFinite(price) || price <= 0) continue;
      const piggy = Number(pick(row, PIGGY_COLS)) || 0;

      const local = await sb.select('plans', { name: `eq.${name}`, limit: 1 });
      if (local.length) {
        if (Number(local[0].price) !== price || Number(local[0].piggy_amount) !== piggy) {
          await sb.update('plans', { price, piggy_amount: piggy }, { id: `eq.${local[0].id}` });
          changed++;
        }
      } else {
        await sb.insert('plans', [{ name, price, piggy_amount: piggy, sort: 10 }]);
        changed++;
      }
    }
    return { changed };
  } catch (e) {
    console.error('plans sync:', e.message);
    return null;
  }
}

module.exports = { syncPlans, getSource };
