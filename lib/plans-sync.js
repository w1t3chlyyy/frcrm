// lib/plans-sync.js — подтягивание цен тарифов из общей Supabase проекта frccd
// Источник по умолчанию: app_settings → строка key='plans' (jsonb-массив тарифов frccd).
// Можно указать и обычную таблицу (мини-апп → Профиль → Источник тарифов).

const sb = require('./supabase');

const NAME_KEYS = ['title', 'name', 'plan_name', 'tariff'];
const PRICE_KEYS = ['price', 'priceRub', 'price_rub', 'price_rubles', 'full_price', 'final_price', 'cost', 'amount'];
const PIGGY_KEYS = ['piggy', 'piggy_amount', 'piggy_rub', 'savings', 'deduction'];
const NOT_PRICE_KEYS = ['days', 'trial_days', 'sort', 'position', 'id'];

async function getSource() {
  const rows = await sb.select('crm_settings', { key: 'eq.plans_source', limit: 1 });
  const v = rows[0]?.value || {};
  return typeof v === 'string' ? { table: v } : v;
}

function pick(obj, keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') return obj[k];
  }
  return undefined;
}

// Цена: явное поле (price/cost/…); если явного нет — единственное число в объекте
// (кроме days/sort/id). Так работает даже если поле цены названо необычно.
function detectPrice(item) {
  const explicit = pick(item, PRICE_KEYS);
  if (explicit !== undefined && Number(explicit) > 0) return Number(explicit);
  const numerics = Object.entries(item).filter(
    ([k, v]) => typeof v === 'number' && !NOT_PRICE_KEYS.includes(k) && v > 0
  );
  return numerics.length === 1 ? numerics[0][1] : undefined;
}

// Приводим тариф frccd к виду CRM; piggy=null значит «в источнике нет вычета»
function normalize(item) {
  if (!item || typeof item !== 'object') return null;
  const name = pick(item, NAME_KEYS) ?? item.id;
  const price = detectPrice(item);
  if (!name || !isFinite(price) || price <= 0) return null;
  const piggyRaw = pick(item, PIGGY_KEYS);
  return { name: String(name), price: Number(price), piggy: piggyRaw !== undefined ? Number(piggyRaw) || 0 : null };
}

// Достаём массив тарифов из источника
async function fetchSourceItems(table) {
  if (table === 'app_settings') {
    const rows = await sb.select('app_settings', { key: 'eq.plans', limit: 1 });
    const v = rows[0]?.value;
    if (Array.isArray(v)) return v;
    if (Array.isArray(v?.plans)) return v.plans;
    return [];
  }
  return sb.select(table, { limit: 50 });
}

// Возвращает { changed } или null (источник не задан / не читается — работаем на локальных тарифах)
async function syncPlans() {
  try {
    const src = await getSource();
    if (!src.table) return null;
    const remote = await fetchSourceItems(src.table);
    if (!Array.isArray(remote) || !remote.length) return null;

    let changed = 0;
    const all = await sb.select('plans', { order: 'id.asc' });
    for (const raw of remote) {
      const item = normalize(raw);
      if (!item) continue;
      const local = all.filter(p => String(p.name).trim().toLocaleLowerCase('ru') === item.name.trim().toLocaleLowerCase('ru'));
      local.sort((a,b) => Number(b.is_active) - Number(a.is_active) || Number(b.piggy_amount) - Number(a.piggy_amount) || a.id - b.id);
      if (local.length) {
        const patch = {};
        if (Number(local[0].price) !== item.price) patch.price = item.price;
        if (item.piggy !== null && Number(local[0].piggy_amount) !== item.piggy) patch.piggy_amount = item.piggy;
        if (Object.keys(patch).length) {
          await sb.update('plans', patch, { id: `eq.${local[0].id}` });
          changed++;
        }
      } else {
        const added = await sb.insert('plans', [{ name: item.name, price: item.price, piggy_amount: item.piggy ?? 0, sort: 10 }]);
        all.push(...added);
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
