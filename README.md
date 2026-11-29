# AI Media Automation

A safety-first foundation for operating two distinct AI-assisted media channels from a shared automation engine.

## Current status

- Node.js API scaffold and health endpoint
- Separate Hindi and English channel configuration
- Environment validation and secure secret placeholders
- Publishing disabled by default
- Human approval required for every channel
- No YouTube account is connected and no video has been published

## Run locally

Requires Node.js 22 or newer.

```bash
npm install
cp .env.example .env
npm run check
npm test
npm start
```

Health check: `GET /health`

Channel configuration: `GET /api/channels`

## Planned architecture

1. Trend discovery and source tracking
2. Niche scoring and channel-specific content planning
3. Script generation with factuality and originality checks
4. Voice generation, captions, thumbnail and FFmpeg rendering
5. Human review and approval gate
6. Official YouTube OAuth upload and post-publish verification
7. Analytics ingestion and experiment feedback

## Safety and publishing

Publishing is deliberately disabled. Do not enable it until official OAuth is configured, the target channel is verified, the rendered asset and metadata pass quality checks, and the owner explicitly approves the exact upload. Never commit API keys, OAuth secrets, refresh tokens, passwords or recovery codes.

## Render deployment preview

This repository includes a Render Blueprint for a low-cost API preview. It keeps publishing disabled and does not provision AI workers, databases, media storage, or YouTube credentials. Free web services can spin down after inactivity, so this is not the always-on production automation stack.

Deploy from the Render dashboard by creating a new Blueprint and selecting this repository, or use the [Render Blueprint deploy flow](https://render.com/deploy?repo=https://github.com/mramansingh1991-lang/ai-automations). Review the resources and approve deployment in your own Render account. After deployment, verify `GET /health` on the generated service URL.

Do not add provider keys until the corresponding integration is implemented and reviewed. Publishing remains disabled.
