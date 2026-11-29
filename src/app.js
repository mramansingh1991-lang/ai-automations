import express from "express";
import helmet from "helmet";
import pino from "pino";
import pinoHttp from "pino-http";
import { env } from "./config/env.js";
import { channels } from "./config/channels.js";

const logger = pino({ level: env.LOG_LEVEL });
export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(pinoHttp({ logger }));

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "ai-media-automation",
    environment: env.NODE_ENV,
    publishingEnabled: env.PUBLISHING_ENABLED
  });
});

app.get("/api/channels", (_req, res) => {
  res.status(200).json({
    channels: channels.map(({ id, displayName, language, market, timezone, enabled, requiresHumanApproval }) => ({
      id, displayName, language, market, timezone, enabled, requiresHumanApproval
    }))
  });
});

app.use((err, _req, res, _next) => {
  logger.error({ err }, "Unhandled request error");
  res.status(500).json({ error: "Internal server error" });
});

export default app;
