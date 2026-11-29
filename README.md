# AI Media Automation

A safety-first Hindi YouTube Shorts automation backend. It is being built in stages; it is not yet an unattended video publishing system.

## Current implementation

- Express API with health and channel configuration endpoints
- One Hindi channel for India (publishing remains disabled)
- Gemini script-generation adapter with Groq fallback
- YouTube Data API India most-popular video discovery
- YouTube OAuth authorization and callback with signed, time-limited state
- Protected trend and script endpoints using `x-automation-token`
- Rights-evidence screening and temporary media retention helpers
- GitHub Actions syntax checks and tests

## Current limitations

- Trend discovery currently reads YouTube's India `mostPopular` chart; it is a discovery signal, not a complete measure of all current trends.
- Script generation is implemented but requires valid provider credentials and an API token.
- No voice generation, visual asset generation, FFmpeg rendering, persistent job queue, daily scheduler, upload worker, upload retry orchestration, or analytics feedback loop is implemented yet.
- OAuth verifies the connected channel. The callback returns a refresh token once when Google issues one; copy it directly into Render's `YOUTUBE_REFRESH_TOKEN` setting. Never paste it into chat or commit it.
- Publishing is deliberately disabled. Do not enable it until the complete render, review, rights, upload, and post-upload verification flow has been tested.

## Render environment variables

Required for provider integrations:
- `GEMINI_API_KEY`
- `GROQ_API_KEY`
- `YOUTUBE_API_KEY`
- `YOUTUBE_CLIENT_ID`
- `YOUTUBE_CLIENT_SECRET`
- `YOUTUBE_REDIRECT_URI=https://ai-media-automation-api.onrender.com/auth/youtube/callback`
- `AUTOMATION_API_TOKEN` (generate a long random secret; never share it)

After YouTube OAuth, add `YOUTUBE_REFRESH_TOKEN` directly in Render. The OAuth redirect URI configured in Google Cloud must exactly match the Render value above.

## API

- `GET /health` — liveness
- `GET /api/status` — configured-provider flags and capability status; does not return secret values
- `GET /api/channels` — active channel configuration
- `GET /auth/youtube` — begin Google OAuth
- `GET /auth/youtube/callback` — OAuth callback
- `GET /api/trends/india` — protected India popularity feed
- `POST /api/research/daily` — protected discovery of three high-view India topic leads plus five Hindi script drafts (not finished videos)
- `POST /api/scripts/generate` — protected Hindi script generation; JSON body: `{"topics":["topic 1","topic 2","topic 3"],"count":5}`
- `POST /api/rights/check` — evidence screening

Protected API requests must include `x-automation-token: <AUTOMATION_API_TOKEN>`.

## Local development

Requires Node.js 22 or newer.

```bash
npm install
cp .env.example .env
npm run check
npm test
npm start
``

## Hosting

The current Render Free web service is suitable for API preview and manual tests only. It sleeps after inactivity and is not a reliable always-on media worker. A separate always-on worker or scheduled compute, durable queue/storage, and media-generation provider must be selected before daily automated production.

Never commit API keys, OAuth client secrets, refresh tokens, automation tokens, passwords, or recovery codes.
