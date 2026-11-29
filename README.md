# AI Media Automation

A safety-first Hindi YouTube Shorts draft generator for India. The repository now includes a scheduled workflow that creates original narration-led vertical videos and uploads them as **private YouTube drafts**. Public publishing is intentionally not automated.

## Implemented

- Express API for health, channel configuration, protected trend research and script generation
- One Hindi channel configuration for India
- YouTube India `mostPopular` discovery as a limited topic signal
- Gemini script generation with Groq fallback
- Gemini Hindi text-to-speech (TTS)
- Original 1080x1920 procedural title-card rendering using FFmpeg and Noto Devanagari fonts
- YouTube OAuth with signed, short-lived, browser-bound state
- Refresh-token access and resumable YouTube video uploads
- Daily GitHub Actions workflow (08:00 India time) that creates up to five **private** drafts
- Successful temporary media is deleted after YouTube confirms upload; failed workspaces are retained as a 1-day GitHub Actions artifact
- Conservative rights-evidence screening and automated tests

## Important quality and safety limitations

- The renderer currently produces a clean text-led title-card video with narration. It does **not** yet create rich scene-by-scene footage, animated illustrations, word-synced captions, or custom thumbnails. Treat this as an MVP draft format, not a finished premium Shorts editor.
- YouTube `mostPopular` is a limited popularity feed, not comprehensive trend research and not evidence that a topic is factually correct.
- AI scripts can contain errors. Review factual claims, narration, title, and visuals before publishing.
- The workflow uploads videos as `private`. Review them in YouTube Studio and publish manually. No public upload or scheduled public release is enabled.
- The workflow depends on GitHub Actions availability and Google/Groq/YouTube quotas, rate limits, and OAuth validity. Scheduled workflow start times can be delayed by GitHub.
- This code has not yet passed a live end-to-end run with your actual API credentials and channel. CI tests do not prove that provider accounts, quota, OAuth consent, or YouTube upload will work.
- Google OAuth consent screen in Testing mode can cause refresh tokens for YouTube scopes to expire after seven days. Move the OAuth app to Production and complete any Google verification requirements before relying on unattended runs.
- No analytics feedback loop, durable job database, admin dashboard, duplicate-topic history, or automatic public-publishing approval system exists yet.

## GitHub Actions secrets required

Open the repository's **Settings → Secrets and variables → Actions → New repository secret** and add these exact names. Copy the values directly from the provider consoles / Render environment. Never paste secret values into chat or commit them.

- `GEMINI_API_KEY`
- `GROQ_API_KEY` (fallback for script generation)
- `YOUTUBE_API_KEY`
- `YOUTUBE_CLIENT_ID`
- `YOUTUBE_CLIENT_SECRET`
- `YOUTUBE_REDIRECT_URI` — exactly `https://ai-media-automation-api.onrender.com/auth/youtube/callback`
- `YOUTUBE_REFRESH_TOKEN`
- `YOUTUBE_CHANNEL_ID` — the exact channel ID returned by the OAuth callback; the workflow checks it before uploading to prevent the wrong-channel upload

The daily workflow uses the Gemini key for script generation and TTS; Groq is a fallback for scripts only. YouTube OAuth must include the `youtube.upload` and `youtube.readonly` scopes.

## Start a manual test

1. Add all GitHub Actions secrets listed above.
2. Confirm Google OAuth is no longer in Testing mode for long-term use; reauthorize if required and update the refresh token secret.
3. Open **Actions → CI → Run workflow**. The same workflow runs CI tests first, then starts the private-draft job.
4. Check the run logs. A successful run should report five `uploaded_private` results with YouTube URLs.
5. Open YouTube Studio → Content and review the private drafts. Do not publish automatically until you have approved the video quality and facts.

The workflow also runs daily at 08:00 Asia/Kolkata (03:30 UTC), subject to GitHub's scheduled-run delays.

## Render API

Render remains an API preview / manual research service; the media pipeline runs on GitHub-hosted runners so it is not dependent on a sleeping Render Free web service.

- `GET /health`
- `GET /api/status`
- `GET /api/channels`
- `GET /auth/youtube`
- `GET /auth/youtube/callback`
- `GET /api/trends/india` (requires `x-automation-token`)
- `POST /api/research/daily` (requires `x-automation-token`)
- `POST /api/scripts/generate` (requires `x-automation-token`)
- `POST /api/rights/check`

## Local development

Requires Node.js 22+, FFmpeg, and Noto Sans Devanagari fonts.

```bash
npm install
cp .env.example .env
npm run check
npm test
npm start
```

For a manual private-draft run, set all provider credentials in your local environment and run:

```bash
PUBLISHING_ENABLED=false npm run daily
```

Never commit API keys, OAuth client secrets, refresh tokens, automation tokens, passwords, or recovery codes.
