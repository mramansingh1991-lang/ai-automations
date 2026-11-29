const allowedSourceTypes = new Set(["original_ai", "cc0", "cc_by", "licensed", "public_domain", "platform_remix"]);

const nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
const validUrl = (value) => {
  if (!nonEmpty(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Conservative evidence gate, not a legal opinion or a guarantee against claims.
 * Unknown, incomplete, expired, or destination-mismatched rights are rejected.
 */
export function evaluateAssetRights(asset, { destination = "youtube" } = {}) {
  const reasons = [];
  if (!asset || typeof asset !== "object") {
    return { allowed: false, reasons: ["Missing asset rights record"] };
  }

  if (!allowedSourceTypes.has(asset.sourceType)) {
    reasons.push("Unknown or unsupported source type");
  }

  if (asset.sourceType === "original_ai") {
    if (asset.commercialUseAllowed !== true) reasons.push("Provider terms do not confirm commercial use");
    if (!validUrl(asset.providerTermsUrl)) reasons.push("Missing HTTPS link to the applicable provider terms");
    if (!nonEmpty(asset.provider) || !nonEmpty(asset.generationRecordId)) {
      reasons.push("Missing AI provider or generation provenance");
    }
  }

  if (["cc0", "cc_by", "public_domain"].includes(asset.sourceType)) {
    if (!validUrl(asset.licenseEvidenceUrl)) reasons.push("Missing verifiable license or public-domain evidence");
    if (asset.commercialUseAllowed !== true) reasons.push("Commercial-use permission is not confirmed");
    if (asset.licenseVerified !== true) reasons.push("License has not been manually verified");
  }

  if (asset.sourceType === "cc_by") {
    if (!nonEmpty(asset.creator) || !nonEmpty(asset.attributionText) || !nonEmpty(asset.licenseVersion)) {
      reasons.push("CC BY attribution details are incomplete");
    }
    if (asset.modificationsMade === undefined) reasons.push("Modification disclosure is missing");
  }

  if (asset.sourceType === "licensed") {
    if (!validUrl(asset.licenseDocumentUrl)) reasons.push("Missing license document evidence");
    if (asset.commercialUseAllowed !== true) reasons.push("Commercial use is not explicitly permitted");
    if (!Array.isArray(asset.allowedDestinations) || !asset.allowedDestinations.includes(destination)) {
      reasons.push("License does not explicitly cover the publishing destination");
    }
    if (asset.expiresAt && Date.parse(asset.expiresAt) <= Date.now()) {
      reasons.push("License has expired");
    }
    if (!nonEmpty(asset.licensor)) reasons.push("Licensor identity is missing");
  }

  if (asset.sourceType === "platform_remix") {
    if (destination !== "youtube") reasons.push("Platform remix permission is not transferable to other platforms");
    if (asset.platform !== "youtube" || !nonEmpty(asset.sourceVideoId) || asset.remixFeatureAllowed !== true) {
      reasons.push("Official YouTube remix eligibility is not evidenced");
    }
    if (asset.externalFileReupload === true) {
      reasons.push("Platform remix permission does not authorize downloading and reuploading the source file");
    }
  }

  if (asset.rightsHolderDispute === true || asset.takedownNotice === true) {
    reasons.push("Asset is blocked due to a rights dispute or takedown notice");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    checkedAt: new Date().toISOString(),
    disclaimer: "Automated evidence screening only; not a legal determination or a guarantee against copyright claims."
  };
}
