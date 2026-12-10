# SanSteps

A lightweight, self-hosted activity dashboard for Android Health Connect. Track daily steps, walking distance, goal progress and today's recorded step intervals using a Python backend and a responsive React frontend.

SanSteps receives activity data through webhooks from a compatible Android Health Connect webhook application. It does not connect directly to wearable devices or require a separate Node.js production server.

This API Specially Built for **Health Connect to Webhook <https://github.com/mcnaveen/health-connect-webhook>**  

## Features

- Daily step and distance tracking with a rolling 30-calendar-day history.
- Responsive progress ring with 8,000-step and 10,000-step goals, compact number formatting and goal streaks.
- Activity analytics for 7, 14 and 30 days, with interactive charts.
- Today's step timeline with 96 interactive 15-minute activity blocks and paginated raw records.
- Separate daily aggregate and raw step synchronization, with duplicate prevention and stale-update protection.
- Light, Dark and AMOLED themes, Geist Mono typography and responsive navigation.
- Automatic data refresh every 60 seconds and manual refresh.
- Automatic database retention and scheduled cleanup with failure recovery.
- Bearer-token-protected webhook endpoints and SQLite storage.

## Architecture

```mermaid
flowchart TD
    A[Wearable / fitness app] --> B[Android Health Connect]
    B --> C[Health Connect webhook app]
    C -->|HTTPS POST + Bearer token| D[Cloudflare Edge]
    H[Web browser] -->|HTTPS| D
    D <-->|Cloudflare Tunnel| E[cloudflared]
    E <-->|Local HTTP| F[FastAPI / Uvicorn]
    F <-->|Read / UPSERT / prune| G[(SQLite)]
    F -->|Static frontend + JSON APIs| E
```

Cloudflare Tunnel is optional for local use. In production, FastAPI serves both the built frontend and the API from the same origin.

## Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS, CSS, Geist Mono |
| Server state | TanStack Query |
| Charts | Recharts  |
| Icons | Lucide React |
| Backend | Python, FastAPI, Uvicorn |
| Database | SQLite, WAL mode |
| Configuration | python-dotenv |
| Deployment | Linux, systemd, optional Cloudflare Tunnel |

## Requirements

- Python 3.10 or newer.
- Node.js 22 or newer (a supported LTS release is recommended).
- npm or pnpm for building the frontend.
- Android device with Health Connect and a compatible webhook app capable of sending daily aggregates and raw steps as JSON.
- A Linux VPS or local computer. A 1 or 2 GB VPS is a reasonable starting point for personal use; actual memory usage depends on upload sizes and concurrent traffic.

## Installation

Clone or download this repository, then open its root directory. The clone URL below is a placeholder; replace it with the actual GitHub repository URL.

```bash
git clone https://github.com/mskian/sansteps.git
cd sansteps
```

### 1. Backend setup

On Debian or Ubuntu, install Python and its virtual environment support if needed. Ensure your Python version meets the requirements above.

```bash
sudo apt update
sudo apt install python3 python3-venv
python3 -m venv .venv
.venv/bin/python -m pip install fastapi uvicorn python-dotenv
```

### 2. Environment configuration

```bash
cp .env.example .env
chmod 600 .env
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Edit `.env` and paste the generated token:

```dotenv
WEBHOOK_TOKEN=YOUR_GENERATED_RANDOM_TOKEN
DB_PATH=data/activity.db
```

| Variable | Description |
| --- | --- |
| `WEBHOOK_TOKEN` | Required secret for incoming webhook requests. At least 24 characters; use a randomly generated token. |
| `DB_PATH` | SQLite database path. Defaults to `data/activity.db`. |

Do not commit `.env`, database files or real webhook payloads to GitHub. The backend creates the database and tables automatically at startup.

### 3. Build the frontend

```bash
cd frontend
npm install
npm run build
cd ..
```

Alternatively, use `pnpm install` and `pnpm build`. Use one package manager consistently and commit its lockfile for reproducible builds.

### 4. Start SanSteps

```bash
.venv/bin/uvicorn app:app --host 127.0.0.1 --port 5001 --workers 1 --no-server-header
```

Open `http://127.0.0.1:5001` on the same computer. For a remote VPS, use an SSH tunnel or the Cloudflare deployment instructions below. For trusted LAN access only, bind to `0.0.0.0` and restrict the firewall to trusted clients.

## Android webhook configuration

Grant the webhook application permission to read Steps and Distance from Health Connect. Make sure the wearable or fitness application has already synchronized its activity into Health Connect.

Configure two manual synchronization profiles (exact setting names depend on your Android webhook app):

| Setting | Daily aggregates | Raw step timeline |
| --- | --- | --- |
| URL | `https://YOUR_DOMAIN/api/webhook` | `https://YOUR_DOMAIN/api/raw` |
| HTTP method | POST | POST |
| Content type | `application/json` | `application/json` |
| Data types | Steps and Distance | Steps only |
| Aggregation | Daily calendar totals | Raw / individual records |
| Date range | Last 30 days, including today | Today only |
| Time zone | Asia/Kolkata | Asia/Kolkata |
| Authorization | `Bearer YOUR_GENERATED_RANDOM_TOKEN` | Same token |

Add the custom HTTP header `Authorization` with the value `Bearer YOUR_GENERATED_RANDOM_TOKEN`. Use the same token as the backend `.env` file. Use HTTPS for internet-facing synchronization.

Send the daily aggregate sync first, then the raw step sync. Refresh the dashboard to see the latest data. SanSteps does not pull data from Health Connect automatically; the Android application must send it.

### Example daily payload

The following example uses today's IST date dynamically and sends a partial current-day aggregate. Replace the sample values with your actual data; running this command writes data to the database.

```bash
DAY=$(TZ=Asia/Kolkata date +%F)
NOW=$(TZ=Asia/Kolkata date +%FT%T%:z)
read -rsp 'Webhook token: ' TOKEN; echo
curl --fail-with-body -X POST http://127.0.0.1:5001/api/webhook \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"timestamp\":\"$NOW\",\"steps\":[{\"start_time\":\"${DAY}T00:00:00+05:30\",\"end_time\":\"$NOW\",\"count\":2983}],\"distance\":[{\"start_time\":\"${DAY}T00:00:00+05:30\",\"end_time\":\"$NOW\",\"meters\":2100}]}"
unset TOKEN
```

Run after midnight has passed. Historical daily aggregates must cover a full IST calendar day. Distance is ingested in meters and displayed in kilometers. Raw records should include `start_time`, `end_time`, `count` and, when available, `metadata.id`, `metadata.data_origin` and `metadata.last_modified_time`.

## Dashboard usage

| Page | Purpose |
| --- | --- |
| Home | Today's steps, distance, goal ring, streak and raw activity timeline |
| Analytics | Period totals, completed-day step averages, goal achievement and charts |
| History | 30-day activity history and goal status |
| Sync | Latest daily and raw synchronization summaries |

Use the refresh button to fetch new data immediately. Use the theme button to cycle through Dark, AMOLED and Light modes. Tap a timeline block to inspect its recorded activity.

Raw step intervals are independent of daily aggregates. Overlapping records from multiple sources can inflate timeline block counts; they are not used to calculate the authoritative daily step total. Missing data is not treated as zero. Today's data contributes to totals but is excluded from the completed-day average.

## API reference

| Method | Endpoint | Authentication | Purpose |
| --- | --- | --- | --- |
| GET | `/` | None | Dashboard |
| GET | `/api/activity` | None | Daily aggregates and sync summary |
| GET | `/api/raw` | None | Today's raw records and sync summary |
| POST | `/api/webhook` | Bearer token | Daily aggregate ingestion; compatible raw payloads may be auto-routed |
| POST | `/api/raw` | Bearer token | Raw step ingestion |
| GET | `/robots.txt` | None | Discourage crawler access |

Upload limits: 32 MiB per request, up to 100,000 records per metric array and two concurrent uploads per backend process. These are request limits, not a cumulative database quota or a rate limiter.

Common response codes: `401` invalid or missing token, `413` oversized request, `422` invalid payload, `503` temporarily unavailable database during ingestion.

## Data retention and cleanup

| Dataset | Retention |
| --- | --- |
| Daily steps and distance | Today plus the previous 29 calendar days |
| Daily sync summaries | Same 30-calendar-day window |
| Raw steps | Current IST calendar day only |
| Raw sync summaries | Current IST calendar day only |

Cleanup runs at startup, during ingestion, during activity API reads and at approximately 12:00:01 AM IST while the backend is running. If scheduled cleanup fails, the updated backend logs the exception and retries every 60 seconds until successful. No external cron job is needed. If the service is offline at midnight, startup cleanup removes expired records when it returns.

Daily aggregates are keyed by date and metric. Raw records are keyed by source and record ID, with an interval fallback. Older updates are rejected; invalid or missing raw modification timestamps fall back to the upload timestamp. Missing records in a later upload are not interpreted as deletions.

## Production deployment with systemd

The following example assumes the repository is installed at `/opt/sansteps`, the virtual environment and frontend have already been built there, and a dedicated service account is used. Adjust paths for your installation.

```bash
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin sansteps
sudo install -d -o sansteps -g sansteps -m 700 /opt/sansteps/data
sudo chown sansteps:sansteps /opt/sansteps/.env
sudo chmod 600 /opt/sansteps/.env
```

Ensure the service account can read the application, virtual environment and frontend files. If the account already exists, skip `useradd`.

Create `/etc/systemd/system/sansteps.service`:

```ini
[Unit]
Description=SanSteps
After=network.target

[Service]
User=sansteps
Group=sansteps
WorkingDirectory=/opt/sansteps
EnvironmentFile=/opt/sansteps/.env
ExecStart=/opt/sansteps/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 5001 --workers 1 --no-server-header --no-access-log
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/sansteps/data

[Install]
WantedBy=multi-user.target
```

this example standardizes production on port 5001. If `DB_PATH` is customized, adjust `ReadWritePaths` and permissions accordingly.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sansteps
sudo systemctl status sansteps
sudo journalctl -u sansteps -f
```

## Cloudflare Tunnel

Cloudflare Tunnel provides HTTPS access without exposing the backend port directly. Install `cloudflared` using the [official installation instructions](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/).

1. Create a tunnel in the Cloudflare Zero Trust dashboard and install its connector as a systemd service using the dashboard instructions.
2. Add a published application route for your domain, with service type HTTP and origin `127.0.0.1:5001`.
3. Verify the backend locally with `curl http://127.0.0.1:5001/api/activity` and test the public HTTPS domain.
4. Once the tunnel works, remove any public UFW rule for port 5001. Preserve SSH access and ensure the firewall is active with a default-deny incoming policy.

```bash
sudo ufw status numbered
sudo ufw delete allow 5001
sudo ufw status verbose
sudo systemctl status cloudflared
```

If localhost fails, check the configured origin URL and `sudo journalctl -u cloudflared -n 50 --no-pager`. If you retain `0.0.0.0`, ensure public access to the port is blocked and the tunnel still works. Cloudflare Tunnel does not require Caddy, Nginx or public inbound HTTP ports for this application.

Configure Cloudflare rate limiting and WAF rules where available, bypass caching for API responses, and avoid interactive browser challenges on webhook routes. Cloudflare Access can protect the dashboard and read APIs, but webhook clients must be able to satisfy any access policy applied to their routes.

## Security and privacy

The backend includes constant-time bearer-token comparison, parameterized SQL, request validation, upload limits, security headers, disabled interactive API documentation, SQLite secure deletion, trusted schema disabled and restrictive database permissions.

**Important:** The dashboard and GET APIs are unauthenticated by design. Anyone who can reach them can read your activity data unless you configure external access controls. Noindex headers and robots.txt are not privacy or authentication mechanisms. Cloudflare Tunnel alone does not make the dashboard private.

Use a strong unique token, HTTPS, restricted origin access and external rate limiting. Rotate exposed tokens, keep dependencies updated and avoid committing personal health data. SQLite secure deletion is not encryption at rest and does not guarantee immediate removal from WAL files, backups or storage snapshots. The application does not include a built-in API rate limiter or cumulative raw-record quota. This project has not been independently security audited.

## Local development

The supplied Vite configuration proxies `/api` to `127.0.0.1:5001`. Run the backend on that port for development, or update the proxy target to match your chosen port.

Terminal 1 (repository root):

```bash
.venv/bin/uvicorn app:app --host 127.0.0.1 --port 5001 --reload
```

Terminal 2:

```bash
cd frontend
npm install
npm run dev
```

Open the URL printed by Vite (typically `http://localhost:5173`).

## Testing and maintenance

```bash
cd frontend
npm run build or pnpm build
```

Back up the database before upgrades using SQLite's backup facility rather than copying a live WAL-mode database file alone. Preserve `.env` and `data/`, update the source, reinstall dependencies if needed, rebuild the frontend and restart the service.

## Project structure

```text
sansteps/
├── app.py
├── requirements.txt
├── .env.example
├── .gitignore
├── sansteps.service
├── README.md
└── frontend/
    ├── index.html
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    └── src/
        ├── main.tsx
        ├── style.css
        └── vite-env.d.ts
```

## Troubleshooting

| Problem | Check |
| --- | --- |
| Dashboard says build frontend first | Run the frontend build and verify `frontend/dist/index.html` exists. |
| Webhook returns 401 | Verify the bearer header and `.env` token; restart after changing the token. |
| Webhook returns 413 | Reduce the payload size below 32 MiB; check any upstream upload limits. |
| Webhook returns 422 | Check JSON structure, timestamp offsets and metric types. |
| Webhook returns 503 | Check database permissions, disk space, locks and service logs. |
| No raw activity | Send today's raw Steps profile, not daily aggregates. |
| Cloudflare returns 502 | Check the local backend, origin port, tunnel configuration and cloudflared logs. |
| Vite API requests fail | Match the backend port to the Vite proxy target. |

## Contributing

Issues and pull requests are welcome. Include reproduction steps for bug reports and remove tokens, personal activity data and other sensitive information from logs or screenshots.

## License

See the repository's LICENSE file if provided. No license is assumed by this README.
