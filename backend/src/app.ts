import express from "express";
import { pinoHttp } from "pino-http";
import crypto from "crypto";
import { httpLoggerOptions, logger } from "./logger.js";
import { register, httpRequestDuration, httpRequestsTotal } from "./metrics.js";
import { execRouter } from "./routes/exec.js";
import { mcpRouter } from "./mcp/routes.js";
import { adminRouter } from "./routes/admin.js";
import { authMiddleware } from "./auth/middleware.js";
import { startSessionReaper } from "./session/session.js";

const REQUEST_ID_REGEX = /^[\w.-]{1,128}$/;

export const app = express();
app.disable("x-powered-by");

app.use((req, _res, next) => {
  const supplied = req.headers["x-request-id"];
  req.id =
    typeof supplied === "string" && REQUEST_ID_REGEX.test(supplied)
      ? supplied
      : crypto.randomUUID();
  next();
});
app.use(pinoHttp(httpLoggerOptions));

app.use((req, res, next) => {
  const start = process.hrtime.bigint();

  res.on("finish", () => {
    const durationSec =
      Number(process.hrtime.bigint() - start) / 1_000_000_000;
    const labels = {
      method: req.method,
      // Never use the raw path: arbitrary URLs would each create a new series.
      route: req.route?.path ?? "unmatched",
      status_code: String(res.statusCode),
    };
    httpRequestDuration.observe(labels, durationSec);
    httpRequestsTotal.inc(labels);
  });

  next();
});

// Bodies are parsed only after authentication succeeds.
const parseJson = express.json({ limit: "10mb" });

app.use("/mcp", authMiddleware("exec"), parseJson, mcpRouter);
app.use("/exec", authMiddleware("exec"), parseJson, execRouter);
app.use("/admin", authMiddleware("admin"), parseJson, adminRouter);

app.get("/metrics", authMiddleware("metrics"), async (_req, res) => {
  res.set("Content-Type", register.contentType);
  res.end(await register.metrics());
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

app.get("/ready", (_req, res) => {
  const checks = {
    memoryOk: process.memoryUsage().heapUsed < 500 * 1024 * 1024,
  };
  const healthy = Object.values(checks).every(Boolean);
  res
    .status(healthy ? 200 : 503)
    .json({ status: healthy ? "ready" : "not_ready", checks });
});

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: "Payload too large. Maximum size is 10MB." });
    return;
  }
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "Malformed JSON payload" });
    return;
  }
  if (err?.expose && err.statusCode >= 400 && err.statusCode < 500) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  logger.error({ err, requestId: req.id }, "unhandled request error");
  res.status(500).json({ error: "Internal server error" });
});

startSessionReaper();
