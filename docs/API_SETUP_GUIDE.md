# Social Media API Setup Guide

Set your public HTTPS domain first in `.env`:

```env
PUBLIC_BASE_URL=https://social.themoralcoalition.org
```

Every OAuth callback URL follows the exact pattern:

```text
https://<YOUR_DOMAIN>/api/oauth/callback/<platform>
```

---

## 1. Bluesky (AT Protocol) — Ready Immediately ($0)

No developer portal required.

1. Sign in to Bluesky → **Settings → Privacy and Security → App Passwords → Add App Password**.
2. Name it `Meridian Social` and copy the generated password (`xxxx-xxxx-xxxx-xxxx`).
3. In Meridian Social → **Accounts → Bluesky → Connect w/ App Password**, enter your handle (e.g. `themoralcoalition.bsky.social`) and App Password.
4. *(Tip for video uploads: ensure the Bluesky account email is verified.)*

---

## 2. YouTube & Shorts (Google Cloud) — Free ($0)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a project (`meridian-social`).
2. Enable **YouTube Data API v3** (and optionally **YouTube Analytics API**).
3. Configure **OAuth Consent Screen** (External → add scopes `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`).
   - *Important:* While in **Testing** mode, refresh tokens expire every **7 days**. Publish the consent screen to **Production** (unverified is fine for your own channels within 100 uploads/day) so refresh tokens do not expire weekly!
4. Create **OAuth 2.0 Client ID (Web Application)** with Authorized Redirect URI:
   - `https://social.themoralcoalition.org/api/oauth/callback/youtube`
5. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and restart.

---

## 3. Facebook Pages & 4. Instagram (Meta Graph API) — Free ($0)

1. Go to [Meta for Developers](https://developers.facebook.com/) → Create App (**Business** type).
2. Add **Facebook Login for Business** (or standard Facebook Login) product.
3. Add Valid OAuth Redirect URIs:
   - `https://social.themoralcoalition.org/api/oauth/callback/facebook`
   - `https://social.themoralcoalition.org/api/oauth/callback/instagram`
4. Ensure your Instagram account is **Professional (Business or Creator)** and linked to your Facebook Page.
5. In **Development Mode**, assign yourself (and any coalition admins) an app role (`Admin` / `Developer`). No App Review is required to post to Pages/IG accounts you own!
6. Put `META_APP_ID` and `META_APP_SECRET` in `.env`.
   - *Note:* Instagram pulls media from `PUBLIC_BASE_URL/api/media/public/...` using short-lived HMAC-signed URLs, so `PUBLIC_BASE_URL` **must** be reachable over public HTTPS.

---

## 5. Threads (Meta Threads API) — Free ($0)

1. Inside Meta for Developers, create a separate app (or use case) for **Access the Threads API**.
2. Add Redirect Callback URL:
   - `https://social.themoralcoalition.org/api/oauth/callback/threads`
3. Under **App Roles → Roles**, add your Threads username under **Threads Testers** and accept the invite inside Threads mobile/web (**Settings → Website permissions → Invites**).
4. Put `THREADS_APP_ID` and `THREADS_APP_SECRET` (from the **Threads API** settings tab, distinct from main Meta app secret!) into `.env`.

---

## 6. LinkedIn (Personal + Organization) — Free ($0)

1. Go to [LinkedIn Developer Portal](https://www.linkedin.com/developers/) → Create App (associate with your LinkedIn Company Page).
2. Under **Products**, enable **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** (both approved immediately for personal profiles!).
3. Add Redirect URL:
   - `https://social.themoralcoalition.org/api/oauth/callback/linkedin`
4. Put `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` in `.env`.
5. **Organization Pages (optional, gated):** Apply for the **Community Management API** product with your registered org details and website. Once approved, set `LINKEDIN_ORG_ENABLED=true`.

---

## 7. X / Twitter — Paid Pay-Per-Use Credits

> **Warning:** X discontinued the free tier for general developers. Creating a post costs ~$0.015 (plain text/media) or ~$0.200 (with URL). Meridian Social defaults each workspace's X monthly cap to **`$0.00`**.

1. Go to [X Developer Console](https://console.x.com/), create an app, enable **OAuth 2.0 User Authentication** (Web App, confidential client) with Read & Write permissions.
2. Add Callback URL:
   - `https://social.themoralcoalition.org/api/oauth/callback/x`
3. Pre-fund credits (and set a hard spending cap inside `console.x.com`!).
4. Put `X_CLIENT_ID` and `X_CLIENT_SECRET` in `.env`. Raise the workspace spend cap inside Meridian Social → **Settings** only when ready.

---

## 8. Reddit — Legacy / Approved Keys Only (Public Requests Closed Oct 31, 2026)

- New public Data API requests closed **October 31, 2026** under Reddit's Responsible Builder Policy.
- **If you already hold a grandfathered/approved Reddit OAuth web app**, add Redirect URI `https://social.themoralcoalition.org/api/oauth/callback/reddit` and set `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, and `REDDIT_USER_AGENT` in `.env`.
- **Otherwise:** leave those keys blank. Meridian Social automatically switches Reddit targets to **Assisted Manual Handoff** (scheduled on the calendar, sends a notification, copies formatted title/body, and opens `reddit.com/r/<sub >/submit` cleanly without violating Reddit ToS).

---

## 9. TikTok (Content Posting API v2) — Free, Audit Required for Public

1. Go to [TikTok for Developers](https://developers.tiktok.com/) → Create App → Add **Login Kit** and **Content Posting API** (enable Direct Post).
2. Add Redirect URI:
   - `https://social.themoralcoalition.org/api/oauth/callback/tiktok`
3. Verify your domain URL prefix inside TikTok Developer Portal (needed for photo `PULL_FROM_URL`).
4. Put `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` in `.env` with `TIKTOK_AUDITED=false`.
5. Unaudited posts work only with `SELF_ONLY` (private). Submit the UX audit (screencast showing creator info, manual privacy selection, disclosures, and consent — already implemented in Meridian Social's composer!) and set `TIKTOK_AUDITED=true` after approval.

---

## 10. Pinterest (API v5) — Free, Standard Access Review

1. Go to [Pinterest Developers](https://developers.pinterest.com/) (requires Pinterest Business account) → Create App.
2. Add Redirect URI:
   - `https://social.themoralcoalition.org/api/oauth/callback/pinterest`
3. Put `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET`, and `PINTEREST_ENV=sandbox` in `.env`.
4. Trial access creates sandbox pins visible only to you. Record a demo video showing OAuth + pin creation and apply for **Standard Access**; once approved, change `PINTEREST_ENV=production`.
