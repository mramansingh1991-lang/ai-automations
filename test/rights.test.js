import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAssetRights } from "../src/policy/rights.js";

test("rejects missing rights evidence", () => {
  const result = evaluateAssetRights({ sourceType: "licensed" });
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.length >= 1);
});

test("accepts original AI asset only with provider and commercial-use evidence", () => {
  const result = evaluateAssetRights({
    sourceType: "original_ai",
    provider: "Example provider",
    generationRecordId: "gen-001",
    providerTermsUrl: "https://example.com/terms",
    commercialUseAllowed: true
  });
  assert.equal(result.allowed, true);
});

test("rejects licensed footage when destination is not covered", () => {
  const result = evaluateAssetRights({
    sourceType: "licensed",
    licensor: "Creator",
    licenseDocumentUrl: "https://example.com/license.pdf",
    commercialUseAllowed: true,
    allowedDestinations: ["instagram"]
  }, { destination: "youtube" });
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some((reason) => reason.includes("destination")));
});

test("rejects downloaded reuploads masquerading as platform remixes", () => {
  const result = evaluateAssetRights({
    sourceType: "platform_remix",
    platform: "youtube",
    sourceVideoId: "abc123",
    remixFeatureAllowed: true,
    externalFileReupload: true
  });
  assert.equal(result.allowed, false);
});

test("rejects rights disputes even when other fields are complete", () => {
  const result = evaluateAssetRights({
    sourceType: "original_ai",
    provider: "Example provider",
    generationRecordId: "gen-002",
    providerTermsUrl: "https://example.com/terms",
    commercialUseAllowed: true,
    rightsHolderDispute: true
  });
  assert.equal(result.allowed, false);
});
