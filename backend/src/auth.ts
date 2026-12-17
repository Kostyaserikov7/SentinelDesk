import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { Secret } from "otpauth";
import type { Limits } from "./limits.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { Config } from "./config.js";
import { conflict, HttpError, invalidAuth, isPrismaError, notFound, parse } from "./http.js";
import { invitationDigest, invitationField } from "./invitations.js";
import { serializable } from "./tickets.js";
import {
  assertNewPassword, checkPassword, codeDigest, credentialsField, emailField, factorField, factorStep, hashPassword,
  makeEnrollment, makeRecovery, nameField, passwordField, totpField,
  type Factor,
} from "./security.js";
import {
  actor, CHALLENGE, cookieFlags, COOKIE_NAME, csrfToken, destroy, establish, publicUser, replacementCsrfToken, requireMutationActor, requireRecent,
  requireUser, revokeUserSessions, rotate, sessionHandle, sessionUser, updateSession, userSessions, wasVerified, type PublicUser,
} from "./sessions.js";
import { technicalLog } from "./technical-log.js";
import { createTotpVault, type TotpVault } from "./totp-vault.js";

const login = z.object({ email: emailField, password: passwordField }).strict();
const signup = login.extend({ name: nameField, invitation: invitationField.optional() }).strict();
const dummyFactor = new Secret({ size: 20 }).base32;
const verifyNew = z.object({ code: totpField }).strict();
const empty = z.object({}).strict();
const workingAccount = {
  ...publicUser, sessionVersion: true, passwordHash: true, totpCipher: true, active: true,
} satisfies Prisma.UserSelect;
type Account = Prisma.UserGetPayload<{ select: typeof workingAccount }>;

function visibleUser(account: Account) {
  const { id, name, email, role } = account;
  return { id, name, email, role };
}

function openFactor(vault: TotpVault, ...args: Parameters<TotpVault["open"]>) {
  try {
    return vault.open(...args);
  } catch {
    technicalLog("TOTP_ENVELOPE");
    throw invalidAuth();
  }
}

async function consumeFactor(tx: Prisma.TransactionClient, account: Account, input: Factor, key: string, vault: TotpVault) {
  const where = { id: account.id, active: true, sessionVersion: account.sessionVersion };
  if (input.method === "recovery") {
    const digest = codeDigest(key, input.code);
    if (!digest) throw invalidAuth();
    const result = await tx.recoveryCode.deleteMany({ where: { userId: account.id, digest, user: where } });
    if (result.count !== 1) throw invalidAuth();
    return;
  }
  const secret = openFactor(vault, account.totpCipher, { slot: "account", id: account.id });
  const step = factorStep(secret, input.code);
  if (step === null) throw invalidAuth();
  const [result] = await tx.$queryRaw<{ updated: boolean }[]>`
    SELECT desk_priv.advance_totp(${account.id}::uuid, ${account.sessionVersion}::integer, ${step}::integer) AS updated`;
  if (!result.updated) throw invalidAuth();
}

export function authRouter(db: PrismaClient, config: Config, limits: Limits) {
  const router = Router();
  const requireAccount = requireUser(db);
  const emailPrincipal = (req: Request) => {
    const email = emailField.safeParse(req.body?.email);
    return email.success ? limits.account(email.data) : undefined;
  };
  const passwordLimit = limits.auth("password", emailPrincipal);
  const registrationLimit = limits.auth("registration", emailPrincipal);
  const enrollmentLimit = limits.auth("registration", (req) => req.session.enrollment?.rateSubject);
  const factorLimit = limits.auth("factor", (req, res) => {
    const challenge = req.session.challenge;
    if (challenge) return challenge.rateSubject;
    return res.locals.user && limits.account(actor(res).email);
  });
  const key = config.TOTP_KEY;
  const vault = createTotpVault(config);

  router.get("/session", async (req, res) => {
    const user = await sessionUser(db, req);
    if (req.session.auth && !user) await rotate(req);
    if (!user) await limits.guest(req, res);
    const stage = (req.session.challenge?.expiresAt ?? 0) > Date.now() ? "factor" : null;
    res.json({ csrfToken: csrfToken(req), user, stage, recent: user !== null && wasVerified(req) });
  });

  router.post(["/register/start", "/register/finish", "/login/password", "/login/factor"], () => {
    throw new HttpError(410, "AUTH_FLOW_UPDATED", "Обновите клиент для продолжения.");
  });

  router.post("/v2/register/start", registrationLimit.before, async (req: Request, res: Response) => {
    if (await sessionUser(db, req)) throw conflict("Сначала выйдите из текущего аккаунта.");
    const { name, email, password, invitation } = parse(signup, req.body);
    assertNewPassword(password, email, name);
    const digest = invitation === undefined ? null : invitationDigest(invitation);
    const pendingFor = (now: Date) => ({ email, expiresAt: { gt: now } });
    const checkInvite = async (tx: Prisma.TransactionClient, now: Date) => {
      if (!digest) return null;
      const invite = await tx.registrationInvite.findFirst({
        where: { digest, email, expiresAt: { gt: now } }, select: { expiresAt: true },
      });
      if (!invite) throw invalidAuth();
      return invite;
    };
    await checkInvite(db, new Date());
    await limits.signup(req, res, email);
    if (await db.registrationEnrollment.findFirst({ where: pendingFor(new Date()), select: { id: true } })) throw invalidAuth();
    const passwordHash = await hashPassword(password);
    const enrollment = await makeEnrollment(email);
    await rotate(req);
    req.session.cookie.maxAge = CHALLENGE;
    const id = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT true FROM pg_advisory_xact_lock(hashtextextended(${email}, 0))`;
      const now = new Date();
      const invite = await checkInvite(tx, now);
      if (await tx.registrationEnrollment.findFirst({ where: pendingFor(now), select: { id: true } })) throw invalidAuth();
      await tx.registrationEnrollment.create({ data: {
        id, name, email, passwordHash, inviteDigest: digest,
        cipher: vault.seal(enrollment.secret, { slot: "registration", id: req.sessionID }),
        expiresAt: new Date(Math.min(invite?.expiresAt.getTime() ?? Infinity, now.getTime() + CHALLENGE)),
      } });
    });
    req.session.enrollment = { id, rateSubject: limits.account(email) };
    res.status(201).json({ csrfToken: csrfToken(req), ...enrollment });
  }, registrationLimit.after);

  router.post("/v2/register/finish", enrollmentLimit.before, async (req: Request, res: Response) => {
    const { code } = parse(verifyNew, req.body);
    const pending = req.session.enrollment;
    if (!pending) throw invalidAuth();
    const user = await serializable(db, async (tx) => {
      const now = new Date();
      const enrollment = await tx.registrationEnrollment.findFirst({ where: { id: pending.id, expiresAt: { gt: now } } });
      if (!enrollment) throw invalidAuth();
      const secret = openFactor(vault, enrollment.cipher, { slot: "registration", id: req.sessionID });
      const step = factorStep(secret, code);
      if (step === null) throw invalidAuth();
      if (enrollment.inviteDigest !== null) {
        const claim = await tx.registrationInvite.deleteMany({ where: {
          digest: enrollment.inviteDigest, email: enrollment.email, expiresAt: { gt: now },
        } });
        if (claim.count !== 1) throw invalidAuth();
      }
      if (await tx.user.findUnique({ where: { email: enrollment.email }, select: { id: true } })) throw invalidAuth();
      await tx.registrationEnrollment.delete({ where: { id: pending.id } });
      const recovery = makeRecovery(key);
      const id = randomUUID();
      const cipher = vault.seal(secret, { slot: "account", id });
      const [account] = await tx.$queryRaw<PublicUser[]>`SELECT * FROM desk_priv.register_user(
        ${id}::uuid, ${enrollment.name}, ${enrollment.email}, ${enrollment.passwordHash}, ${cipher}, ${step}::integer)`;
      if (!account || account.role !== "USER") throw invalidAuth();
      await tx.recoveryCode.createMany({ data: recovery.records.map((record) => ({ userId: id, ...record })) });
      return { account, codes: recovery.codes };
    }).catch((error: unknown) => {
      if (isPrismaError(error, "P2002") || isPrismaError(error, "P2025")) throw invalidAuth();
      throw error;
    });
    res.locals.auditUserId = user.account.id;
    res.status(201).json({ csrfToken: await establish(req, user.account.id, 0), user: user.account, codes: user.codes });
  }, enrollmentLimit.after);

  router.post("/v2/login/password", passwordLimit.before, async (req: Request, res: Response) => {
    if (await sessionUser(db, req)) throw conflict("Сначала выйдите из текущего аккаунта.");
    const { email, password } = parse(login, req.body);
    const account = await db.user.findUnique({ where: { email }, select: workingAccount });
    const correct = await checkPassword(account?.passwordHash, password);
    const accepted = correct && account?.active ? account : undefined;
    res.locals.invalidPassword = !accepted;
    res.locals.auditUserId = account?.id;
    res.locals.authThreshold = !accepted && res.locals.passwordThreshold === true;
    await rotate(req);
    req.session.cookie.maxAge = CHALLENGE;
    req.session.challenge = { userId: accepted?.id ?? randomUUID(), version: accepted?.sessionVersion ?? -1,
      expiresAt: Date.now() + CHALLENGE,
      // An unverified email must not select the real account's MFA budget. Only
      // the active account verified by the password step gets an account subject.
      rateSubject: accepted ? limits.account(accepted.email) : undefined };
    res.json({ csrfToken: csrfToken(req) });
  }, passwordLimit.after);

  router.post("/v2/login/factor", factorLimit.before, async (req: Request, res: Response) => {
    const input = parse(factorField, req.body);
    const challenge = req.session.challenge;
    if (!challenge || challenge.expiresAt <= Date.now()) throw invalidAuth();
    const account = await db.user.findFirst({
      where: { id: challenge.userId, active: true, sessionVersion: challenge.version }, select: workingAccount,
    });
    await db.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`UPDATE "session"
        SET sess = sess - 'challenge'
        WHERE sid = ${req.sessionID} AND expire > CURRENT_TIMESTAMP
        AND sess #>> '{challenge,userId}' = ${challenge.userId}
        AND sess #>> '{challenge,expiresAt}' = ${String(challenge.expiresAt)}
        AND (sess #>> '{challenge,expiresAt}')::double precision > ${Date.now()}`;
      if (claimed !== 1) throw invalidAuth();
      if (!account) {
        if (input.method === "totp") factorStep(dummyFactor, input.code);
        else codeDigest(key, input.code);
        throw invalidAuth();
      }
      await consumeFactor(tx, account, input, key, vault);
    });
    if (!account) throw invalidAuth();
    res.locals.auditUserId = account.id;
    res.json({ csrfToken: await establish(req, account.id, account.sessionVersion), user: visibleUser(account) });
  }, factorLimit.after);

  router.post("/logout", async (req, res) => {
    parse(empty, req.body);
    await destroy(req);
    res.clearCookie(COOKIE_NAME, cookieFlags).json({ ok: true });
  });

  async function checkCurrent<T>(req: Request, res: Response, input: z.infer<typeof credentialsField>,
    action: (tx: Prisma.TransactionClient, account: Account) => Promise<T>) {
    const account = await db.user.findFirst({
      where: { id: actor(res).id, active: true, sessionVersion: req.session.auth!.version }, select: workingAccount,
    });
    const correct = await checkPassword(account?.passwordHash, input.password);
    if (!account || !correct) throw invalidAuth();
    return db.$transaction(async (tx) => {
      await consumeFactor(tx, account, input, key, vault);
      return action(tx, account);
    });
  }

  router.post("/security/reauth", requireAccount, factorLimit.before, async (req: Request, res: Response) => {
    const csrfToken = await checkCurrent(req, res, parse(credentialsField, req.body), async (tx) => {
      const current = replacementCsrfToken(req);
      await updateSession(tx, req, { verifiedAt: Date.now(), csrfToken: current });
      return current;
    });
    res.json({ ok: true, csrfToken });
  }, factorLimit.after);

  const passwordChange = credentialsField.extend({ newPassword: passwordField }).strict();
  router.post("/security/password", requireAccount, factorLimit.before, async (req: Request, res: Response) => {
    const input = parse(passwordChange, req.body);
    const user = actor(res);
    assertNewPassword(input.newPassword, user.email, user.name);
    if (input.password === input.newPassword) {
      throw new HttpError(400, "PASSWORD_POLICY", "Новый пароль должен отличаться от текущего.");
    }
    const version = await checkCurrent(req, res, input, async (tx, account) => {
      const hash = await hashPassword(input.newPassword);
      const [result] = await tx.$queryRaw<{ updated: boolean }[]>`
        SELECT desk_priv.change_password(${account.id}::uuid, ${account.sessionVersion}::integer,
          ${req.sessionID}, ${hash}) AS updated`;
      if (!result.updated) throw invalidAuth();
      await revokeUserSessions(tx, account.id);
      return account.sessionVersion + 1;
    });
    res.json({ ok: true, csrfToken: await establish(req, user.id, version) });
  }, factorLimit.after);

  router.get("/security/sessions", requireAccount, async (req, res) => {
    const rows = await userSessions(db, actor(res).id, req.session.auth!.version);
    res.json({ items: rows.map((row) => ({
      id: sessionHandle(config.SESSION_SECRET, row.sid), createdAt: new Date(row.createdAt),
      expiresAt: row.expiresAt, current: row.sid === req.sessionID,
    })) });
  });

  router.post("/security/sessions/revoke", requireAccount, async (req, res) => {
    const { id } = parse(z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), req.body);
    const current = await serializable(db, async (tx) => {
      const who = await requireMutationActor(tx, req);
      requireRecent(req);
      const rows = await userSessions(tx, who.id, req.session.auth!.version);
      const selected = rows.find((row) => sessionHandle(config.SESSION_SECRET, row.sid) === id);
      if (!selected) throw notFound();
      const removed = await tx.$executeRaw`DELETE FROM "session" WHERE sid = ${selected.sid}
        AND sess #>> '{auth,userId}' = ${who.id}`;
      if (removed !== 1) throw notFound();
      return selected.sid === req.sessionID;
    });
    if (current) {
      await destroy(req);
      res.clearCookie(COOKIE_NAME, cookieFlags);
    }
    res.json({ ok: true });
  });

  router.post("/security/recovery-codes", requireAccount, async (req, res) => {
    parse(empty, req.body);
    const version = req.session.auth!.version;
    const recovery = makeRecovery(key);
    const userId = await serializable(db, async (tx) => {
      const { id } = await requireMutationActor(tx, req);
      requireRecent(req);
      const [current] = await tx.$queryRaw<{ updated: boolean }[]>`
        SELECT desk_priv.advance_session_version(${id}::uuid, ${version}::integer) AS updated`;
      if (!current.updated) throw invalidAuth();
      await tx.recoveryCode.deleteMany({ where: { userId: id } });
      await tx.recoveryCode.createMany({ data: recovery.records.map((code) => ({ userId: id, ...code })) });
      await revokeUserSessions(tx, id);
      return id;
    });
    res.json({ csrfToken: await establish(req, userId, version + 1), codes: recovery.codes });
  });

  for (const [path, method] of [["factor", "totp"], ["recovery", "recovery"]] as const) {
    router.post("/security/" + path + "/start", requireAccount, factorLimit.before, async (req: Request, res: Response) => {
      const input = parse(credentialsField, req.body);
      if (input.method !== method) throw new HttpError(400, "VALIDATION", "Выберите подходящий способ подтверждения.");
      const enrollment = await checkCurrent(req, res, input, async (tx, account) => {
        const next = await makeEnrollment(account.email);
        const id = randomUUID();
        await tx.factorEnrollment.create({ data: {
          id, userId: account.id, cipher: vault.seal(next.secret, { slot: "replacement", id: req.sessionID }),
          version: account.sessionVersion, expiresAt: new Date(Date.now() + CHALLENGE),
        } });
        await updateSession(tx, req, { factor: { id } });
        return next;
      });
      res.json(enrollment);
    }, factorLimit.after);
  }

  router.post("/security/factor/finish", requireAccount, factorLimit.before, async (req: Request, res: Response) => {
    const { code } = parse(verifyNew, req.body);
    const pending = req.session.factor;
    if (!pending) throw invalidAuth();
    const recovery = makeRecovery(key);
    const { user, version } = await serializable(db, async (tx) => {
      const user = await requireMutationActor(tx, req);
      const enrollment = await tx.factorEnrollment.findFirst({ where: {
        id: pending.id, userId: user.id, version: req.session.auth!.version, expiresAt: { gt: new Date() },
      } });
      if (!enrollment) throw invalidAuth();
      const secret = openFactor(vault, enrollment.cipher, { slot: "replacement", id: req.sessionID });
      const step = factorStep(secret, code);
      if (step === null) throw invalidAuth();
      const cipher = vault.seal(secret, { slot: "account", id: user.id });
      const [result] = await tx.$queryRaw<{ updated: boolean }[]>`SELECT desk_priv.replace_factor(
        ${user.id}::uuid, ${enrollment.version}::integer, ${cipher}, ${step}::integer) AS updated`;
      if (!result.updated) throw invalidAuth();
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.recoveryCode.createMany({ data: recovery.records.map((item) => ({ userId: user.id, ...item })) });
      await tx.factorEnrollment.deleteMany({ where: { userId: user.id } });
      await revokeUserSessions(tx, user.id);
      return { user, version: enrollment.version + 1 };
    });
    res.json({ csrfToken: await establish(req, user.id, version), user, codes: recovery.codes });
  }, factorLimit.after);
  return router;
}
