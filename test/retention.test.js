import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { cleanupExpiredFailedWorkspaces, deleteUploadedJobWorkspace } from "../src/privacy/retention.js";

test("deletes only an uploaded job workspace inside the temp root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "media-retention-"));
  const job = path.join(root, "job-1");
  await mkdir(job);
  await writeFile(path.join(job, "video.mp4"), "temporary");
  try {
    const result = await deleteUploadedJobWorkspace({ tempRoot: root, jobDirectory: job });
    assert.equal(result.deleted, true);
    await assert.rejects(readFile(path.join(job, "video.mp4")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses to delete a directory outside the temp root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "media-retention-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "media-outside-"));
  try {
    await assert.rejects(
      deleteUploadedJobWorkspace({ tempRoot: root, jobDirectory: outside }),
      /outside the temporary media root/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("cleans only failed workspaces older than the recovery TTL", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "media-retention-"));
  const oldJob = path.join(root, "old");
  const newJob = path.join(root, "new");
  await mkdir(oldJob);
  await mkdir(newJob);
  const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const { utimes } = await import("node:fs/promises");
  await utimes(oldJob, oldTime, oldTime);
  try {
    const result = await cleanupExpiredFailedWorkspaces({
      tempRoot: root,
      jobDirectories: [oldJob, newJob],
      now: new Date(),
      ttlHours: 24
    });
    assert.equal(result.removedCount, 1);
    await assert.rejects(readFile(path.join(oldJob, "missing")));
    await mkdir(path.join(newJob, "still-here"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects unsafe recovery TTL values", async () => {
  await assert.rejects(
    cleanupExpiredFailedWorkspaces({ tempRoot: os.tmpdir(), jobDirectories: [], ttlHours: 0 }),
    /between 1 and 168/
  );
});
