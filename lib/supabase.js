// lib/supabase.js — тонкий REST-клиент PostgREST через fetch (без зависимостей)

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function base() {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('Supabase env не настроен (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)');
  return SUPABASE_URL.replace(/\/$/, '') + '/rest/v1';
}

function headers() {
  return {
    apikey: SERVICE_KEY,
    Authorization: 'Bearer ' + SERVICE_KEY,
    'Content-Type': 'application/json',
  };
}

async function select(table, params = {}, limit) {
  const q = new URLSearchParams(params);
  if (limit) q.set('limit', String(limit));
  const res = await fetch(`${base()}/${table}?${q}`, { headers: headers(), signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`Supabase select ${table}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function selectAll(table, params = {}) {
  const rows = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const page = await select(table, { ...params, limit: size, offset });
    rows.push(...page);
    if (page.length < size) return rows;
  }
}

async function insert(table, rows, upsert = false) {
  const h = headers();
  h.Prefer = (upsert ? 'resolution=merge-duplicates,' : '') + 'return=representation';
  const res = await fetch(`${base()}/${table}`, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: h,
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`Supabase insert ${table}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

async function update(table, patch, params = {}) {
  const q = new URLSearchParams(params);
  const res = await fetch(`${base()}/${table}?${q}`, {
    method: 'PATCH',
    signal: AbortSignal.timeout(12000),
    headers: { ...headers(), Prefer: 'return=representation' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`Supabase update ${table}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

async function remove(table, params = {}) {
  const q = new URLSearchParams(params);
  const res = await fetch(`${base()}/${table}?${q}`, { method: 'DELETE', signal: AbortSignal.timeout(12000), headers: { ...headers(), Prefer: 'return=representation' } });
  if (!res.ok) throw new Error(`Supabase delete ${table}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

async function rpc(name, args) {
  const res = await fetch(`${base()}/rpc/${name}`, { method: 'POST', headers: headers(), body: JSON.stringify(args) });
  if (!res.ok) throw new Error(`Supabase RPC ${name}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

module.exports = { select, selectAll, insert, update, remove, rpc };
