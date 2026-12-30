# Security Policy

This repository is private and maintained for The Moral Coalition.

## Key Security Controls
- Never commit `.env`, API keys, OAuth secrets, database snapshots, or uploaded media.
- All social media OAuth tokens and app passwords are encrypted at rest with **AES-256-GCM** (AAD-bound per account) using `ENCRYPTION_KEY`.
- `DISABLE_AUTH=true` is strictly restricted to loopback (`127.0.0.1`/`localhost`) development mode and refuses to boot when `NODE_ENV=production` or bound to a non-loopback interface.
- The ChatGPT / MCP endpoint (`POST /mcp`) is disabled (`503`) unless `MCP_API_KEY` (24+ chars) is set, enforces timing-safe Bearer authentication, ignores browser cookies, and rate-limits failed auth attempts.
- CSRF `Origin` / `Sec-Fetch-Site` enforcement applies to state-changing API routes even in local desktop mode.
- Media uploads are validated by magic bytes (SVG, HTML, and executables are blocked) and stored under random server-generated keys.

## Reporting Issues
Contact the repository owner directly via GitHub if a vulnerability or leaked credential is discovered, and rotate any affected `ENCRYPTION_KEY`, `SESSION_SECRET`, `MEDIA_SIGNING_SECRET`, `MCP_API_KEY`, or platform OAuth credentials immediately.
