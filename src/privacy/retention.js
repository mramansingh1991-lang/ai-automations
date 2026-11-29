import path from "node:path";
import { rm, stat } from "node:fs/promises";

const DAY_MS = 24 * 60 * 60 * 1000;

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Remove only a job workspace created under the configured temporary root.
 * Call this only after the remote upload has been confirmed successful.
 */
export async function deleteUploadedJobWorkspace({ tempRoot, jobDirectory, uploadedAt = new Date() }) {
  const root = path.resolve(tempRoot);
  const target = path.resolve(jobDirectory);

  if (!isInside(root, target)) {
    throw new Error("Refusing to delete a path outside the temporary media root");
  }

  const details = await stat(target).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!details) return { deleted: false, reason: "already_missing" };
  if (!details.isDirectory()) throw new Error("Job workspace must be a directory");

  await rm(target, { recursive: true, force: false });
  return { deleted: true, deletedAt: uploadedAt.toISOString() };
}

/**
 * Failed uploads are retained only for a short recovery window. This function
 * never removes a workspace newer than the configured TTL.
 */
export async function cleanupExpiredFailedWorkspaces({ tempRoot, jobDirectories, now = new Date(), ttlHours = 24 }) {
  if (!Number.isFinite(ttlHours) || ttlHours < 1 || ttlHours > 168) {
    throw new Error("ttlHours must be between 1 and 168");
  }

  const root = path.resolve(tempRoot);
  const cutoff = now.getTime() - ttlHours * 60 * 60 * 1000;
  const removed = [];

  for (const directory of jobDirectories) {
    const target = path.resolve(directory);
    if (!isInside(root, target)) continue;

    const details = await stat(target).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!details?.isDirectory() || details.mtimeMs > cutoff) continue;

    await rm(target, { recursive: true, force: false });
    removed.push(target);
  }

  return { removedCount: removed.length, removed };
}

export const DEFAULT_FAILED_UPLOAD_TTL_HOURS = 24;
export const MINIMAL_RETENTION_POLICY = Object.freeze({
  successfulMedia: "delete immediately after YouTube confirms upload",
  failedMedia: "retain for up to 24 hours for retry, then delete",
  sourceDownloads: "do not persist unless rights allow and processing requires it",
  operationalMetadata: "retain only video ID, timestamps, status, rights evidence and aggregate analytics"
});
