import { createPublicKey, verify as verifySignature } from "node:crypto";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "ai-media-automation-private-drafts";
const EXPECTED_REPOSITORY = "mramansingh1991-lang/ai-automations";
const EXPECTED_REF = "refs/heads/main";
const EXPECTED_OWNER_ID = "287273652";
const EXPECTED_REPOSITORY_ID = "1476513344";
const EXPECTED_WORKFLOW = "mramansingh1991-lang/ai-automations/.github/workflows/run-private-drafts.yml@refs/heads/main";

let jwksCache;
let jwksExpiresAt = 0;

function decodeSegment(segment) {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function validateClaims(claims) {
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== ISSUER) throw new Error("Unexpected token issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(AUDIENCE)) throw new Error("Unexpected token audience");
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error("Token expired");
  if (Number.isFinite(claims.nbf) && claims.nbf > now + 30) throw new Error("Token is not active yet");
  if (claims.repository !== EXPECTED_REPOSITORY) throw new Error("Unexpected repository");
  if (claims.ref !== EXPECTED_REF) throw new Error("Unexpected branch");
  if (claims.event_name !== "workflow_dispatch") throw new Error("Only manual workflow runs are accepted");
  if (claims.workflow_ref !== EXPECTED_WORKFLOW) throw new Error("Unexpected workflow identity");
  if (String(claims.repository_owner_id) !== EXPECTED_OWNER_ID) throw new Error("Unexpected repository owner ID");
  if (String(claims.repository_id) !== EXPECTED_REPOSITORY_ID) throw new Error("Unexpected repository ID");
  const expectedSubject = `repo:mramansingh1991-lang@${EXPECTED_OWNER_ID}/ai-automations@${EXPECTED_REPOSITORY_ID}:ref:${EXPECTED_REF}`;
  if (claims.sub !== expectedSubject) throw new Error("Unexpected token subject");
}

async function getJwks() {
  if (jwksCache && Date.now() < jwksExpiresAt) return jwksCache;
  const response = await fetch(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Unable to retrieve GitHub signing keys");
  jwksCache = await response.json();
  jwksExpiresAt = Date.now() + 60 * 60 * 1000;
  return jwksCache;
}

export async function verifyGitHubActionsToken(authorization) {
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    throw new Error("Missing bearer token");
  }
  const token = authorization.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed token");

  const header = decodeSegment(parts[0]);
  const claims = decodeSegment(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new Error("Unsupported token signature");
  }
  validateClaims(claims);

  const jwks = await getJwks();
  const jwk = jwks.keys?.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("Unknown GitHub signing key");

  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const valid = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], "base64url")
  );
  if (!valid) throw new Error("Invalid token signature");
  return claims;
}
