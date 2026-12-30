# Connect ChatGPT to TMC Social (MCP)

TMC Social includes a built-in **remote MCP server** at `POST /mcp` (Streamable HTTP JSON-RPC 2.0, zero extra dependencies) so ChatGPT can read channels/media/analytics, pre-flight check posts, save drafts, schedule, reschedule, and publish directly.

## 1. Enable the MCP API Key

Generate a strong key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Put it in `.env` (minimum 24 characters) and restart TMC Social:

```env
MCP_API_KEY=<paste-generated-key>
```

Without `MCP_API_KEY`, `/mcp` returns `503` (disabled). It never accepts browser cookies or unauthenticated requests.

## 2. Expose an HTTPS URL

ChatGPT runs in OpenAI's cloud and **cannot** reach `http://127.0.0.1:4100` directly.

- **Recommended (24/7):** Deploy TMC Social to your Oracle Cloud ARM server so the endpoint is:
  `https://social.themoralcoalition.org/mcp`
- **Local PC only (testing):** Use a temporary HTTPS tunnel such as Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:4100`) and use `<tunnel-url>/mcp`.

## 3. Add in ChatGPT

1. In ChatGPT, open **Plugins / Connectors** (or **Settings → MCP servers** / custom MCP connector depending on your plan).
2. Click **Add custom MCP server**.
3. Set:
   - **Name:** `TMC Social`
   - **URL:** `https://social.themoralcoalition.org/mcp`
   - **Authentication:** Bearer token / API key → paste your `MCP_API_KEY`
4. Acknowledge the custom-tool prompt.

## Available Tools

- `list_channels` — connected accounts & platform limits (never returns tokens)
- `list_posts` — view drafts, scheduled, published, or failed posts
- `list_media` — inspect uploaded media IDs, MIME types, and dimensions
- `get_analytics` — engagement summary, top posts, and best posting times
- `validate_post` — pre-flight check text/media formats/sizes/ratios before saving
- `create_post` — create a `draft`, `schedule`, or `publish_now` (strictly blocks invalid posts like PNG on TikTok or WebP on Instagram)
- `reschedule_post` — move a draft or scheduled post to a new DST-safe local time
- `delete_post` — delete a post by ID
