# Social publishing (CRM) — experimental WIP

**Это не готовый production-релиз.** Живые OAuth/публикации/облачный Chrome на реальных аккаунтах **не проверены**. База production Supabase **не менялась** этим агентом: миграцию применяете только вы, после загрузки ZIP и явного разрешения.

## Что сделано в коде

- Приём видео ≤20 МБ в личку бота владельца + атомарная очередь YouTube / Instagram Reels / VK Клипы / Rutube (Threads **видео не публикует**).
- OAuth: YouTube, Instagram, Threads (официальные API). Токены AES-GCM, state one-time.
- Threads: текст + автопилот (лимиты, RusApix). `threads_keyword_search` **только** если `THREADS_INCLUDE_KEYWORD_SEARCH=true`.
- VK / Rutube: **облачный Chromium** (Playwright) + отдельная browser-сессия. Вход в приложении на телефоне **не** даёт доступ воркеру. Логин/пароль или import storageState → тикет → worker. 2FA через мини-апп. Капча не решается автоматически.
- Worker Railway + Cloudflare cron `/tick`. Staging видео в private bucket `crm-social-media`, cleanup после terminal published/failed/cancelled (uncertain хранит файл).
- Фичефлаг `SOCIAL_FEATURE_PREVIEW=true` (по умолчанию выкл.).

## Честные ограничения

- Railway Free: ~$5/мес, sleep, **3 сервиса / 0.5GB RAM**. Chromium часто **OOM** на 512MB — browser VK/Rutube может требовать платный план.
- VK `video.save` / Clips API и Rutube Partner API без доступов от поддержки **не заменяют** browser; UI площадок меняется → селекторы могут сломаться (`vk_upload_ui_changed` / `rutube_upload_ui_changed`).
- YouTube: неверифицированное приложение может увести видео в private. Instagram: professional + Meta app. Threads keyword search: advanced access.
- Автопилот Threads **не** спамит ссылками на канал (политика в промпте); интерес к `@FracsPars` — косвенный, без гарантий.
- 2FA/капча/смена вёрстки/блокировки антибот — без гарантии успеха.
- Тесты: моки HTTP/БД, **не** живые публикации.

## Изолированный тест (не production)

1. Отдельный Supabase/project или явный бэкап. Создать private bucket `crm-social-media` (video MIME).
2. Применить `supabase/migration-social-queue.sql` **только** когда вы готовы.
3. Vercel test: штатные CRM env + `SOCIAL_FEATURE_PREVIEW=true`, `SOCIAL_TOKEN_ENCRYPTION_KEY` (32 random bytes base64), `CRM_PUBLIC_URL`, OAuth client ids/secrets, `RUSAPIX_API_KEY`.
4. Railway: собрать `social-worker/Dockerfile`, env `SUPABASE_*`, `TELEGRAM_BOT_TOKEN`, тот же encryption key, `SOCIAL_WORKER_SECRET` (≥32), YouTube secrets, optional Chromium path. Для browser-логина памяти может не хватить.
5. Cloudflare Worker `cloudflare/social-timer.js`: cron ~120s, `WORKER_URL`, `WORKER_SECRET`.
6. Redirect URI: `{CRM_PUBLIC_URL}/api/{youtube|instagram|threads}-oauth-callback`.

Пока ZIP только с изменёнными файлами — **не** деплойте в боевой CRM без ревью.
