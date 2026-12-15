// lib/gemini.js — Google AI Studio API
// Модель берём из GEMINI_MODEL, иначе перебираем актуальные (Google регулярно
// отключает старые: gemini-2.0-flash и пр.) — рабочая запоминается на старте.

const KEY = process.env.GEMINI_API_KEY;
const MODELS = [
  process.env.GEMINI_MODEL,
  'gemini-2.5-flash',
  'gemini-flash-latest',
].filter(Boolean);
let goodModel = null;
const ENDPOINT = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`;

async function callGemini(model, prompt, { json = false, system = null, signal } = {}) {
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
    signal,
  });
  if (!res.ok) throw new Error(`Gemini: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  return text.trim();
}

async function askGemini(prompt, opts = {}, budgetMs = 12000) {
  if (!KEY) return null; // Gemini не настроен — работаем без него
  // рабочую модель пробуем первой, остальные — как запасные
  const list = goodModel ? [goodModel, ...MODELS.filter((m) => m !== goodModel)] : MODELS;
  let lastErr;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
  for (const model of list) {
    // 429/503 — «высокая нагрузка»: две попытки с паузой; 404 — модель отключена
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await callGemini(model, prompt, { ...opts, signal: controller.signal });
        goodModel = model;
        return r;
      } catch (e) {
        lastErr = e;
        if (controller.signal.aborted) throw new Error('Превышено время ответа Gemini. Попробуйте ещё раз.');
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
  } finally { clearTimeout(timer); }
}

// Запасной OpenAI-совместимый шлюз RusApix. Ключ хранится только на сервере.
async function askRusapix(prompt, { json = false, system = null, timeoutMs = 6500, maxTokens = 2048 } = {}) {
  const key = process.env.RUSAPIX_API_KEY;
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const models = [...new Set([
    process.env.RUSAPIX_MODEL,
    'deepseek/deepseek-v4.1-flash',
    'deepseek/deepseek-chat',
    'deepseek/deepseek-v3.1',
  ].filter(Boolean))];
  let lastError = null;
  try {
    for (const model of models) {
      // Some OpenAI-compatible gateways reject response_format even though
      // they support JSON in the prompt. Retry that request without the
      // optional field before moving to another model.
      for (const withFormat of (json ? [true, false] : [false])) {
        const res=await fetch('https://rusapix.ru/v1/chat/completions', {
          method:'POST',
          headers:{'Content-Type':'application/json','Authorization':`Bearer ${key}`},
          body:JSON.stringify({
            model,
            messages:[...(system ? [{role:'system',content:system}] : []),{role:'user',content:prompt}],
            temperature:json ? 0.2 : 0.7,
            max_tokens:Math.min(6000, Math.max(256, maxTokens)),
            ...(withFormat ? {response_format:{type:'json_object'}} : {}),
          }),
          signal:controller.signal,
        });
        if (!res.ok) {
          const body=(await res.text()).slice(0,300);
          lastError=new Error(`RusApix: ${res.status}${body ? ` ${body}` : ''}`);
          if (res.status===401||res.status===403) throw lastError;
          if (res.status===400&&withFormat) continue;
          break;
        }
        const data=await res.json();
        const value=data?.choices?.[0]?.message?.content;
        const text=Array.isArray(value) ? value.map(x=>x?.text||'').join('') : value;
        if (typeof text==='string'&&text.trim()) return text.trim();
        lastError=new Error('RusApix: пустой ответ');
        break;
      }
    }
    throw lastError||new Error('RusApix: нет доступной модели');
  } catch(e) {
    if(controller.signal.aborted) throw new Error('RusApix: превышено время ожидания');
    throw e;
  } finally { clearTimeout(timer); }
}

async function ask(prompt, opts = {}) {
  const hasGemini = !!KEY, hasRusapix = !!process.env.RUSAPIX_API_KEY;
  if (!hasGemini && !hasRusapix) return null;
  let error;
  if (hasGemini) {
    try { const answer = await askGemini(prompt, opts, hasRusapix ? 5500 : 12000); if (answer) return answer; error = new Error('Gemini: пустой ответ'); }
    catch(e) { error = e; }
  }
  if (hasRusapix) {
    try { return await askRusapix(prompt, opts); }
    catch(e) { error=e; }
  }
  throw error || new Error('AI не настроен');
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

module.exports = { ask, parseTasks, weekInsights, askRusapix };
