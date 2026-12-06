// lib/gemini.js — бесплатный Google AI Studio API (gemini-2.0-flash)

const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
const ENDPOINT = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`;

async function ask(prompt, { json = false, system = null } = {}) {
  if (!KEY) return null; // Gemini не настроен — работаем без него
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: json ? 0.2 : 0.7,
      maxOutputTokens: 2048,
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const res = await fetch(ENDPOINT(MODEL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Gemini: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  return text.trim();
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
