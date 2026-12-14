import { createHmac } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { Pool } from "pg";
import { csrfSync } from "csrf-sync";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Config } from "./config.js";
import { forbidden, HttpError, singleHeader } from "./http.js";
import { technicalLog } from "./technical-log.js";

export const COOKIE_NAME = "__Host-sentineldesk";
export const IDLE = 25 * 60_000;
export const CHALLENGE = 8 * 60_000;
const ABSOLUTE = 8 * 60 * 60_000;
const RECENT = 5 * 60_000;
export const cookieFlags = { httpOnly: true, secure: true, sameSite: "strict", path: "/" } as const;
export const publicUser = { id: true, name: true, email: true, role: true } satisfies Prisma.UserSelect;
export type PublicUser = Prisma.UserGetPayload<{ select: typeof publicUser }>;
type AuthState = { userId: string; version: number; createdAt: number; expiresAt: number };
type FactorState = { id: string };

declare module "express-session" {
  interface SessionData {
    auth?: AuthState;
    enrollment?: { id: string; rateSubject: string };
    challenge?: { userId: string; version: number; expiresAt: number; rateSubject?: string };
    factor?: FactorState | null;
    verifiedAt?: number;
  }
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const { generateToken, csrfSynchronisedProtection } = csrfSync({
  getTokenFromRequest: (req) => {
    const header = singleHeader(req, "x-csrf-token");
    return header && /^[a-f0-9]{256}$/.test(header) ? header : "";
  },
  errorConfig: { statusCode: 403, message: "Недействительный защитный токен.", code: "CSRF" },
});
export const csrfToken = generateToken;

export function replacementCsrfToken(req: Request) {
  const prior = req.session.csrfToken;
  try { return generateToken(req, true); } finally { req.session.csrfToken = prior; }
}

export function setupSessions(config: Config, db: PrismaClient) {
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 5, connectionTimeoutMillis: 2500 });
  pool.on("error", () => technicalLog("SESSION_POOL"));
  const Store = connectPgSimple(session);
  const store = new Store({
    pool, tableName: "session", createTableIfMissing: false, pruneSessionInterval: 180,
    errorLog: () => technicalLog("SESSION_STORE"),
  });
  const middleware = session({
    name: COOKIE_NAME,
    secret: config.SESSION_SECRET,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { ...cookieFlags, maxAge: IDLE },
  });
  const origin = (req: Request, _res: Response, next: NextFunction) => {
    if (safeMethods.has(req.method) && req.headers.origin === undefined) return next();
    if (singleHeader(req, "origin") !== config.PUBLIC_ORIGIN) {
      return next(new HttpError(403, "ORIGIN", "Источник запроса не разрешён."));
    }
    return next();
  };
  const csrf = (req: Request, res: Response, next: NextFunction) => {
    if (safeMethods.has(req.method)) return next();
    return csrfSynchronisedProtection(req, res, (error?: unknown) => next(error ?
      new HttpError(403, "CSRF", "Защитный токен устарел. Обновите страницу.") : undefined));
  };
  const cleanup = setInterval(() => {
    const expiry = { expiresAt: { lte: new Date() } };
    void db.$transaction([
      db.registrationEnrollment.deleteMany({ where: expiry }),
      db.registrationInvite.deleteMany({ where: expiry }),
      db.factorEnrollment.deleteMany({ where: expiry }),
      db.$queryRaw`SELECT 1 FROM desk_expire_session_revocations()`,
    ]).catch(() => technicalLog("ENROLLMENT_RETENTION"));
  }, 180_000);
  cleanup.unref();
  return { middleware, origin, csrf, close: async () => {
    clearInterval(cleanup);
    store.close();
    await pool.end();
  } };
}

export function rotate(req: Request) {
  return new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
}

export function destroy(req: Request) {
  return new Promise<void>((resolve, reject) => req.session.destroy((error) => error ? reject(error) : resolve()));
}

export async function establish(req: Request, userId: string, version: number) {
  await rotate(req);
  const now = Date.now();
  req.session.auth = { userId, version, createdAt: now, expiresAt: now + ABSOLUTE };
  return csrfToken(req);
}

export async function sessionUser(db: Prisma.TransactionClient, req: Request) {
  const auth = req.session.auth;
  if (!auth || auth.expiresAt <= Date.now()) return null;
  return db.user.findFirst({
    where: { id: auth.userId, active: true, sessionVersion: auth.version },
    select: publicUser,
  });
}

export async function requireMutationActor(db: Prisma.TransactionClient, req: Request) {
  const account = await sessionUser(db, req);
  if (!account) throw new HttpError(401, "AUTH_REQUIRED", "Войдите, чтобы продолжить.");
  return account;
}

export function requireUser(db: PrismaClient, admin = false) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = await sessionUser(db, req);
    if (!user) throw new HttpError(401, "AUTH_REQUIRED", "Войдите, чтобы продолжить.");
    if (admin && user.role !== "ADMIN") throw forbidden();
    res.locals.user = user;
    next();
  };
}

export function actor(res: Response): PublicUser {
  return res.locals.user as PublicUser;
}

export function wasVerified(req: Request) {
  const elapsed = Date.now() - (req.session.verifiedAt ?? 0);
  return elapsed >= 0 && elapsed <= RECENT;
}

export function requireRecent(req: Request) {
  if (!wasVerified(req)) throw new HttpError(403, "REAUTH_REQUIRED", "Подтвердите пароль и второй фактор.");
}

export async function updateSession(db: Prisma.TransactionClient, req: Request, data: { verifiedAt?: number; csrfToken?: string; factor?: FactorState | null }) {
  const count = await db.$executeRaw`UPDATE "session"
    SET sess = sess || ${JSON.stringify(data)}::jsonb
    WHERE sid = ${req.sessionID} AND expire > CURRENT_TIMESTAMP`;
  if (count !== 1) throw new HttpError(401, "AUTH_REQUIRED", "Сессия завершена.");
}

export function sessionHandle(key: string, sid: string) {
  return createHmac("sha256", key).update("session:" + sid).digest("hex");
}

export function userSessions(db: Prisma.TransactionClient, userId: string, version: number) {
  return db.$queryRaw<{ sid: string; createdAt: number; expiresAt: Date }[]>`SELECT sid,
    (sess #>> '{auth,createdAt}')::double precision AS "createdAt",
    LEAST(expire, to_timestamp((sess #>> '{auth,expiresAt}')::double precision / 1000)) AS "expiresAt"
    FROM "session" WHERE sess #>> '{auth,userId}' = ${userId}
    AND sess #>> '{auth,version}' = ${String(version)}
    AND expire > CURRENT_TIMESTAMP
    AND (sess #>> '{auth,expiresAt}')::double precision > ${Date.now()}
    ORDER BY "createdAt" DESC`;
}

export function revokeUserSessions(db: Prisma.TransactionClient, userId: string) {
  return db.$executeRaw`DELETE FROM "session" WHERE sess #>> '{auth,userId}' = ${userId}`;
}
