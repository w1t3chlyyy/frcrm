// lib/gemini.js — Google AI Studio API
// Модель берём из GEMINI_MODEL, иначе перебираем актуальные (Google регулярно
// отключает старые: gemini-2.0-flash и пр.) — рабочая запоминается на старте.

const KEY = process.env.GEMINI_API_KEY;
const MODELS = [
  process.env.GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-flash-latest',
].filter(Boolean);
let goodModel = null;
const ENDPOINT = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`;

async function callGemini(model, prompt, { json = false, system = null } = {}) {
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: json ? 0.2 : 0.7,
      maxOutputTokens: 2048,
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const res = await fetch(ENDPOINT(model), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Gemini: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  return text.trim();
}

async function ask(prompt, opts = {}) {
  if (!KEY) return null; // Gemini не настроен — работаем без него
  // рабочую модель пробуем первой, остальные — как запасные
  const list = goodModel ? [goodModel, ...MODELS.filter((m) => m !== goodModel)] : MODELS;
  let lastErr;
  for (const model of list) {
    // 429/503 — «высокая нагрузка»: две попытки с паузой; 404 — модель отключена
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await callGemini(model, prompt, opts);
        goodModel = model;
        return r;
      } catch (e) {
        lastErr = e;
        const head = String(e.message).slice(0, 20);
        const full = String(e.message);
        // Регион сервера не поддерживается Google (FAILED_PRECONDITION) — перебор моделей бессмысленен
        if (/location is not supported|FAILED_PRECONDITION/i.test(full)) {
          throw new Error(
            'Gemini: регион сервера не поддерживается Google AI Studio. ' +
            'Смени регион функций в Vercel (Settings → Functions → Region, например Washington iad1) — в заблокированном регионе Gemini не работает ни с каким ключом.'
          );
        }
        if (/40[13]/.test(head)) throw e;                 // ключ/права — перебор не поможет
        if (/429|50[023]/.test(head) && attempt === 0) {  // высокая нагрузка — один ретрай через паузу
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        break; // 404 (модель отключена) и прочее — сразу к следующей модели
      }
    }
  }
  throw lastErr;
}

// Владелец пишет «создай задачи: …» — Gemini возвращает структурированный список
async function parseTasks(text, memberNames) {
  const system =
    'Ты помощник главы команды по подпискам. Из свободного текста извлекаешь задачи. ' +
    'Верни JSON: {"tasks":[{"title":"кратко","assignee":"имя участника или null","deadline":"YYYY-MM-DD HH:MM или null","needs_report":true}]}. ' +
    'Участники команды: ' + (memberNames.join(', ') || 'неизвестны') + '. ' +
    'Если дедлайн не указан — ставь завтра 20:00. Отчёт нужен по умолчанию.';
  const raw = await ask(text, { json: true, system });
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.tasks) ? parsed.tasks : null;
  } catch {
    return null;
  }
}

// Краткая аналитика недели для воскресной сводки
async function weekInsights(statsText) {
  const system =
    'Ты аналитик команды. По сухим цифрам напиши 2-4 коротких предложения: что хорошо, ' +
    'что настораживает, одну конкретную рекомендацию. Без воды, по-русски, дружелюбно.';
  return ask(statsText, { system });
}

module.exports = { ask, parseTasks, weekInsights };
