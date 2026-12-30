# Deployment Guide: Oracle Cloud ARM (2 OCPUs / 12 GB RAM)

Designed to coexist **safely and silently** alongside The Moral Coalition's existing website and portal:

- **Typical RAM usage:** ~70–130 MB RSS (hard-capped at `512m` and `0.50` CPU in both Docker Compose and systemd).
- **Zero database/service conflicts:** binds only to `127.0.0.1:4100` and keeps all state inside `./data/` (`meridian.sqlite`, `media/`, `backups/`).
- **No firewall port changes needed** beyond existing HTTPS (`443`) handled by your existing Caddy or Nginx reverse proxy.

## Step 1: Prepare DNS

Add an `A` (and `AAAA` if IPv6) record pointing a dedicated subdomain to your Oracle Cloud server's IP, e.g.:

```text
social.themoralcoalition.org  ->  <ORACLE_VM_PUBLIC_IP>
```

## Step 2: Clone & Configure Environment

```bash
sudo mkdir -p /opt/meridian-social
sudo chown "$USER:$USER" /opt/meridian-social
git clone <YOUR_PRIVATE_GITHUB_REPO_URL> /opt/meridian-social
cd /opt/meridian-social

cp .env.example .env
chmod 600 .env
```

Generate three strong 32-byte secrets and paste them into `.env`:

```bash
node -e "console.log('ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log('SESSION_SECRET=' + require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log('MEDIA_SIGNING_SECRET=' + require('crypto').randomBytes(32).toString('base64'))"
```

Also set `PUBLIC_BASE_URL=https://social.themoralcoalition.org` and `COOKIE_SECURE=true`.

> **Critical:** Back up `.env` (especially `ENCRYPTION_KEY`) in a password manager. Without `ENCRYPTION_KEY`, encrypted OAuth tokens inside SQLite backups cannot be decrypted.

## Step 3A: Run with Docker Compose (Recommended)

```bash
mkdir -p data/media data/backups
sudo chown -R 1000:1000 data   # or match container user UID if customized
docker compose up -d --build
curl -s http://127.0.0.1:4100/api/health
```

*(Note: verify host Docker image builds cleanly on `aarch64`; no C++ native addons exist, so build is fast and reliable.)*

## Step 3B: Alternative Bare-Metal systemd (Zero Docker Overhead)

```bash
# Install Node.js 24 (ARM64) if not already installed, then:
sudo useradd --system --home /opt/meridian-social --shell /usr/sbin/nologin meridian
npm ci && npm run build
sudo chown -R meridian:meridian /opt/meridian-social/data
sudo cp deploy/meridian-social.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now meridian-social
curl -s http://127.0.0.1:4100/api/health
```

## Step 4: Add Reverse Proxy Rule (Without Touching Existing Sites)

- **If running Caddy:** append [deploy/Caddyfile.snippet](../deploy/Caddyfile.snippet) to `/etc/caddy/Caddyfile`, then run:
  ```bash
  sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
  ```
- **If running Nginx:** copy [deploy/nginx.conf.snippet](../deploy/nginx.conf.snippet) to `/etc/nginx/sites-available/meridian-social`, symlink to `sites-enabled`, test, reload, and issue TLS via Certbot:
  ```bash
  sudo ln -s /etc/nginx/sites-available/meridian-social /etc/nginx/sites-enabled/
  sudo nginx -t && sudo systemctl reload nginx
  sudo certbot --nginx -d social.themoralcoalition.org
  ```

## Step 5: Automated Daily Backups

```bash
chmod +x /opt/meridian-social/deploy/backup.sh
(crontab -l 2>/dev/null; echo "0 3 * * * /opt/meridian-social/deploy/backup.sh >> /var/log/meridian-backup.log 2>&1") | crontab -
```

## Step 6: First-Run Setup

Visit `https://social.themoralcoalition.org`, create your administrator account (10+ character password), verify the **The Moral Coalition** and **Personal** workspaces exist, and connect Bluesky / configured OAuth platforms.

## Updating Safely

```bash
cd /opt/meridian-social
git pull
# Docker:
docker compose up -d --build
# OR systemd:
npm ci && npm run build && sudo systemctl restart meridian-social
```

Database migrations run transactionally on startup; scheduled posts survive restarts safely.
