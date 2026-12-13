# Deploying Minuvo (issue #11)

Owner: **architect** (document), operator: the user. Design: `docs/ARCHITECTURE.md` §21. Decisions and hosting
options: `docs/DECISIONS.md` §9. **No paid service is chosen here.** Creating a server, a domain, an email account or
storage that costs money needs the user's approval first (DECISIONS §9.3, §9.10).

Examples use `app.example.com` for the public host and `/opt/minuvo`, `/var/lib/minuvo`, `/etc/minuvo` as paths.
Replace them. Never put real secrets into this repository.

---

## 1. Topology

```
                  Internet
                     │  :443 HTTPS + WSS (HTTP :80 → 301 to HTTPS)
           ┌─────────▼──────────────────────────────┐
           │ Reverse proxy (Caddy or nginx)          │  TLS certificates (Let's Encrypt)
           │  - WebSocket upgrade on /ws             │  blocks /api/metrics
           │  - idle timeout ≥ 75 s (we use 3600 s)  │  sets X-Forwarded-For
           └─────────┬──────────────────────────────┘
                     │ http://127.0.0.1:8787  (loopback only)
           ┌─────────▼──────────────────────────────┐
           │ Node 22 backend (systemd: minuvo)       │  one process, all live meetings in memory
           │  frontend/dist, /api, /ws, /healthz,    │
           │  /readyz                                │
           └──┬──────────────┬──────────────────────┘
              │              │ outbound HTTPS/WSS only
   /var/lib/minuvo/data      ├──► Soniox (speech-to-text)
     minuvo.db (+ -wal)      ├──► Anthropic (translation, notes)
   /var/lib/minuvo/backups   ├──► SMTP provider (share emails, optional)
     daily VACUUM INTO copy  └──► Notion / Google (only when a user connects them)
              │
              └──► off-host encrypted copy (operator's storage)
```
One VM (2 vCPU / 4 GB is enough for tens of concurrent meetings). Inbound firewall: 22 (SSH, keys only, ideally
restricted to your IP), 80, 443. Port 8787 is never exposed: the backend binds `127.0.0.1`.

## 2. Server preparation

1. OS: a current Debian/Ubuntu LTS with unattended security upgrades on.
2. Node.js **22.13 or newer** (`node:sqlite` without a flag, FTS5 included; the migration test checks FTS5).
3. Optional for PDF export: Chromium headless shell and its system libraries
   (`npx playwright install --with-deps chromium-headless-shell`, or the distro Chromium + `PDF_CHROMIUM_PATH`).
   Without it, PDF answers 503 and DOCX/ZIP still work.
4. A system user without login: `useradd --system --home /var/lib/minuvo --shell /usr/sbin/nologin minuvo`.
5. Folders: `/opt/minuvo/releases/` (code, owned by root, readable by minuvo), `/var/lib/minuvo/{data,backups}`
   (owned by minuvo, mode 700), `/etc/minuvo/minuvo.env` (root:minuvo, mode 640).
6. Clock: NTP on (UTC days drive the cost guard and daily limits).

## 3. Environment (production)

Secrets live **only** in `/etc/minuvo/minuvo.env` (or the platform's secret store). Never in the repository, never in
a log, never in a shell history (edit the file, don't `export KEY=…`). The backend's own `.env` loading is not used
on the server: systemd passes the file as the environment.

| Variable | Production value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Turns on the startup check (ARCHITECTURE §21.2): the server refuses to start with unsafe settings |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | Behind the local proxy. A non-loopback `HOST` is a startup warning (W7, ARCHITECTURE §21.2) |
| `PUBLIC_BASE_URL` | `https://app.example.com` | Origin only; makes the cookie `Secure`, sends HSTS |
| `ALLOWED_ORIGINS` | `https://app.example.com,chrome-extension://<published id>` | Must contain the `PUBLIC_BASE_URL` origin. Remove the dev extension id. Entries are origins only: a path is refused. http(s) entries are normalised (lower-case host, default port and trailing slash dropped) |
| `TRUST_PROXY` | `loopback` | The proxy runs on the same machine. An entry with prefix `/0` (`0.0.0.0/0`, `::/0`) is refused in production (P14), naming the variable only. P14 does not catch split full ranges such as `0.0.0.0/1` + `128.0.0.0/1`: list only your proxy addresses |
| `AUTH_REQUIRED` | `true` | Required |
| `REQUIRE_CONSENT` | empty or `true` | `false` is refused in production |
| `MOCK_MODE` | `false` | `true` is refused |
| `SONIOX_API_KEY` | secret | Soniox Console → project → API keys. For EU processing use an EU-region project and `SONIOX_WS_URL=wss://stt-rt.eu.soniox.com/transcribe-websocket` (DECISIONS §9.6, to verify) |
| `ANTHROPIC_API_KEY` | secret | platform.claude.com → Settings → API keys. Use a dedicated workspace for Minuvo |
| `DATA_DIR` | `/var/lib/minuvo/data` | `DATABASE_PATH` defaults to `<DATA_DIR>/minuvo.db` |
| `STORAGE_BACKEND` | `db` | `files` only as an emergency rollback (§8) |
| `SESSION_RETENTION_DAYS` | the value in the privacy notice (e.g. 365) | Empty = keep forever (startup warning) |
| `DAILY_COST_LIMIT_USD` | e.g. `20` | Required. The user decides the amount (DECISIONS §9.4) |
| `SESSION_LIMIT`, `USER_SESSION_LIMIT`, `USER_DAILY_MINUTES`, `WS_CONNECTIONS_PER_IP`, `PAIRING_RATE_LIMIT_IP_MAX` | defaults 5 / 2 / 480 / 20 / 10 | Raise `SESSION_LIMIT` after the load check (§10) |
| `METRICS_TOKEN` | random ≥ 32 chars with no whitespace, or empty | Empty = metrics only from the server itself: `curl` to `127.0.0.1` with no proxy headers. Whitespace is a config error |
| `BACKUP_DIR`, `BACKUP_KEEP` | `/var/lib/minuvo/backups`, `14` | |
| `LOG_LEVEL` | `info` | `debug` is refused (it logs transcript text) |
| `TOKEN_ENCRYPTION_KEY` | secret, 32 random bytes | Only for Notion/Google/Slack/webhooks. **Keep a copy in a password manager**: losing it makes stored connections unreadable; it is not in the DB backup |
| `OAUTH_REDIRECT_BASE_URL` | empty (= `PUBLIC_BASE_URL`) or https | Register `<base>/api/integrations/<provider>/callback` at Notion/Google |
| `SMTP_URL`, `EMAIL_FROM` | secret, `"Minuvo <notes@example.com>"` | Port 587 (STARTTLS) or `smtps://`; see §9 |

Everything else keeps the defaults of `docs/env.example`.

## 4. TLS and reverse proxy

Requirements for any proxy: TLS 1.2+, HTTP→HTTPS redirect, WebSocket upgrade on `/ws`, **idle/read timeout ≥ 75 s**
for `/ws` (the client pings every 10 s and the server every 15 s, so 3600 s is safe and survives short stalls),
`X-Forwarded-For` set by the proxy, no response buffering on `/ws`, `/api/metrics` refused. Security headers come from
the backend (ARCHITECTURE §21.5): **do not add CSP/HSTS in the proxy** (duplicates).

### 4.1 Caddy (recommended)
`/etc/caddy/Caddyfile`:
```caddyfile
{
	email ops@example.com            # Let's Encrypt account contact (use a role address)
}

app.example.com {
	@metrics path /api/metrics
	respond @metrics 404

	encode zstd gzip

	reverse_proxy 127.0.0.1:8787 {
		# Caddy sets X-Forwarded-For itself and drops client-sent values (no trusted_proxies configured).
		flush_interval -1          # stream responses (account export, WS) without buffering
		stream_close_delay 10m     # a config reload keeps open WebSockets for up to 10 min
	}
}
```
Caddy obtains and renews the certificate automatically (ports 80 and 443 must be reachable) and proxies WebSockets
without extra settings; it has no idle timeout on upgraded connections.

### 4.2 nginx (alternative)
```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    listen 80;
    listen [::]:80;
    server_name app.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;   # certbot
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 1m;
    server_tokens off;

    location = /api/metrics { return 404; }

    location = /ws {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 300s;      # PDF export (≤ 20 s), streamed account export
        proxy_buffering off;
    }
}
```
`$proxy_add_x_forwarded_for` appends to a client-sent header; the backend reads the list from the right and stops at
the first address that is not in `TRUST_PROXY` (ARCHITECTURE §21.4), so spoofed entries are ignored.
`nginx -s reload` keeps established WebSockets on old workers until they close; a full restart drops them (clients
resume, §10).

### 4.3 Check
- `curl -sI https://app.example.com/` shows `strict-transport-security`, `content-security-policy`,
  `x-content-type-options: nosniff`, `referrer-policy: no-referrer`.
- `curl -s -o /dev/null -w '%{http_code}' https://app.example.com/api/metrics` → `404`.
- Open the app, start a meeting, watch the status pill stay green for 5 minutes of silence (idle timeout check).
- `curl -s -o /dev/null -w '%{http_code}' https://app.example.com/assets/<name>.js.map` → `404` (source maps are not
  served in production). Non-HTML assets carry no `content-security-policy` header.
- The CSP browser check ran over `http`, so `strict-transport-security`, `upgrade-insecure-requests` and the `wss://`
  entry in `connect-src` must be checked on the real host (no `securitypolicyviolation` events, mobile and desktop).

## 5. Process manager (systemd) and SIGTERM drain

`/etc/systemd/system/minuvo.service`:
```ini
[Unit]
Description=Minuvo backend
After=network-online.target
Wants=network-online.target

[Service]
User=minuvo
Group=minuvo
WorkingDirectory=/opt/minuvo/current/backend
EnvironmentFile=/etc/minuvo/minuvo.env
ExecStart=/opt/minuvo/current/node_modules/.bin/tsx src/main.ts
KillSignal=SIGTERM
TimeoutStopSec=45
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/minuvo
# PDF export: Chromium's sandbox may need user namespaces; if PDFs fail, check the journal before relaxing anything.

[Install]
WantedBy=multi-user.target
```
`systemctl enable --now minuvo`. A configuration error (§21.2) stops the start with a message naming the variable:
`journalctl -u minuvo -n 20`.

**What SIGTERM does** (ARCHITECTURE §8 "Server shutdown", §21.11): `/readyz` turns 503 and new WebSocket upgrades are
refused; every running meeting ends with reason `server_shutdown` (transcript and notes state saved, clients see
"The meeting ended because the server stopped."); sockets close with 1001; export jobs get ≤ 5 s; the usage ledger
flushes; the DB closes. A safety exit fires after 30 s; `TimeoutStopSec=45` leaves room for it.

## 6. Backups and restore

### 6.1 Daily backup
`/etc/systemd/system/minuvo-backup.service` + `.timer`:
```ini
# minuvo-backup.service
[Service]
Type=oneshot
User=minuvo
WorkingDirectory=/opt/minuvo/current/backend
EnvironmentFile=/etc/minuvo/minuvo.env
ExecStart=/usr/bin/npm run db:backup
# minuvo-backup.timer
[Timer]
OnCalendar=*-*-* 03:15:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
```
`npm run db:backup -w backend` (ARCHITECTURE §21.14) writes `BACKUP_DIR/minuvo-<YYYYMMDD-HHMMSS>Z.db` with
`VACUUM INTO` from its own process (the server keeps running), runs with `umask 077`, fsyncs the temp file before the rename, verifies it and keeps the newest `BACKUP_KEEP`.
Exit code 1 = failed: let the timer's failure reach you (e.g. `OnFailure=` to a mail/notification unit).

**Windows hosts:** `umask 077` and the `chmod 600` / `0o700` modes do not apply on Windows (no POSIX permission bits;
the backup files stay readable by anyone who can read the folder). Protect `BACKUP_DIR` with NTFS ACLs instead:
owner-only (the service account, plus SYSTEM/Administrators if required), inheritance disabled, e.g.
`icacls <BACKUP_DIR> /inheritance:r /grant:r "<service account>:(OI)(CI)F"`.

### 6.2 Off-host copy
Copy the newest file off the server daily, **encrypted** (e.g. `restic backup /var/lib/minuvo/backups` to the
storage the user approves, or `age` + `rclone`). Keep 30 daily + 12 monthly. Backups contain meetings, names and
emails: the encryption key lives in a password manager, not on the server. A meeting a user deletes stays in backups
until they rotate out (≤ 30 days daily, monthly copies ≤ 12 months unless the user chooses shorter): the privacy notice
must say so (`PRIVACY-DRAFT.md`). `TOKEN_ENCRYPTION_KEY` is not in the backup; keep it separately.

### 6.3 Restore
1. `systemctl stop minuvo`
2. `mv /var/lib/minuvo/data/minuvo.db{,-wal,-shm} /var/lib/minuvo/data/broken-$(date -u +%Y%m%dT%H%M%SZ)/` (keep them)
3. `cp /var/lib/minuvo/backups/minuvo-<stamp>Z.db /var/lib/minuvo/data/minuvo.db && chown minuvo: … && chmod 600 …`
4. `sudo -u minuvo npm run db:verify -w backend -- /var/lib/minuvo/data/minuvo.db` → exit 0, prints schema version and counts. A wrong path prints `file not found` and exits 1 (verify never creates the file)
5. `systemctl start minuvo`, then `curl -s http://127.0.0.1:8787/readyz` → `ready`; log in and open a recent meeting.
If the backup's schema version is older than the code, the server migrates it at start (forward only).

### 6.4 Restore drill (monthly, and before launch)
On the server or a laptop: restore the latest off-host copy into a temp folder, run `db:verify`, start the app with
`DATABASE_PATH=<temp>/minuvo.db PORT=0 MOCK_MODE=true NODE_ENV=` and check that the meeting list and one transcript
load. Note date, file, duration and result in the ops log. The automated version of this drill is a QA test
(`tests/test/backup-restore.test.ts`).

## 7. Deploy and rollback

### 7.1 Release layout
`/opt/minuvo/releases/<git-sha>/` per release, `/opt/minuvo/current` → symlink to the running one.

### 7.2 Deploy
1. On the server: `git clone`/`git fetch` the release into a new folder; `npm ci` (dev dependencies are needed: the
   backend runs with `tsx`); `VITE_AUTH_MODE=api npm run build:prod` (builds `frontend/dist`; refuses mock auth).
2. `npm test` in that folder (mock mode, no network) must pass.
3. Pick a quiet time. Check running meetings:
   `curl -s -H "Authorization: Bearer $METRICS_TOKEN" http://127.0.0.1:8787/api/metrics | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const m=JSON.parse(s).sessions;console.log(m.active+m.detached+m.ending)})"`
   Wait until it prints 0 (or accept that running meetings end with their transcripts saved).
4. Pre-deploy backup: `sudo -u minuvo npm run db:backup -w backend` (from the **current** release).
5. Switch: `ln -sfn /opt/minuvo/releases/<sha> /opt/minuvo/current && systemctl restart minuvo`.
   Downtime is the restart (a few seconds; migrations and the legacy import run before listening).
6. `curl -s http://127.0.0.1:8787/readyz` → ready; open the app; start and stop a short meeting.

### 7.3 Rollback
- **Code:** point `current` back to the previous release and `systemctl restart minuvo`. Migration `006_usage` is additive: the previous release ignores the usage tables.
  Migration `007_search_scope` is not: it rebuilds the search index with an owner scope column, so rolling back past it
  means restoring the pre-deploy backup (§6.3). Rule for future releases: a migration that the previous release cannot read must be
  named in the release notes, and its rollback is "restore the pre-deploy backup" (§6.3, data since the deploy is lost).
- **Storage switch (#6):** `STORAGE_BACKEND=files` brings back folder storage for one release. In production it
  disables past meetings, search, account deletion and account export (GDPR/KVKK rights!), so use it only as a short
  emergency step; switching back to `db` imports the folders written meanwhile (ARCHITECTURE §20.9).
- **Config:** keep the previous `/etc/minuvo/minuvo.env` as `minuvo.env.prev` when changing it.

## 8. Monitoring and alerts

- **Liveness** `GET /healthz` (200 while the process runs) and **readiness** `GET /readyz` (503 while draining or when
  the DB fails). Platform or uptime checks use `https://app.example.com/healthz` from outside every 1–5 min.
- **Metrics** `GET /api/metrics` (loopback without proxy headers, or `Authorization: Bearer $METRICS_TOKEN`): running sessions,
  `pipelineMs` p50/p95, STT reconnects, error codes, HTTP status classes, today's cost estimate, event-loop delay p95.
  No personal data. Watch: `pipelineMs.p95 > 3000`, `process.eventLoopDelayP95Ms > 100`, `cost.limitReached`.
- **Logs** (JSON lines in the journal, no meeting text at `info`): alert on `"level":"error"` lines, especially
  `"msg":"daily cost limit reached"`, and on `"msg":"daily cost at 80%"` as an early warning. Example:
  `journalctl -u minuvo -o cat --since -10min | grep -E '"level":"error"'` from a cron job, or ship the journal to the
  log tool the user picks.
- Provider dashboards: set usage alerts/budgets in the Soniox Console and the Claude Console as a second guard.

## 9. Email domain: SPF, DKIM, DMARC checklist (issue #9)
Use a sending subdomain (e.g. `mail.example.com` or the provider's bounce domain) so the main domain's mail is not
affected. The provider (DECISIONS §9.10, pending approval) gives the exact values.
- [ ] **SPF**: one TXT record on the sending domain, e.g. `v=spf1 include:<provider's SPF domain> -all`. Only one SPF
      record per name; stay under 10 DNS lookups.
- [ ] **DKIM**: publish the provider's public key (TXT or CNAME at `<selector>._domainkey.<domain>`); turn signing on in
      the provider; 2048-bit keys.
- [ ] **DMARC**: TXT at `_dmarc.<domain>`: start with `v=DMARC1; p=none; rua=mailto:dmarc@example.com; adkim=s; aspf=s`,
      watch reports for 2–4 weeks, then `p=quarantine`, later `p=reject`.
- [ ] `EMAIL_FROM` uses the authenticated domain; the provider's custom return-path/bounce domain is set (SPF alignment).
- [ ] Test: send a share email to a Gmail and an Outlook address; "Show original" must show `SPF: PASS`, `DKIM: PASS`,
      `DMARC: PASS`.
- [ ] Reverse DNS / PTR is the provider's job (we never send from the VM itself; port 25 outbound can stay closed).

## 10. Load check (manual, mock mode) — acceptance item of issue #11

Goal: N concurrent meetings stay healthy and **resume after a proxy restart**; numbers go into the PR.
Script (QA): `tests/scripts/load-check.ts`, run with `npx tsx tests/scripts/load-check.ts [options]`.

1. Start the backend in mock mode with limits that allow the test (all clients share one IP):
   `MOCK_MODE=true AUTH_REQUIRED=false SESSION_LIMIT=60 USER_SESSION_LIMIT=60 WS_CONNECTIONS_PER_IP=200
   TRUST_PROXY=loopback DAILY_COST_LIMIT_USD= npm run start -w backend` (or let the script start it in-process).
2. Proxy: either the script's built-in TCP proxy (default; it can be killed and restarted from the script), or a real
   local Caddy/nginx with the configs of §4 pointed at the backend (`--url wss://localhost:8443/ws --proxy external`,
   then restart the proxy by hand when the script says so).
3. Run: `--sessions 10,25,50 --minutes 3 --restart-after 60s --down-for 5s`. Each client streams 100 ms PCM frames in
   real time (silence is fine: the mock STT produces scripted sentences from the audio duration), keeps its
   `resumeToken`, and after the proxy restart reconnects with backoff and sends `session.resume`.
4. The script prints per N: sessions started/refused, resumed OK / failed, time to resume p50/p95, `pipelineMs`
   p50/p95 (from `translation.final`), finals per session before/after the restart (no gap other than audio not sent
   while down, no duplicate segment ids), backend RSS and event-loop delay p95 (from `/api/metrics`), errors by code.
5. Pass criteria (mock): 100 % resumed; `pipelineMs` p95 < 3000; event-loop delay p95 < 100 ms; no `error` log lines.
   Copy the table into the PR and set `SESSION_LIMIT` in production with headroom below the largest passing N.

**Results (mock mode, built-in proxy, 5 s outage)**

| N (sessions) | Resumed | Duplicate / missing finals | pipelineMs p95 (outage removed) | Resume p95 | RSS peak | Event-loop p95 |
|---|---|---|---|---|---|---|
| 10 | 100 % | 0 | 681 ms | 1803 ms | 211 MB | ≤ 22 ms |
| 25 | 100 % | 0 | 1029 ms | 1506 ms | 208 MB | ≤ 22 ms |
| 50 | 100 % | 0 | 1687 ms | 1611 ms | 228 MB | ≤ 22 ms |

The external-proxy path was tested only with the bundled tcp-proxy CLI, not with Caddy or nginx; a run with the real
proxy of §4 is still open. `pipelineMs` figures exclude outage time (ARCHITECTURE §21.17 (a)).

## 11. Chrome extension in production (not part of #11)
The published extension needs `https://app.example.com/*` in `host_permissions`, the production server URL, and its
Store id in `ALLOWED_ORIGINS`. Building and publishing it is out of scope for #11 (integration role, Store submission).

## 12. Launch checklist
- [ ] Hosting, domain, email provider, backup storage approved by the user (money).
- [ ] Privacy notice and terms reviewed by the user/lawyer and published (`PRIVACY-DRAFT.md` is a draft).
- [ ] Soniox EU region decision taken (DECISIONS §9.6); Anthropic workspace created; provider budgets/alerts set.
- [ ] `/etc/minuvo/minuvo.env` complete; server starts with `NODE_ENV=production` (startup check passes).
- [ ] §4.3 header checks and the CSP browser check (plan task Q4) pass on the real host.
- [ ] Backup timer active, first off-host copy done, restore drill done once (§6.4).
- [ ] Load check numbers recorded (§10); `SESSION_LIMIT` and `DAILY_COST_LIMIT_USD` set.
- [ ] SPF/DKIM/DMARC pass (§9).
- [ ] Uptime check on `/healthz` and an alert on `daily cost limit reached` in place (§8).
