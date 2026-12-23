# yazio-mcp

A remote MCP server that gives Claude access to a [Yazio](https://www.yazio.com/) food diary:
search the product catalogue, log what you ate, read the diary, and check calories and macros
against your goals.

It runs as a **custom connector** in claude.ai (web, desktop, mobile), and works the same way in
ChatGPT and Codex — the client calls it from its side, so there is nothing to run locally.

> [!NOTE]
> This is a hardened fork of [iamnalinor/yazio-mcp](https://github.com/iamnalinor/yazio-mcp) by
> Albert Zuev. It adds an email allowlist, optional token encryption and a read-only mode, and stops
> private products leaking between users through a shared cache. See [Security](#security).

> [!IMPORTANT]
> **Unofficial project.** It is not made, endorsed or supported by YAZIO GmbH, and is not
> affiliated with it. "Yazio" is used only to say which service it talks to; the name and logo
> belong to their owner. It relies on Yazio's private, undocumented API, which may change, break or
> be closed at any time, and using it may conflict with Yazio's terms of service. It is meant for
> people reading and logging **their own** diary, each with their own account on their own Worker —
> not for running as a hosted service for others. Use it at your own risk; the software comes with
> no warranty (see [LICENSE](LICENSE)). If you represent Yazio and want something changed or taken
> down, open an issue.

## Setup

### 1. Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/paoli01/yazio-mcp)

The button signs you in to Cloudflare, copies this repository into your own GitHub account and
deploys it from there. No KV namespace, no database. (The two rate limiters are bindings, but they
are declared in `wrangler.jsonc` and need no provisioning.) Note the `*.workers.dev` URL it gives you
at the end — you need it below.

### 2. Configure

**A fresh deployment accepts nobody until `ALLOWED_EMAILS` is set.** That is deliberate: an
unconfigured Worker would otherwise be an open proxy anyone could test Yazio passwords through.

All three settings are Worker **secrets**, not variables, because `wrangler deploy` rewrites plain
variables on every deploy and secrets survive it. Set them in the Cloudflare dashboard (Worker →
Settings → Variables and Secrets → type **Secret**) or from a terminal:

```bash
# Required: the Yazio email(s) allowed to sign in, comma-separated. "*" lets anyone in.
bunx wrangler secret put ALLOWED_EMAILS

# Strongly recommended: encrypts the tokens the Worker issues. Any long random string.
openssl rand -base64 48 | bunx wrangler secret put TOKEN_SECRET

# Optional: "true" hides every tool that writes to your diary.
bunx wrangler secret put READ_ONLY
```

| Secret           | Without it                                                                                        | With it                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `ALLOWED_EMAILS` | Nobody can sign in                                                                                | Only listed emails reach Yazio's login; others are refused before their password is sent |
| `TOKEN_SECRET`   | Tokens are readable base64 holding your Yazio session, and anyone can mint one the Worker accepts | Tokens are AES-256-GCM sealed: unreadable, and only ones this Worker issued are accepted |
| `READ_ONLY`      | All 15 tools                                                                                      | The 9 reading tools only; fewer tool descriptions in the model's context                 |

Changing `TOKEN_SECRET` invalidates every token already issued, so you reconnect the connector once.

<details>
<summary>Or from a terminal</summary>

```bash
bun install
```

```bash
bunx wrangler login
```

```bash
bun run deploy
```

</details>

### 3. Add it to Claude

Settings → Connectors → **Add custom connector**:

- **URL** — `https://yazio-mcp.<your-subdomain>.workers.dev`
- **OAuth Client ID** — your **Yazio email**
- **OAuth Client Secret** — your **Yazio password**

Claude then runs the OAuth flow by itself. There is no login page and none is needed: those two
fields already are the credentials. The Worker exchanges them with Yazio for Yazio's own 48-hour
token, hands that back to Claude, and keeps neither.

Your password is not sent only once, though. Claude stores it as the connector's client secret and
sends it again with every renewal, about every 48 hours; the Worker signs in to Yazio again with it
rather than spending Yazio's refresh grant (see [Security](#security) for why).

### Or add it to ChatGPT

Custom connectors in ChatGPT need **Developer mode**, which is available on Pro, Business,
Enterprise and Edu plans.

1. Settings → Apps & Connectors → Advanced settings → turn on **Developer mode**.
2. Back in Apps & Connectors, **Create** a connector:
   - **MCP Server URL** — `https://yazio-mcp.<your-subdomain>.workers.dev`
   - **Authentication** — **OAuth**
3. Open the OAuth advanced settings and fill in the client yourself — the connector does not offer
   dynamic registration, so ChatGPT will not do it for you:
   - **Client ID** — your **Yazio email**
   - **Client Secret** — your **Yazio password**
4. Tick that you trust the connector, then **Create**. ChatGPT runs the OAuth flow and comes back
   connected.

To use it in a chat, pick it from the **+** menu → Developer mode. ChatGPT asks for confirmation
before each write (logging food, deleting entries); reads go through without asking.

### Or add it to Codex

```bash
codex mcp add yazio --url https://yazio-mcp.<your-subdomain>.workers.dev --oauth-client-id you@example.com --oauth-client-secret 'your-yazio-password'
```

```bash
codex mcp login yazio
```

Codex keeps the secret in `~/.codex/config.toml`, so keep that file private.

### Signed up with Apple or Google?

The connector signs in with a Yazio email and password. An account created with **Sign in with
Apple** or Google has no password yet, but you can give it one without losing anything:

1. **Find the email Yazio knows you by.** With Apple's _Hide My Email_ it is a relay address ending
   in `@privaterelay.appleid.com`, not your real one. On an iPhone: Settings → your name → **Sign in
   with Apple** → Yazio (or search Yazio in the Passwords app).
2. **Ask for a reset** on Yazio's [forgot password page](https://www.yazio.com/en/app/account/forgot-password)
   with that address. Apple forwards the email to your real inbox.
3. **Set a password** from the link in that email.
4. **Use the relay address everywhere the connector wants your email**: `ALLOWED_EMAILS`, the OAuth
   Client ID, and `YAZIO_EMAIL` for the local scripts. Your real address will be refused.

## Tools

| Tool                      | Writes | What it does                                                                                   |
| ------------------------- | ------ | ---------------------------------------------------------------------------------------------- |
| `search_products`         |        | Search the Yazio catalogue. Returns ids, kcal and macros per 100 g/ml, default portion         |
| `get_product`             |        | One product in full, with every portion size Yazio knows for it                                |
| `get_recent_products`     |        | What you eat regularly for a meal, with your usual portion                                     |
| `list_my_products`        |        | The foods you created yourself                                                                 |
| `create_product`          | ✓      | Add a food Yazio does not have, private to you, and get its `product_id` back                  |
| `delete_product`          | ✓      | Take one of your own foods off your list                                                       |
| `log_food`                | ✓      | Write products into the diary — a whole meal in one call                                       |
| `quick_add_food`          | ✓      | Log calories with no product behind them, the app's Quick Add                                  |
| `list_food_log`           |        | The day's diary by meal, with the `entry_id` to delete a row and the `product_id` to repeat it |
| `delete_food_log_entries` | ✓      | Remove one or more entries by `entry_id`                                                       |
| `get_daily_summary`       |        | Eaten versus goal for a day, or a day-by-day table plus averages (up to 31 days)               |
| `get_nutrient_history`    |        | One nutrient day by day: fibre, sugar, salt, minerals, vitamins C, D and B12                   |
| `log_water`               | ✓      | Set the day's water total in millilitres                                                       |
| `list_exercises`          |        | Workouts logged for a day and what they burned                                                 |
| `get_goals`               |        | Calorie, macro, water and step targets, diet split, restriction, current and target weight     |

With `READ_ONLY` set, the six tools marked ✓ are not offered at all.

Micronutrients are only as complete as Yazio's own data: many generic foods, and meals logged by
photo, carry no vitamin values, so `get_nutrient_history` can read zero for a day you did eat them.

Every write answers with the macros of that meal, the day's totals so far and the calories left, so
Claude can report them back without a second call.

## Security

- **Your Yazio password goes to whoever runs the Worker.** Yazio offers third parties no OAuth,
  only a password grant, so there is no way around it. Deploy your own Worker rather than trusting
  someone else's, and use a Yazio password you use nowhere else.
- **`ALLOWED_EMAILS` closes the login proxy.** `/token` forwards credentials to Yazio's password
  grant, so an open Worker lets anyone test passwords for any Yazio account through your Cloudflare
  addresses. The allowlist is checked at `/authorize` and again at `/token`, before anything reaches
  Yazio. Rate limits remain as a second line: 10 requests a minute per IP on `/token`, 60 a minute
  per session on the MCP endpoint. Both are per Cloudflare location and fail open, so they are a
  ceiling, not a guarantee.
- **`TOKEN_SECRET` protects the tokens.** The access token carries your Yazio session, refresh token
  included. Without the secret it is plain base64: anyone who sees it can use your account until it
  expires, and anyone can mint a token the Worker accepts, using it to reach their own Yazio account
  through yours. With it, tokens are sealed with AES-256-GCM, and access and refresh tokens cannot
  be swapped for each other.
- **Nothing is stored.** No database, no credential logging. The password exists in the Worker only
  for the duration of one `/token` request. Cloudflare's observability is on in `wrangler.jsonc`,
  so request URLs land in your Worker logs; the `/authorize` URL includes your email.
- **The product cache is shared, so it holds catalogue products only.** It is keyed by product id
  alone; a private product placed in it could be read by any other user of the same Worker who knew
  its id. Private products are never cached.
- **Tool output is untrusted text.** Product names come from Yazio's crowd-sourced catalogue and reach
  the model verbatim. `READ_ONLY` limits what a prompt injection hidden in one could make the model do.
- **The Yazio API is unofficial** (`https://yzapi.yazio.com/v20`) and can change without notice. It
  gates writes on the client's user agent — a request that does not look like the Android app is
  refused with `version_blocked`, so `src/yazio/api.ts` sends the app's own.
- **A Yazio refresh invalidates every access token on the account**, not just the one it replaces —
  including the session on your phone, and the phone's own refresh kills this one. Two things follow.
  The connector never calls Yazio's refresh grant: it signs in again instead, which disturbs nothing.
  And when Yazio does turn a session down mid-call, the Worker answers `401` with
  `WWW-Authenticate`, so Claude renews and retries by itself rather than leaving you to reconnect.
- **Use it for your own account.** The connector presents itself to Yazio as the Android app (user
  agent and the app's public OAuth client) because Yazio refuses other clients. Yazio has not
  endorsed it and may block it, and running it may not sit well with Yazio's terms. It is meant for
  people reading their own diary, not for a hosted service.

## Limitations

- A food you create is yours alone and can be logged straight away, but it does not turn up in the
  Yazio app's own search until the app rebuilds its catalogue. Nothing here can force that, which is
  what `list_my_products` is for.
- Deleting one of your foods takes it off your list; diary entries already logged with it keep
  their calories, as they do in the app.
- Recipe portions are counted but not described — `list_food_log` says so on its own line. They
  still count towards `get_daily_summary`.
- Energy is always kcal; portions are grams or millilitres, whichever the product uses.
- `log_water` sets the day's total rather than adding to it, which is all Yazio offers.
- Exercise is read-only: `list_exercises` shows what is there, nothing writes to it.

## Development

```bash
bun run dev
```

```bash
bun test
```

```bash
bun run smoke
```

```bash
bun run check
```

```bash
bun run lint
```

- `bun test` — units: dates, nutrient maths, portion resolution, rendering, and the exact requests
  the Yazio client sends.
- `bun run smoke` — every service path against a live account: searches, logs one test entry, reads
  the diary, **deletes the entry again**.
- `bun run check` — the whole path claude.ai walks: discovery documents, the OAuth flow with PKCE,
  then MCP over HTTP with the resulting token. Covers the failure cases too (no token, tampered
  token, foreign `redirect_uri`, wrong password, someone else's code, wrong `code_verifier`) and
  prints exactly the text a model would see. It finishes by bursting `/token` until the rate
  limiter refuses it, which spends that IP's budget — **wait a minute between runs**. Pass a URL to
  check a deployed Worker.
- `bun run lint` — prettier, eslint, tsc and knip.

`wrangler dev` needs Node even when everything else runs on Bun. On a Bun-only machine:
`bun add -d node-linux-x64` (or the package for your platform) and put its `bin` on `PATH`.

Both live scripts need `YAZIO_EMAIL` and `YAZIO_PASSWORD` in the environment or in a gitignored
`.env`. Liveness check: `GET /health`.

`wrangler dev` reads the Worker's own secrets from `.dev.vars`, which is gitignored: copy
`.dev.vars.example` and put that same email in `ALLOWED_EMAILS`, or `bun run check` is refused at
`/authorize`.
