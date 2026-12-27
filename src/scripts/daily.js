import { runDailyPrivateDraftPipeline } from "../services/pipeline.js";
import { CATEGORY_PLAN } from "../services/ai.js";

// One batch of five per invocation: two daily runs (see the workflow schedule) make ten,
// two per category.
try {
  const result = await runDailyPrivateDraftPipeline({ count: 5, categories: CATEGORY_PLAN });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.failedCount > 0 || result.uploadedPrivateCount !== 5) process.exitCode = 1;
} catch (error) {
  process.stderr.write(JSON.stringify({ status: "failed", reason: error.message }) + "\n");
  process.exitCode = 1;
}
