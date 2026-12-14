import { createHmac } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Limits } from "./limits.js";

const actions: Record<string, string> = {
  "POST /v2/register/start": "REGISTRATION_START",
  "POST /v2/register/finish": "REGISTRATION_FINISH",
  "POST /v2/login/password": "LOGIN_PASSWORD",
  "POST /v2/login/factor": "LOGIN_FACTOR",
  "POST /logout": "LOGOUT",
  "POST /security/reauth": "REAUTH",
  "POST /security/password": "PASSWORD_CHANGE",
  "POST /security/sessions/revoke": "SESSION_REVOKE",
  "POST /security/recovery-codes": "RECOVERY_CODES",
  "POST /security/factor/start": "FACTOR_START",
  "POST /security/recovery/start": "FACTOR_RECOVERY",
  "POST /security/factor/finish": "FACTOR_REPLACE",
  "GET /admin/tickets": "ADMIN_TICKETS_READ",
  "GET /admin/guest-requests": "ADMIN_GUEST_REQUESTS_READ",
  "GET /admin/guest-requests/:id": "ADMIN_GUEST_REQUEST_READ",
  "GET /admin/users": "ADMIN_USERS_READ",
  "GET /admin/services": "ADMIN_SERVICES_READ",
  "GET /admin/audit": "ADMIN_AUDIT_READ",
  "PATCH /admin/tickets/:id": "TICKET_STATUS",
  "PATCH /admin/users/:id": "USER_ACTIVITY",
  "PATCH /v2/admin/users/:id/role": "USER_ROLE",
  "POST /admin/services": "SERVICE_CREATE",
  "PATCH /admin/services/:id": "SERVICE_UPDATE",
};

const denials: Record<string, string> = {
  CSRF: "CSRF_REJECTED", ORIGIN: "ORIGIN_REJECTED", FORBIDDEN: "AUTHORIZATION_DENIED",
  AUTH_REQUIRED: "AUTHORIZATION_DENIED", REAUTH_REQUIRED: "REAUTH_REQUIRED",
  RATE_LIMIT: "RATE_LIMITED", BUSY: "RATE_LIMITED",
};

export function setupSecurityAudit(db: PrismaClient, limits: Limits, key: string) {
  const pending = new Set<Promise<void>>();
  const pseudonym = (scope: string, value: string) =>
    createHmac("sha256", key).update("audit:v1:" + scope + ":" + value).digest("hex");

  function classify(req: Request, res: Response): Prisma.SecurityEventCreateInput | undefined {
    const route = res.locals.routePolicy?.id as string | undefined;
    const code = res.locals.securityError as string | undefined;
    const privilegedComment = route === "POST /tickets/:id/comments" && res.locals.user?.role === "ADMIN";
    const resourceDenied = code === "NOT_FOUND" && res.locals.routePolicy?.access !== "public" && route;
    const kind = (code && denials[code]) || res.locals.securityAction ||
      (route && actions[route]) || (privilegedComment && "ADMIN_COMMENT") ||
      (resourceDenied && "RESOURCE_UNAVAILABLE");
    if (!kind || typeof res.locals.requestId !== "string") return;
    const failed = res.statusCode >= 400 || res.locals.invalidPassword === true;
    const actor = res.locals.user?.id ?? res.locals.auditUserId;
    const agent = req.get("User-Agent");
    return {
      kind, result: failed ? "FAILURE" : "SUCCESS", requestId: res.locals.requestId,
      code: code ?? (res.locals.invalidPassword ? "INVALID_AUTH" : null),
      subject: actor ? pseudonym("user", actor) : (res.locals.authSubject ?? null),
      objectId: !failed && kind === "ADMIN_GUEST_REQUEST_READ" ? res.locals.auditGuestRequestId : null,
      source: pseudonym("source", req.ip ?? req.socket.remoteAddress ?? "unknown"),
      client: agent ? pseudonym("client", agent.slice(0, 512)) : null,
    };
  }

  async function persist(event: Prisma.SecurityEventCreateInput) {
    try { await db.securityEvent.create({ data: event, select: { id: true } }); }
    catch {
      console.error(JSON.stringify({ ...event, createdAt: new Date().toISOString(), persistence: "fallback" }));
    }
  }

  async function record(event: Prisma.SecurityEventCreateInput, authThreshold: boolean) {
    await persist(event);
    let alert = authThreshold ? "AUTH_FAILURE_THRESHOLD" : undefined;
    try {
      if (!alert && event.kind === "RATE_LIMITED" && await limits.observe("request-spike", 60)) alert = "REQUEST_SPIKE";
      if (!alert && ["CSRF_REJECTED", "ORIGIN_REJECTED", "AUTHORIZATION_DENIED"].includes(event.kind) &&
          await limits.observe("request-denials", 40)) alert = "DENIAL_SPIKE";
    } catch {
      console.error(JSON.stringify({ kind: "SECURITY_ALERT_COUNTER", requestId: event.requestId }));
    }
    if (alert) {
      const notification = { ...event, kind: alert, result: "ALERT" };
      console.error(JSON.stringify({ ...notification, createdAt: new Date().toISOString() }));
      await persist(notification);
    }
  }

  const middleware: RequestHandler = (req, res, next) => {
    res.once("finish", () => {
      const event = classify(req, res);
      if (!event) return;
      if (pending.size >= 64) {
        console.error(JSON.stringify({ ...event, createdAt: new Date().toISOString(), persistence: "fallback" }));
        return;
      }
      const task = record(event, res.locals.authThreshold === true);
      pending.add(task);
      void task.finally(() => pending.delete(task));
    });
    next();
  };
  return { middleware, close: () => Promise.allSettled([...pending]) };
}
