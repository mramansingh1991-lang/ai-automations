# AI Media Automation

A safety-first Hindi YouTube Shorts pipeline for India. It can research India popularity signals, generate original Hindi scripts, synthesize narration, render vertical videos, and upload **private YouTube drafts**.

## Implemented
- Express API for health, channel configuration, protected trend research and script generation
- India YouTube `mostPopular` topic discovery (limited signal, not comprehensive trend research)
- Gemini script generation with Groq fallback; Gemini Hindi text-to-speech
- Five-scene 1080x1920 video editing using real Wikimedia Commons footage, FFmpeg and Noto Devanagari captions
- Natural spoken-Hindi script guidance and scene-specific footage search
- Wikimedia Commons source, creator and licence credits included in private YouTube draft descriptions
- Browser-bound YouTube OAuth and resumable private video uploads
- Protected endpoint to start a five-video private-draft pipeline
- Public publishing remains disabled

## Limitations and operational safety
- Shorts require five real moving video clips. Wikimedia Commons is searched without a paid API key; clips are accepted only when metadata identifies a reusable CC0, public-domain or CC BY licence. Unknown, non-commercial, no-derivatives and share-alike-only licences are rejected. If suitable footage cannot be found or downloaded, that draft fails rather than falling back to static title cards.
- AI scripts may contain factual errors. Review all claims and video quality before publishing.
- Job state is held in process memory. Restarting the web service loses job status; this is not yet a durable queue.
- Render Free web services can sleep and restart. Do not depend on a free web process for long unattended generation.
- Render Cron Jobs are a separately billed resource. A reliable daily schedule must be configured and tested before calling this production-ready.
- Google OAuth consent in Testing mode may cause YouTube refresh tokens to expire after seven days. Move the OAuth app to Production and complete applicable verification before relying on unattended runs.

## Render environment variables
Keep credentials in Render Environment; never paste them into chat or commit them:
- `GEMINI_API_KEY`
- `GROQ_API_KEY` (optional script fallback)
- `YOUTUBE_API_KEY`
- `YOUTUBE_CLIENT_ID`
- `YOUTUBE_CLIENT_SECRET`
- `YOUTUBE_REDIRECT_URI` — `https://ai-media-automation-api.onrender.com/auth/youtube/callback`
- `YOUTUBE_REFRESH_TOKEN`
- `YOUTUBE_CHANNEL_ID`
- `AUTOMATION_API_TOKEN` — a long random token for protected automation endpoints

The Dockerfile installs FFmpeg and Noto Sans Devanagari for video rendering.

## Run a private draft job
Check credential presence (only booleans, never secret values):
- `GET /api/status`

Start the five-video run:
```bash
curl -X POST https://ai-media-automation-api.onrender.com/api/jobs/daily-private-drafts \
  -H "x-automation-token: $AUTOMATION_API_TOKEN"
```
Poll the returned `statusUrl` with the same header. The endpoint refuses to run if required credentials are missing or public publishing is enabled. A successful result must report five private uploads.

## API endpoints
- `GET /health`
- `GET /api/status`
- `GET /api/channels`
- `GET /auth/youtube` and `GET /auth/youtube/callback`
- `GET /api/trends/india` (automation token)
- `POST /api/research/daily` (automation token)
- `POST /api/scripts/generate` (automation token)
- `POST /api/jobs/daily-private-drafts` and `GET /api/jobs/daily-private-drafts/:jobId` (automation token)
- `POST /api/rights/check`

## Local development
Requires Node.js 22+, FFmpeg, and Noto Sans Devanagari.
```bash
npm install
cp .env.example .env
npm run check
npm test
npm start
```
For a local private run, set provider credentials in your environment and run `PUBLISHING_ENABLED=false npm run daily`.

Never commit API keys, OAuth client secrets, refresh tokens, automation tokens, passwords, or recovery codes.


## Public Hindi Shorts pipeline

The separate public pipeline is implemented and guarded by `PUBLISHING_ENABLED=true`.
It refuses to publish while the flag is false; the private-draft pipeline refuses to run while it is true.

- `POST /api/jobs/daily-public-shorts` — protected manual public-publishing endpoint
- `POST /api/jobs/daily-public-shorts/github-actions` — GitHub Actions OIDC endpoint
- `GET /api/jobs/daily-public-shorts/:jobId` — protected job status
- `GET /api/jobs/daily-public-shorts/:jobId/github-actions` — GitHub Actions OIDC job status

The scheduled GitHub Actions workflow is `.github/workflows/run-private-drafts.yml` and is configured for two five-video batches per day. It requires the workflow's explicit manual confirmation input for dispatches.

Do not enable public publishing until the YouTube channel authorization is safely renewed and the channel ID is verified. A successful deploy does not mean any videos have been uploaded.
