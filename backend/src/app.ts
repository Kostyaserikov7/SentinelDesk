import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import { connectDatabase } from "./db.js";
import type { Config } from "./config.js";
import { HttpError, notFound, respondError } from "./http.js";
import { setupLimits } from "./limits.js";
import { setupSecurityAudit } from "./security-audit.js";
import { authRouter } from "./auth.js";
import { setupSessions } from "./sessions.js";
import { ticketsRouter } from "./tickets.js";
import { adminRouter } from "./admin.js";
import { guestRequestsRouter } from "./guest-requests.js";

const rejectBrotli: RequestHandler = (req, _res, next) => {
  const encodings = (req.headers["content-encoding"] ?? "").split(",")
    .map((value) => value.trim().toLowerCase());
  if (encodings.includes("br")) {
    next(new HttpError(415, "UNSUPPORTED_ENCODING", "Сжатие Brotli во входящих запросах не поддерживается."));
    return;
  }
  next();
};

export function createApp(config: Config) {
  const db = connectDatabase(config.DATABASE_URL);
  const app = express();
  const sessions = setupSessions(config, db);
  const limits = setupLimits(db, config);
  const audit = setupSecurityAudit(db, limits, config.SESSION_SECRET);
  app.disable("x-powered-by");
  app.set("trust proxy", (address: string, hop: number) => hop === 0 &&
    address.replace(/^::ffff:/, "") === config.APP_PROXY_IP);
  app.use("/api", (_req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set({ "Cache-Control": "no-store", "X-Request-Id": res.locals.requestId });
    next();
  });
  app.use("/api", audit.middleware);
  app.get("/api/ready", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1 FROM "Service" LIMIT 1`;
      res.json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });
  app.use("/api", sessions.origin, limits.edge, sessions.middleware, sessions.csrf, limits.subject, rejectBrotli,
    express.json({ limit: "20kb" }));
  app.use("/api", authRouter(db, config, limits));
  app.use("/api", ticketsRouter(db));
  app.use("/api", guestRequestsRouter(db, limits));
  app.use("/api", adminRouter(db));
  app.use("/api", () => { throw notFound(); });
  app.use(respondError);
  return { app, db, close: async () => {
    limits.close();
    await audit.close();
    return Promise.all([db.$disconnect(), sessions.close()]);
  } };
}
