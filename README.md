# TMC Social (Meridian Social)

A self-hosted, zero-subscription alternative to Metricool tailored for **The Moral Coalition** (`themoralcoalition.org`), matched to TMC's editorial visual identity (`#5e4d8b` / `#252333` / `#f8f7fa`).

- **Automated publishing only:** shows only platforms that support official automated API publishing (manual handoff workflows and policy-closed Reddit are excluded from the UI unless grandfathered/enterprise keys are configured).
- **Modern, simple single-organization UI:** opens straight into the drag-and-drop **Calendar**, with streamlined tabs for **Posts**, **Media**, **Insights**, **Channels**, and **Settings** (no multi-workspace clutter).
- **No artificial limits:** unlimited scheduled posts, published posts, connected channels, templates, recurring series, and media uploads.
- **Tiny resource footprint:** single Node.js 24 process + built-in `node:sqlite` (WAL mode, `synchronous = FULL`), **no PostgreSQL, no Redis, no Temporal, no native C++ addons** (runs identically on `linux/amd64` and Oracle Cloud `linux/arm64`).
- **Security first:** AES-256-GCM token encryption (AAD-bound per account), `scrypt` password hashing, `HttpOnly` + `SameSite=Lax` sessions, CSRF Origin enforcement, magic-byte upload validation (SVG/HTML blocked), HMAC-SHA256 expiring signed media fetch URLs for pull-based APIs, SSRF protection, CSV formula neutralization, and secret redaction in logs/errors.
- **Honest platform support:** clearly separates free/ready APIs, dev-mode APIs, approval-gated APIs, pay-per-use paid APIs (X/Twitter with `$0.00` default spend cap), and policy-closed APIs (Reddit post-Oct 31, 2026 with Assisted Manual Handoff).

## Quick Start (Local Development)

Requires **Node.js 24+**.

```bash
npm install
npm run build
NODE_ENV=development COOKIE_SECURE=false PORT=4100 npm start
```

Open `http://127.0.0.1:4100`, complete the first-run administrator setup (which automatically creates **The Moral Coalition** and **Personal** workspaces), and connect Bluesky immediately using an App Password or configure OAuth keys in `.env` (see `.env.example`).

## Scripts

- `npm run typecheck` — strict TypeScript check for backend and frontend.
- `npm run build` — compiles `server/` to `dist/server/` and bundles `web/` to `dist/web/`.
- `npm run test:build` — compiles and runs all 30 unit, security, scheduler, DST, mock-adapter, media-dedup, and end-to-end API integration tests via `node:test`.
- `npm start` — starts the production server and background scheduler.

## Documentation

- [Architecture Decision: Custom vs. Postiz / Mixpost / OpenPost](docs/ARCHITECTURE_DECISION.md)
- [Platform Compatibility & Limitations Table (Dec 2026)](docs/PLATFORM_COMPATIBILITY.md)
- [Social Media API Setup Guide](docs/API_SETUP_GUIDE.md)
- [Oracle Cloud ARM Deployment Guide (2 OCPU / 12 GB)](docs/DEPLOYMENT_ORACLE_ARM.md)
- [Outstanding Approvals, Credentials, Costs & Verification Status](docs/OUTSTANDING_ACTIONS.md)
