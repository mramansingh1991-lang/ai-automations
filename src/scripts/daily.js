import { runDailyPrivateDraftPipeline } from "../services/pipeline.js";
import { CATEGORY_PLAN } from "../services/ai.js";

// Ten originals a day: two per category, two batches of five.
const categories = [...CATEGORY_PLAN, ...CATEGORY_PLAN];
const batches = [categories.slice(0, 5), categories.slice(5, 10)];

try {
  const results = [];
  for (const batch of batches) {
    const result = await runDailyPrivateDraftPipeline({ count: 5, categories: batch });
    results.push(result);
  }
  const summary = { batches: results, uploadedPrivateCount: results.reduce((n, r) => n + r.uploadedPrivateCount, 0), failedCount: results.reduce((n, r) => n + r.failedCount, 0) };
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  if (summary.failedCount > 0 || summary.uploadedPrivateCount !== 10) process.exitCode = 1;
} catch (error) {
  process.stderr.write(JSON.stringify({ status: "failed", reason: error.message }) + "\n");
  process.exitCode = 1;
}
