// api/miniapp.js — единый API мини-аппа (POST { action, payload }, заголовок x-init-data)

const sb = require('../lib/supabase');
const finance = require('../lib/finance');
const { validateInitData } = require('../lib/miniapp-auth');
const { createTask, recordSaleAndNotify, ownerId, getMember } = require('./bot');

// Для списка продаж не передаём персональное распределение долей.
const publicSale = ({ id, plan_name, buyer_name, amount, created_at }) => ({ id, plan_name, buyer_name, amount, created_at });

// Имя бота для пригласительных ссылок (спрашиваем Telegram, кэшируем в crm_settings)
async function botUsername() {
  const rows = await sb.select('crm_settings', { key: 'eq.bot_username', limit: 1 });
  if (rows[0]?.value?.username) return rows[0].value.username;
  const info = await require('../lib/telegram').call('getMe');
  if (info?.username) {
    await sb.insert('crm_settings', [{ key: 'bot_username', value: { username: info.username } }], true);
    return info.username;
  }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type,x-init-data');

  const auth = validateInitData(req.headers['x-init-data'] || '');
  if (!auth.ok || !auth.user) return res.status(auth.reason === 'CONFIG_ERROR' ? 503 : 401).json({ ok: false, error: 'unauthorized', code: auth.reason || 'INIT_DATA_INVALID' });
  const tgId = auth.user.id;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, payload = {} } = body;
    const me = await getMember(tgId);
    if (!me || !me.is_active) return res.json({ ok: true, needs_registration: true });
    const isOwner = me.role === 'owner';
    const socialPreview = isOwner && process.env.SOCIAL_FEATURE_PREVIEW === 'true';
    const requireSocialPreview = () => { if (!socialPreview) throw new Error('Социальный модуль пока недоступен.'); };

    const owners = async () => {
      if (!isOwner) throw new Error('Только для владельца');
    };
    switch (action) {
      // ---------- Данные для всего мини-аппа ----------
      case 'state': {
        // Цены тарифов подтягиваются из таблицы проекта frccd (если настроен источник)
        await require('../lib/plans-sync').syncPlans();
        const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
        const moscow = new Date(Date.now() + 3 * 3600000);
        const monthStart = new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), 1) - 3 * 3600000).toISOString();
        const [accrual,myTasks,recentSales,piggy,bank,plans,monthSales,members,tasksAll,bankTx,myPayouts,pendingPayouts,source,inviteRows,botName,syncPending,revenue] = await Promise.all([
          finance.memberAccrual(tgId, weekAgo, new Date().toISOString()),
          sb.select('tasks', { assignee_tg: `eq.${tgId}`, status: 'in.(open,reported)', order: 'deadline.asc', limit: 20 }),
          sb.select('sales', { order: 'created_at.desc', limit: 10 }),
          finance.piggyBalance(), finance.bankBalance(),
          sb.select('plans', { is_active: 'eq.true', order: 'sort.asc' }),
          sb.selectAll('sales', { created_at: `gte.${monthStart}`, order: 'created_at.desc' }),
          isOwner ? sb.select('members', { order: 'role.desc' }) : undefined,
          isOwner ? sb.select('tasks', { status: 'in.(open,reported)', order: 'deadline.asc', limit: 30 }) : undefined,
          sb.select('bank_tx', { order: 'created_at.desc', limit: 30 }),
          sb.select('payouts', { member_tg: `eq.${tgId}`, order: 'period_end.desc', limit: 5 }),
          isOwner ? sb.select('payouts', { status: 'eq.pending', order: 'period_end.desc' }) : undefined,
          isOwner ? require('../lib/plans-sync').getSource().catch(() => ({})) : {},
          isOwner ? sb.select('crm_settings', { key: 'like.invite:*', order: 'key.asc' }) : undefined,
          isOwner ? botUsername().catch(() => null) : null,
          isOwner ? sb.select('crm_payment_events', { sale_id:'is.null', select:'payment_id,last_error', order:'created_at.asc', limit:20 }).catch(() => []) : undefined,
          sb.rpc('crm_project_revenue', {}).catch(e => { console.error('revenue:', e.message); return null; }),
        ]);
        const invites = inviteRows?.map((r) => ({ code: String(r.key).slice('invite:'.length), ...(r.value || {}) }));
        return res.json({
          ok: true,
          me, members, plans, socialPreview,
          plansSource: source.table || null, syncPending,
          invites, botUsername: botName,
          accrual, myTasks, tasksAll, revenue,
          recentSales: recentSales.map(publicSale), monthSales: monthSales.slice(0, 10).map(publicSale), monthSalesCount: monthSales.length, monthSalesSum: monthSales.reduce((s, x) => s + Number(x.amount), 0),
          piggy, bank, bankTx, myPayouts, pendingPayouts,
        });
      }

      // Черновики только для активных участников CRM; получатель — авторизованный пользователь.
      case 'content_generate': {
        const kind = payload.kind;
        const topic = typeof payload.topic === 'string' ? payload.topic.trim() : '';
        if (!['post', 'article'].includes(kind) || !topic || topic.length > 3000) throw new Error('Укажите тему до 3000 символов.');
        const content = require('../lib/content-work');
        if (kind === 'article') {
          await content.generateArticle(tgId, topic);
          return res.json({ ok: true });
        }
        await content.generatePost(tgId, topic);
        return res.json({ ok: true });
      }

      case 'social_youtube_settings': {
        await owners(); requireSocialPreview();
        const rows=await sb.select('crm_social_settings',{owner_tg:`eq.${tgId}`,limit:1});
        return res.json({ok:true,enabled:!!rows[0]?.youtube_enabled});
      }
      case 'social_youtube_set':
      case 'social_instagram_set': {
        await owners(); requireSocialPreview();
        const platform=action==='social_youtube_set'?'youtube':'instagram';
        await require('../lib/social-settings').set(tgId,platform,payload.enabled);
        return res.json({ok:true,enabled:payload.enabled});
      }
      case 'instagram_connection': {
        await owners(); requireSocialPreview();
        const [accounts,settings]=await Promise.all([
          sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:'eq.instagram',account_key:'eq.main',select:'username,token_expires_at',limit:1}),
          sb.select('crm_social_settings',{owner_tg:`eq.${tgId}`,limit:1})]);
        return res.json({ok:true,account:accounts[0]||null,enabled:!!settings[0]?.instagram_enabled});
      }
      case 'instagram_connect': {
        await owners(); requireSocialPreview();
        return res.json({ok:true,url:await require('../lib/instagram-oauth').begin(tgId)});
      }

      case 'youtube_connect': {
        await owners();
        requireSocialPreview();
        return res.json({ok:true,url:await require('../lib/youtube-oauth').begin(tgId)});
      }
      case 'youtube_connection': {
        await owners();
        requireSocialPreview();
        const rows=await sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:'eq.youtube',account_key:'eq.main',select:'username,connected_at',limit:1});
        return res.json({ok:true,account:rows[0]||null});
      }

      case 'threads_autopilot': {
        await owners(); requireSocialPreview();
        const rows=await sb.select('crm_threads_autopilot',{owner_tg:`eq.${tgId}`,limit:1});
        return res.json({ok:true,enabled:!!rows[0]?.enabled,lastError:rows[0]?.last_error||null});
      }
      case 'threads_autopilot_set': {
        await owners(); requireSocialPreview();
        if(typeof payload.enabled!=='boolean')throw new Error('Некорректная настройка.');
        if(payload.enabled){const rows=await sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:'eq.threads',account_key:'eq.main',select:'id',limit:1});if(!rows.length)throw new Error('Сначала подключите Threads.');}
        await sb.rpc('crm_threads_autopilot_set',{p_owner_tg:tgId,p_enabled:payload.enabled});
        return res.json({ok:true,enabled:payload.enabled});
      }

      case 'threads_connect': {
        await owners();
        requireSocialPreview();
        const url=await require('../lib/threads-oauth').begin(tgId);
        return res.json({ok:true,url});
      }
      case 'threads_connection': {
        await owners();
        requireSocialPreview();
        const [rows,settings]=await Promise.all([sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:'eq.threads',account_key:'eq.main',select:'username,token_expires_at',limit:1}),sb.select('crm_social_settings',{owner_tg:`eq.${tgId}`,limit:1})]);
        return res.json({ok:true,account:rows[0] || null,enabled:!!settings[0]?.threads_enabled});
      }

      case 'threads_jobs': {
        await owners();
        requireSocialPreview();
        return res.json({ok:true,jobs:await require('../lib/social-queue').list(tgId)});
      }
      case 'threads_post': {
        await owners();
        requireSocialPreview();
        const text=typeof payload.text==='string' ? payload.text.trim() : '';
        if(!text || Buffer.byteLength(text,'utf8')>500) throw new Error('Текст пустой или слишком длинный для Threads.');
        const accounts=await sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:'eq.threads',account_key:'eq.main',select:'id',limit:1});
        if(!accounts.length)throw new Error('Сначала подключите Threads.');
        const job=await require('../lib/social-queue').enqueue({ownerTg:tgId,requestId:payload.requestId,platform:'threads',accountKey:'main',kind:'post',body:text});
        return res.json({ok:true,id:job.id});
      }

      // План Threads доступен владельцу, ничего не публикует автоматически.

      case 'social_vk_set':
      case 'social_rutube_set': {
        await owners(); requireSocialPreview();
        const platform=action==='social_vk_set'?'vk':'rutube';
        await require('../lib/social-settings').set(tgId,platform,payload.enabled);
        return res.json({ok:true,enabled:payload.enabled});
      }
      case 'browser_connection': {
        await owners(); requireSocialPreview();
        const platform=payload.platform;
        if(!['instagram','threads','vk','rutube'].includes(platform)) throw new Error('Некорректная площадка.');
        const [accounts,settings,logins]=await Promise.all([
          sb.select('crm_social_accounts',{owner_tg:`eq.${tgId}`,platform:`eq.${platform}`,account_key:'eq.main',select:'username,connected_at',limit:1}),
          sb.select('crm_social_settings',{owner_tg:`eq.${tgId}`,limit:1}),
          sb.select('crm_social_browser_logins',{owner_tg:`eq.${tgId}`,platform:`eq.${platform}`,order:'created_at.desc',limit:1}),
        ]);
        const enabled=!!settings[0]?.[`${platform}_enabled`];
        const login=logins[0]||null;
        return res.json({ok:true,account:accounts[0]||null,enabled,login:login?{status:login.status,errorCode:login.error_code||null,id:login.id}:null});
      }
      case 'browser_connect': {
        await owners(); requireSocialPreview();
        const platform=payload.platform;
        if(!['instagram','threads','vk','rutube'].includes(platform)) throw new Error('Некорректная площадка.');
        const browser=require('../lib/browser-session');
        const mode=payload.mode==='cookies'?'cookies':'password';
        let credential_box=null, storage_box=null;
        if(mode==='cookies'){
          if(typeof payload.storageState!=='string'||!payload.storageState) throw new Error('Вставьте storageState JSON из облачного браузера.');
          storage_box=browser.sealState(payload.storageState,{owner:tgId,platform});
        } else {
          const login=typeof payload.login==='string'?payload.login:'';
          const password=typeof payload.password==='string'?payload.password:'';
          credential_box=browser.sealCredential(login,password,{owner:tgId,platform});
        }
        // Cancel previous open tickets for this platform.
        await sb.update('crm_social_browser_logins',{status:'cancelled',updated_at:new Date().toISOString()},{owner_tg:`eq.${tgId}`,platform:`eq.${platform}`,status:'in.(pending,awaiting_2fa,awaiting_captcha,processing)'}).catch(()=>[]);
        const rows=await sb.insert('crm_social_browser_logins',[{
          owner_tg:tgId,platform,status:'pending',credential_box,storage_box,
          expires_at:new Date(Date.now()+30*60*1000).toISOString(),
        }]);
        return res.json({ok:true,id:rows[0]?.id,message:mode==='cookies'?'Сессия принята, воркер проверит её при следующем tick.':'Логин поставлен в очередь. Вход в телефоне CRM не передаёт доступ воркеру — нужна отдельная облачная сессия. При 2FA введите код здесь.'});
      }
      case 'browser_2fa': {
        await owners(); requireSocialPreview();
        const platform=payload.platform;
        if(!['instagram','threads','vk','rutube'].includes(platform)) throw new Error('Некорректная площадка.');
        const browser=require('../lib/browser-session');
        const code_box=browser.sealCode(payload.code,{owner:tgId,platform});
        const rows=await sb.update('crm_social_browser_logins',{code_box,status:'pending',error_code:null,updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+20*60*1000).toISOString()},{owner_tg:`eq.${tgId}`,platform:`eq.${platform}`,status:'eq.awaiting_2fa'});
        if(!rows.length) throw new Error('Нет ожидающего 2FA входа. Запустите подключение снова.');
        return res.json({ok:true});
      }

      case 'threads_plan': {
        await owners();
        requireSocialPreview();
        const notes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
        const plan = await require('../lib/threads-content').generatePlan(notes);
        await require('../lib/telegram').send(tgId, plan, {parse_mode:null});
        return res.json({ok:true});
      }

      // ---------- Участник ----------
      case 'set_details': {
        await sb.update('members', { bank_details: String(payload.bank_details || '').slice(0, 500) }, { tg_id: `eq.${tgId}` });
        return res.json({ ok: true });
      }
      case 'report_task': {
        const task = (await sb.select('tasks', { id: `eq.${payload.task_id}`, limit: 1 }))[0];
        if (!task || task.assignee_tg !== tgId || task.status !== 'open' || !String(payload.text || '').trim()) return res.json({ ok: false, error: 'не твоя задача' });
        await sb.update('tasks', { status: 'reported', report_text: payload.text, reported_at: new Date().toISOString() }, { id: `eq.${task.id}` });
        const owner = await ownerId();
        try { await require('../lib/telegram').send(
          owner,
          `<b>Отчёт по задаче #${task.id}</b>\n\n<b>${escapeHtml(task.title)}</b>\nОт: ${escapeHtml(me.name)}\n\n${escapeHtml(payload.text)}`,
          { reply_markup: { inline_keyboard: [[{ text: 'Принять', callback_data: `accept:${task.id}` }]] } }
        ); } catch (e) { console.error('report notification:', e.message); }
        return res.json({ ok: true });
      }

      // ---------- Владелец: продажи ----------
      case 'record_sale': {
        await owners();
        const plan = (await sb.select('plans', { id: `eq.${payload.plan_id}`, limit: 1 }))[0];
        if (!plan) return res.json({ ok: false, error: 'тариф не найден' });
        const { sale, profits } = await recordSaleAndNotify({ plan, buyer: payload.buyer || '—', createdBy: tgId, source: 'miniapp' });
        return res.json({ ok: true, sale, profits });
      }
      case 'add_expense': {
        await owners();
        if (!finance.validMoney(payload.amount, false)) throw new Error('Укажите положительную сумму с точностью до копейки');
        if (payload.from_piggy) throw new Error('Используйте списание из копилки');
        await sb.insert('bank_tx', [
          {
            type: payload.from_piggy ? 'piggy_out' : 'expense',
            amount: Number(payload.amount),
            title: payload.title || 'Расход',
            member_tg: payload.member_tg || null,
            created_by: tgId,
          },
        ]);
        return res.json({ ok: true });
      }
      case 'piggy_out': {
        await owners();
        if (!finance.validMoney(payload.amount, false)) throw new Error('Укажите положительную сумму с точностью до копейки');
        if (Number(payload.amount) > await finance.piggyBalance()) throw new Error('Недостаточно средств в копилке');
        await sb.insert('bank_tx', [{ type: 'piggy_out', amount: Number(payload.amount), title: payload.title || 'Закуп', created_by: tgId }]);
        return res.json({ ok: true });
      }

      // ---------- Владелец: задачи ----------
      case 'create_task': {
        await owners();
        if (!String(payload.title || '').trim()) throw new Error('Укажите название задачи');
        const task = await createTask({
          title: payload.title,
          details: payload.details || '',
          assigneeTg: payload.assignee_tg || null,
          deadline: payload.deadline || null,
          needsReport: payload.needs_report !== false,
          createdBy: tgId,
        });
        return res.json({ ok: true, task });
      }
      case 'complete_task': {
        const task = (await sb.select('tasks', { id: `eq.${payload.task_id}`, limit: 1 }))[0];
        if (!task || task.assignee_tg !== tgId || task.status !== 'open' || task.needs_report) throw new Error('Задача недоступна');
        await sb.update('tasks', { status: 'done' }, { id: `eq.${task.id}`, status: 'eq.open' });
        return res.json({ ok: true });
      }
      case 'accept_task': {
        await owners();
        await sb.update('tasks', { status: 'done' }, { id: `eq.${payload.task_id}` });
        return res.json({ ok: true });
      }

      // ---------- Владелец: команда и тарифы ----------
      case 'update_member': {
        await owners();
        const patch = {};
        if (payload.share !== undefined) {
          patch.share = Number(payload.share);
          if (!Number.isFinite(patch.share) || patch.share < 0 || patch.share > 100) throw new Error('Доля должна быть от 0 до 100%');
        }
        if (payload.bank_details !== undefined) patch.bank_details = payload.bank_details;
        if (payload.is_active !== undefined) patch.is_active = !!payload.is_active;
        if (payload.role !== undefined) throw new Error('Смена роли через API не поддерживается');
        if (Number(payload.tg_id) === tgId && payload.is_active === false) throw new Error('Нельзя отключить самого себя');
        await sb.update('members', patch, { tg_id: `eq.${payload.tg_id}` });
        return res.json({ ok: true });
      }
      case 'update_plan': {
        await owners();
        const patch = {};
        if (payload.name !== undefined) patch.name = payload.name;
        if (payload.price !== undefined) patch.price = Number(payload.price);
        if (payload.piggy_amount !== undefined) patch.piggy_amount = Number(payload.piggy_amount);
        if (payload.is_active !== undefined) patch.is_active = !!payload.is_active;
        const currentPlan = (await sb.select('plans', { id: `eq.${payload.id}`, limit: 1 }))[0];
        if (!currentPlan) throw new Error('Тариф не найден');
        const price = patch.price ?? Number(currentPlan.price), piggy = patch.piggy_amount ?? Number(currentPlan.piggy_amount);
        if (!finance.validMoney(price, false) || !finance.validMoney(piggy, true) || piggy > price || (patch.name !== undefined && !String(patch.name).trim())) throw new Error('Проверьте название, цену и вычет в копилку');
        await sb.update('plans', patch, { id: `eq.${payload.id}` });
        return res.json({ ok: true });
      }
      case 'set_plans_source': {
        await owners();
        const table = String(payload.table || '').trim();
        if (table) {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error('Некорректное имя таблицы');
          const rows = await sb.select(table, { limit: 1 });
          if (!Array.isArray(rows)) throw new Error('Таблица не найдена в Supabase');
          await sb.insert('crm_settings', [{ key: 'plans_source', value: { table } }], true);
        } else {
          await sb.remove('crm_settings', { key: 'eq.plans_source' });
        }
        const changed = table ? await require('../lib/plans-sync').syncPlans() : null;
        return res.json({ ok: true, changed: changed ? changed.changed : 0 });
      }

      // ---------- Владелец: пригласительные ссылки ----------
      case 'create_invite': {
        await owners();
        const code = require('crypto').randomBytes(4).toString('hex').toUpperCase();
        await sb.insert('crm_settings', [{ key: `invite:${code}`, value: {
          max_uses: Math.max(1, Math.min(50, Number(payload.max_uses) || 1)),
          uses: 0,
          active: true,
          created_at: new Date().toISOString(),
        } }]);
        return res.json({ ok: true, code });
      }
      case 'toggle_invite': {
        await owners();
        const key = `invite:${String(payload.code || '').toUpperCase()}`;
        const rows = await sb.select('crm_settings', { key: `eq.${key}`, limit: 1 });
        if (!rows.length) return res.json({ ok: false, error: 'Ссылка не найдена' });
        await sb.insert('crm_settings', [{ key, value: { ...rows[0].value, active: !!payload.active } }], true);
        return res.json({ ok: true });
      }
      case 'mark_paid': {
        await owners();
        const [payout] = await sb.update('payouts', { status: 'paid', paid_at: new Date().toISOString() }, { id: `eq.${payload.payout_id}`, status: 'eq.pending' });
        if (!payout) throw new Error('Выплата не найдена или уже отмечена');
        try { await require('../lib/telegram').send(payout.member_tg, `Выплата отправлена: <b>${finance.fmt(payout.amount)} ₽</b>. Проверь счёт!`); } catch (e) { console.error('payout notification:', e.message); }
        return res.json({ ok: true });
      }

      default:
        return res.json({ ok: false, error: 'unknown action' });
    }
  } catch (e) {
    console.error('miniapp error:', e.message);
    return res.json({ ok: false, error: e.message });
  }
};

function escapeHtml(s) { return String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }
