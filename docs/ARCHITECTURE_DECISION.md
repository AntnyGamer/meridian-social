# Architecture Decision: Custom Build vs. Open-Source Schedulers

Evaluated as of **December 2026** against the exact target environment: an existing **Oracle Cloud ARM server (2 OCPUs, 12 GB RAM)** already running **The Moral Coalition's website and portal**.

## Summary Verdict

**Selected approach:** Purpose-built standalone application (**Meridian Social**): single Node.js 24 process + built-in `node:sqlite` + React 19 SPA compiled to static assets.

| Criterion | **Meridian Social (Custom)** | **Postiz** | **Mixpost Lite** | **Mixpost Pro** | **OpenPost / Posthive** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **License** | 100% owner-controlled (private repo) | AGPL-3.0 (network copyleft) | MIT (legacy Lite) | Commercial ($299 one-time + renewal for updates) | AGPL-3.0 |
| **Recurring / Upfront Software Cost** | **$0** | **$0** | **$0** | **$299** (1 yr updates) | **$0** |
| **Target Platforms** | 9 automated channels in UI (Reddit excluded unless legacy/enterprise keys set; FB Groups excluded — Meta deprecated Groups API) | Strong coverage (30+) | **Only 3** (X, FB Pages, Mastodon) | Most mainstream networks | Partial / evolving |
| **Architecture & Dependencies** | **1 process** (Node 24 + `node:sqlite`, 1 prod npm dep: `busboy`) | Multi-service (Next.js + NestJS + Postgres + Redis + **Temporal**) | Laravel PHP + MySQL/MariaDB + Redis + Horizon | Laravel PHP + MySQL/MariaDB + Redis + Horizon | OpenPost: Go+SQLite; Posthive: Next+Fastify+BullMQ+Redis |
| **RAM Footprint** | **~60–130 MB RSS** (capped at 512 MB) | 2 GB min floor / 4 GB+ recommended (build spikes risk OOM) | ~1–2 GB w/ MySQL+Redis | ~1–2 GB w/ MySQL+Redis | Low (OpenPost) / Medium (Posthive) |
| **Oracle ARM64 Compatibility** | Native, zero C++ compilation | Multi-container; watch source builds & Temporal upgrades | Multi-arch Docker | Multi-arch Docker | Varies |
| **Coexistence Risk w/ Website & Portal** | **Minimal** (single loopback port + 512 MB/0.5 CPU cap) | Higher (Temporal + Postgres + Redis contention & ops) | Low–Medium | Low–Medium | Low–Medium |
| **SHA-256 Media Dedup** | Built-in per workspace | No built-in pre-upload hash dedup | No | No | No |
| **X Pay-Per-Use Cost Guardrail** | Built-in `$0` default cap + URL surcharge warning | Not focused on `$0` default cap | No | No | No |
| **Reddit Post-Oct-2026 Policy** | Excluded from UI unless legacy/enterprise keys configured (no manual handoff) | Assumes legacy Reddit API creds | Not in Lite | Assumes Reddit API creds | Varies |
| **Workspace Exports & Hot Backups** | `VACUUM INTO` snapshot + JSON (no secrets) + formula-safe CSV | Manual Postgres dump | Manual MySQL dump | Manual MySQL dump | Manual dump |

## Why We Rejected Adapt-First Options

1. **Mixpost Lite** fails the core requirement immediately: it only ships 3 platforms (X, Facebook Pages, Mastodon) and gates Instagram, LinkedIn, TikTok, YouTube, Pinterest, Threads, templates, and richer analytics behind the **$299** commercial Pro license.
2. **Postiz** is the strongest existing OSS scheduler by platform count, but its stack requires **Temporal + PostgreSQL + Redis + NestJS + Next.js**—substantial operational complexity and memory footprint to co-host alongside The Moral Coalition's live website and portal—plus AGPL-3.0 copyleft obligations if ever modified and offered to external chapters/partners over the network.
3. **OpenPost / Posthive** are promising younger AGPL-3.0 projects, but building a clean, minimal Node.js 24 + `node:sqlite` codebase gives full ownership, zero unnecessary services, tailored UX for Reddit/TikTok/X/DST rules, and a supply chain with just **1 runtime dependency (`busboy`)**.
