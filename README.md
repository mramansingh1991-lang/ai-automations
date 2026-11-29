# AI Media Automation

A safety-first Hindi YouTube Shorts pipeline for India. It can research India popularity signals, generate original Hindi scripts, synthesize narration, render vertical videos, and upload **private YouTube drafts**.

## Implemented
- Express API for health, channel configuration, protected trend research and script generation
- India YouTube `mostPopular` topic discovery (limited signal, not comprehensive trend research)
- Gemini script generation with Groq fallback; Gemini Hindi text-to-speech
- Five-scene 1080x1920 video editing using real Coverr stock footage, FFmpeg and Noto Devanagari captions
- Natural spoken-Hindi script guidance and scene-specific footage search
- Coverr creator/source credits included in private YouTube draft descriptions
- Browser-bound YouTube OAuth and resumable private video uploads
- Protected endpoint to start a five-video private-draft pipeline
- Public publishing remains disabled

## Limitations and operational safety
- Shorts now require five real moving footage clips. If Coverr footage cannot be found or downloaded, that draft fails instead of falling back to static title cards.
- Coverr's free API tier currently allows 50 requests/hour; the pipeline uses one search and one download-stat event per scene. Free API apps must credit Coverr and creators where available.
- AI scripts may contain factual errors. Review all claims and video quality before publishing.
- Job state is held in process memory. Restarting the web service loses job status; this is not yet a durable queue.
- Render Free web services can sleep and restart. Do not depend on a free web process for long unattended generation.
- Render Cron Jobs are a separately billed resource. A reliable daily schedule must be configured and tested before calling this production-ready.
- Google OAuth consent in Testing mode may cause YouTube refresh tokens to expire after seven days. Move the OAuth app to Production and complete applicable verification before relying on unattended runs.

## Render environment variables
Keep credentials in Render Environment; never paste them into chat or commit them:
- `GEMINI_API_KEY`
- `COVERR_API_KEY` — create a free Coverr API app at https://coverr.co/developers; store the key only in Render Environment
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
