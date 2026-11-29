import test from "node:test";
import assert from "node:assert/strict";

async function withServer(run) {
  const { default: app } = await import("../src/app.js");
  const server = app.listen(0);
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("health endpoint responds with service status", async () => {
  await withServer(async (base) => {
    const response = await fetch(base + "/health");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "ok");
  });
});

test("status endpoint exposes capability flags but no credentials", async () => {
  await withServer(async (base) => {
    const response = await fetch(base + "/api/status");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.channelLanguage, "hi");
    assert.equal(body.capabilities.videoRendering, false);
    assert.equal(body.capabilities.scheduledPublishing, false);
    assert.equal(JSON.stringify(body).includes("AIza"), false);
  });
});

test("protected trend endpoint fails closed when automation token is absent", async () => {
  await withServer(async (base) => {
    const response = await fetch(base + "/api/trends/india");
    assert.equal(response.status, 503);
  });
});

test("YouTube OAuth start fails clearly when client credentials are absent", async () => {
  await withServer(async (base) => {
    const response = await fetch(base + "/auth/youtube");
    assert.equal(response.status, 503);
  });
});
