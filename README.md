# Daily Dish Telegram Bot

Cloudflare Worker + D1 replacement for the legacy Google Apps Script bot in `appscript.gs`. Google Sheet remains read-only menu source; D1 stores cached menu snapshots, Telegram update deduplication, sessions, offers, rotations, and delivery state.

## Behaviour

- The bot accepts `/dish` only in the configured Telegram group/forum topic. Its personal price menu includes `♻️ Reset món đã chọn tuần này`, which resets only that user's confirmed dishes for the current week.
- It posts a shared Rẻ/Mắc menu at 17:00 every weekday in `Asia/Ho_Chi_Minh`.
- Selecting a tier creates a private-in-context message for that user; the shared menu is never edited.
- `CHEAP` is `price_max_vnd < 50000`; `EXPENSIVE` is `>= 50000`.
- Each `(user, tier, Monday-starting week)` has its own deterministic round-robin cursor.

The public Sheet must expose a `Dishes` tab with:

```text
dish_id,dish_name,location,price,active[,price_max_vnd]
```

`price_max_vnd` is optional for compatibility with the current Sheet. When absent, the Worker derives the largest price from `price`.

## Local development

Requires Node.js 22 or newer (current Wrangler releases do not run on Node 18).

```bash
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply dish-bot --local
npm run dev
```

Fill the two local secrets in `.dev.vars`. Non-secret group, topic, Sheet, timezone and pricing values live in `wrangler.jsonc`.

```bash
npm run typecheck
npm test
```

To simulate the scheduled handler locally, send a request to Wrangler's scheduled endpoint while `npm run dev` is running:

```bash
curl 'http://localhost:8787/cdn-cgi/handler/scheduled?cron=*/5+*+*+*+*'
```

## Deploy

1. Create a D1 database, then replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with its ID.
2. Apply the schema: `npm run db:migrate:remote`.
3. Set secrets without placing them in the repository:

   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   ```

4. Deploy with `npm run deploy`.
5. Disable the Apps Script scheduler before switching the Telegram webhook.
6. Set the webhook to `https://<worker-domain>/telegram/webhook`. Use the same value as `TELEGRAM_WEBHOOK_SECRET`, request only `message` and `callback_query`, and set `drop_pending_updates=true` during this clean-state cutover:

   ```bash
   curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
     --data-urlencode "url=https://<worker-domain>/telegram/webhook" \
     --data-urlencode "secret_token=${TELEGRAM_WEBHOOK_SECRET}" \
     --data-urlencode 'allowed_updates=["message","callback_query"]' \
     --data-urlencode 'drop_pending_updates=true'
   ```

7. Verify `getWebhookInfo`, then issue `/dish` in topic `2`. The first scheduled run or `/dish` will populate D1 from the Sheet.

Never commit `.dev.vars`, `.env` files, a Telegram token, webhook secret, or a Cloudflare API token.
