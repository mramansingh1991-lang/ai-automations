import { runDailyPrivateDraftPipeline } from "../services/pipeline.js";

try {
  const result = await runDailyPrivateDraftPipeline({ count: 5 });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.failedCount > 0 || result.uploadedPrivateCount !== 5) process.exitCode = 1;
} catch (error) {
  process.stderr.write(JSON.stringify({ status: "failed", reason: error.message }) + "\n");
  process.exitCode = 1;
}
