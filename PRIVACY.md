# Data minimization and media retention

This project is designed to avoid building a permanent media archive.

## Media lifecycle

- Do not download or store third-party trending videos unless the source terms and rights evidence permit it and processing genuinely requires it.
- Prefer original generated assets or licensed source files.
- Keep each job's temporary files in a dedicated directory beneath the configured temporary-media root.
- After YouTube confirms a successful upload and returns a video ID, delete that job's temporary media workspace.
- If upload fails, retain the temporary workspace for no more than 24 hours for a retry, then remove it.
- Never delete a workspace outside the configured temporary-media root.
- A failed or ambiguous upload must be reconciled against YouTube before retrying, to avoid duplicate public uploads.

## Minimal metadata

Retain only what the service needs to operate:
- channel identifier (not account passwords)
- YouTube video ID and URL
- upload status and timestamps
- rights evidence reference / license metadata
- aggregate performance metrics used for optimization
- minimal error codes needed for support

Avoid storing raw trend-video downloads, full source media, personal profiles, private messages, or unnecessary user data.

## Credentials

- Never commit credentials, API keys, OAuth tokens or secrets.
- Never ask the owner to paste Google passwords, OTPs or OAuth tokens into ChatGPT.
- Use the hosting provider's encrypted secret/environment-variable store.
- YouTube write access uses Google's OAuth 2.0 authorization flow. Google documents that OAuth allows an app to receive scoped authorization without receiving the user's Google password.

## Important limitation

Deleting our temporary copy does not delete the video from YouTube, revoke a license, erase provider-side processing logs, or remove metadata retained by YouTube, AI vendors, or hosting providers. Their retention terms apply separately.
