# Outstanding Actions, Unavoidable Costs & Verification Status

## Unavoidable Costs

| Item | Recurring Cost | Notes |
| :--- | :--- | :--- |
| **Meridian Social hosting (existing Oracle Cloud ARM 2 OCPU / 12 GB)** | **$0/mo** | Coexists with existing website & portal; ~70–130 MB RSS RAM. |
| **Subdomain DNS + TLS (`social.themoralcoalition.org`)** | **$0/mo** | Uses existing domain + free Let's Encrypt via Caddy/Certbot. |
| **Bluesky, YouTube, FB Pages, Instagram, Threads, LinkedIn Personal, TikTok, Pinterest APIs** | **$0/mo** | All official free APIs (some require review/audit for public visibility). |
| **X / Twitter API** | **Removed** | Excluded to keep operating costs strictly **$0/mo** (no free API tier). |
| **Reddit Data API** | **Excluded** | New public Data API requests closed Oct 31, 2026. No manual handoff workflow; excluded unless grandfathered/enterprise keys are supplied. |
| **Off-box Backup Storage (optional)** | **$0/mo** | OCI Always Free includes 20 GB Object Storage + local downloads via Settings. |

## Outstanding Credentials & Approvals Needed From You

1. **Private GitHub repository:** Created and pushed to private `AntnyGamer/meridian-social`.
2. **Oracle Cloud ARM deployment access:** DNS subdomain (`social.themoralcoalition.org`), reverse proxy type (Caddy or Nginx), and SSH/deploy execution when you're ready to install.
3. **Platform credentials & reviews:**
   - **Bluesky:** Generate App Password(s) in Bluesky Settings (ready immediately, zero review!).
   - **YouTube:** Google Cloud project OAuth client ID/secret + publish consent screen to Production (avoids 7-day token expiry).
   - **Facebook Pages & Instagram:** Meta Developer app ID/secret + link IG Business/Creator account to FB Page (Dev Mode works for your own accounts; App Review only if opening to external users).
   - **Threads:** Threads API app ID/secret + accept Threads Tester invite.
   - **LinkedIn:** Developer app ID/secret + enable "Share on LinkedIn" (instant for personal); apply for **Community Management API** if posting as The Moral Coalition Company Page.
   - **TikTok:** Client key/secret (`SELF_ONLY` private works immediately); submit formal UX audit to unlock `PUBLIC_TO_EVERYONE`.
   - **Pinterest:** App ID/secret (Trial sandbox works immediately); submit video demo for **Standard Access** to publish public Pins.
   - **Reddit:** Excluded unless you already hold grandfathered/approved legacy OAuth credentials.

## Mocked vs. Live-Verified Status

| Integration | Automated Mock Tests | Live Publishing Verified |
| :--- | :---: | :---: |
| Bluesky (ATProto) | Passed | Pending live App Password |
| YouTube & Shorts (v3) | Passed | Pending Google OAuth creds |
| Facebook Pages (Graph API) | Passed | Pending Meta OAuth creds |
| Instagram (Graph API) | Passed | Pending Meta OAuth + public HTTPS URL |
| Threads (Threads API) | Passed | Pending Threads OAuth + Tester invite |
| LinkedIn Personal & Org | Passed | Pending LinkedIn OAuth creds (+ CM API for Org) |
| Reddit (OAuth2, dormant) | Passed | Closed to new public keys (Oct 31, 2026) |
| TikTok (Content Posting v2) | Passed | Pending TikTok creds + UX audit |
| Pinterest (v5) | Passed | Pending Pinterest creds + Standard review |
