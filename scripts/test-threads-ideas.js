'use strict';
/* Тест новой логики lib/social-manual.js (идеи Threads + видео-напоминания)
   с моками Supabase, Telegram и AI вместо реальных сервисов. */

const ROOT = '/home/z/my-project/frcrm';
const db = require(ROOT + '/lib/supabase');
const tg = require(ROOT + '/lib/telegram');
const gem = require(ROOT + '/lib/gemini');
const manual = require(ROOT + '/lib/social-manual');

/* ---------- мок Supabase ---------- */
let store;
const TABLE_ALIAS = { members: 'members', crm_social_notification_batches: 'batches', crm_social_manual_videos: 'videos', crm_social_media: 'media' };
const resetStore = () => { store = { members: [], batches: [], videos: [], media: [] }; };
let batchSeq = 0;

function rowsOf(table) { return store[TABLE_ALIAS[table] || table] || []; }
function match(row, params = {}) {
  for (const [key, raw] of Object.entries(params)) {
    if (['select', 'order', 'limit', 'offset'].includes(key)) continue;
    const val = String(raw);
    if (val.startsWith('eq.')) { const v = val.slice(3); const want = v === 'true' ? true : v === 'false' ? false : v; if (String(row[key]) !== String(want)) return false; }
    else if (val.startsWith('gt.')) { if (!(Number(row[key]) > Number(val.slice(3)))) return false; }
    else if (val.startsWith('in.(')) { const set = val.slice(4, -1).split(','); if (!set.includes(String(row[key]))) return false; }
    else return false;
  }
  return true;
}
db.select = async (table, params = {}, limit) => rowsOf(table).filter((r) => match(r, params)).slice(0, limit || undefined);
db.insert = async (table, rows) => {
  const out = rows.map((r) => ({ id: `batch_${++batchSeq}`, sent_at: new Date().toISOString(), completed_at: null, created_at: new Date().toISOString(), ...r }));
  rowsOf(table).push(...out);
  return out;
};
db.update = async (table, patch, params = {}) => {
  const hit = rowsOf(table).filter((r) => match(r, params));
  hit.forEach((r) => Object.assign(r, patch));
  return hit;
};
db.remove = async (table, params = {}) => {
  const rows = rowsOf(table), keep = [], hit = [];
  rows.forEach((r) => (match(r, params) ? hit : keep).push(r));
  store[TABLE_ALIAS[table] || table] = keep;
  return hit;
};

/* ---------- мок Telegram ---------- */
let tgCalls, tgFail;
const resetTg = () => { tgCalls = []; tgFail = new Set(); };
tg.send = async (chatId, text, extra) => {
  if (tgFail.has(Number(chatId))) throw new Error('Telegram: 403 bot was blocked by the user');
  tgCalls.push({ chatId: Number(chatId), text, extra });
  return { ok: true };
};
tg.call = async () => ({ ok: true });

/* ---------- мок AI ---------- */
const IDEAS = ['Идея один', 'Идея два', 'Идея три', 'Идея четыре', 'Идея пять'];
let aiMode; // 'ok' | 'fail' | {failsLeft}
let aiCalls;
const resetAi = () => { aiMode = 'ok'; aiCalls = 0; };
gem.ask = async () => {
  aiCalls++;
  if (aiMode === 'slow') await new Promise((r) => setTimeout(r, 60));
  if (aiMode === 'fail') throw new Error('RusApix: 500 internal error');
  if (typeof aiMode === 'object' && aiMode.failsLeft > 0) { aiMode.failsLeft--; throw new Error('RusApix: 500 internal error'); }
  return JSON.stringify(IDEAS);
};

/* ---------- данные ---------- */
function seedMembers() {
  store.members = [
    { tg_id: 111, share: 50, is_active: true, role: 'owner' },
    { tg_id: 222, share: 30, is_active: true, role: 'member' },
    { tg_id: 333, share: 20, is_active: false, role: 'member' }, // неактивный — не должен получить
    { tg_id: 'abc', share: 10, is_active: true, role: 'member' }, // битый tg_id — пропускается
    { tg_id: 444, share: 0, is_active: true, role: 'member' },   // нулевая доля — не должен получить
  ];
}
const receivers = () => tgCalls.filter((c) => /идей для Threads/.test(c.text)).map((c) => c.chatId);

let failed = 0;
function check(name, cond, detail = '') {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ' — ' + detail}`);
  if (!cond) failed++;
}

async function main() {
  /* 1. AI падает: ничего не отправлено, батчи удалены — ретрай возможен */
  resetStore(); resetTg(); resetAi(); seedMembers();
  aiMode = 'fail';
  let res = await manual.runThreadsIdeas();
  check('AI упал: sent=0', res.sent === 0 && res.delivered === 0, JSON.stringify(res));
  check('AI упал: батчи удалены (можно повторить завтра/сегодня)', store.batches.length === 0, JSON.stringify(store.batches));
  check('AI упал: в Telegram ничего не ушло', tgCalls.length === 0, JSON.stringify(tgCalls));

  /* 2. AI восстановился: все с долей получили идеи */
  aiMode = 'ok';
  res = await manual.runThreadsIdeas();
  check('AI ок: sent=2 (только активные с долей)', res.sent === 2, JSON.stringify(res));
  check('AI ок: получили 111 и 222', JSON.stringify(receivers()) === '[111,222]', JSON.stringify(receivers()));
  check('AI ок: в каждом сообщении 5 идей', tgCalls.every((c) => (c.text.match(/<b>\d\./g) || []).length === 5));
  check('AI ок: у батчей payload.ideas заполнен', store.batches.length === 2 && store.batches.every((b) => b.payload.ideas.length === 5));
  check('AI ок: completed_at проставлен', store.batches.every((b) => !!b.completed_at));

  /* 3. Повторный запуск в тот же день: без дублей */
  const afterSecond = tgCalls.length;
  res = await manual.runThreadsIdeas();
  check('Дублей нет: sent=0, delivered=2', res.sent === 0 && res.delivered === 2, JSON.stringify(res));
  check('Дублей нет: новых сообщений нет', tgCalls.length === afterSecond);

  /* 4. Легаси-батч от старого кода (payload.error) — теперь досылается */
  resetStore(); resetTg(); resetAi(); seedMembers();
  store.batches.push({ id: 'legacy', owner_tg: 111, kind: 'threads_ideas', local_date: manual.moscowDate(), payload: { ideas: [], error: 'generation_failed' }, completed_at: new Date().toISOString() });
  res = await manual.runThreadsIdeas();
  check('Легаси-батч с ошибкой досылается', res.sent === 2 && receivers().includes(111), JSON.stringify(res));
  check('Легаси-батч перезаписан идеями', store.batches.find((b) => b.id === 'legacy').payload.ideas.length === 5);

  /* 5. Telegram недоступен у одного: у остальных идеи есть, неудачник повторит */
  resetStore(); resetTg(); resetAi(); seedMembers();
  aiMode = { failsLeft: 0 };
  tgFail.add(111);
  res = await manual.runThreadsIdeas();
  check('tg.send упал у 111: sent=1 (222 получил)', res.sent === 1 && receivers().includes(222), JSON.stringify(res));
  check('tg.send упал у 111: его батч удалён', !store.batches.some((b) => b.owner_tg === 111), JSON.stringify(store.batches));
  tgFail.clear();
  res = await manual.runThreadsIdeas();
  check('Повтор: 111 получил идеи (sent=1, 222 уже был)', res.sent === 1 && res.delivered === 1 && receivers().includes(111), JSON.stringify(res));

  /* 6. Бюджет времени: не успевшие остаются на следующий запуск */
  resetStore(); resetTg(); resetAi(); seedMembers();
  aiMode = 'slow';
  process.env.THREADS_IDEAS_BUDGET_MS = '1';
  res = await manual.runThreadsIdeas();
  check('Бюджет исчерпан: sent=1, pending=1', res.sent === 1 && res.pending === 1, JSON.stringify(res));
  check('Бюджет исчерпан: одно сообщение', tgCalls.length === 1);
  delete process.env.THREADS_IDEAS_BUDGET_MS;
  aiMode = 'ok';
  res = await manual.runThreadsIdeas();
  check('Следующий запуск досылает: sent=1, delivered=1', res.sent === 1 && res.delivered === 1, JSON.stringify(res));
  check('Итого у всех есть идеи', receivers().includes(111) && receivers().includes(222));

  /* 7. Видео-напоминание: сбой Telegram не блокирует батч навсегда */
  resetStore(); resetTg(); resetAi(); seedMembers();
  store.videos = [{ owner_tg: 111, media_id: 'm1', status: 'pending' }];
  store.media = [{ id: 'm1', caption: 'Обзор парсера' }];
  tgFail.add(111);
  res = await manual.runVideoReminders(); // раньше здесь бы бросилось исключение наружу
  check('Видео: сбой у 111 пойман, sent=0, исключение не наружу', res.sent === 0, JSON.stringify(res));
  check('Видео: батч 111 удалён для ретрая', !store.batches.some((b) => b.kind === 'video' && b.owner_tg === 111), JSON.stringify(store.batches));
  tgFail.clear();
  res = await manual.runVideoReminders();
  check('Видео: повтор доставил напоминание', res.sent === 1 && tgCalls.some((c) => c.chatId === 111 && /Пора вручную опубликовать видео/.test(c.text)), JSON.stringify(res));

  /* 8. Обёртка таймаута генерации: не длиннее лимита */
  resetStore(); resetTg(); resetAi(); seedMembers();
  let captured;
  const origAsk = gem.ask;
  gem.ask = async (prompt, opts = {}) => { captured = opts; return origAsk(); };
  await manual.runThreadsIdeas();
  gem.ask = origAsk;
  check('Генерация ограничена 20с (был таймаут 195с)', captured.timeoutMs === 20000, JSON.stringify(captured));

  console.log(failed ? `\n${failed} проверок провалено` : '\nВсе проверки пройдены');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
