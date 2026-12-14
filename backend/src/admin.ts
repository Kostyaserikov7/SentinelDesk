import { Router, type Request } from "express";
import { Status, type Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { conflict, forbidden, notFound, parse } from "./http.js";
import { textField } from "./security.js";
import { actor, publicUser, requireRecent, requireUser, revokeUserSessions } from "./sessions.js";
import { contains, identifier, pageFields, serializable, serviceFields, ticketPage, ticketQuery, windowOf } from "./tickets.js";

const page = z.object(pageFields).strict();
const statusChange = z.object({ status: z.enum(Status), version: z.number().int().min(0).max(2147483646) }).strict();
const activeChange = z.object({ active: z.boolean() }).strict();
const roleChange = z.object({ action: z.literal("demote") }).strict();
const serviceCreate = z.object({
  name: textField(2, 100),
  description: textField(1, 500, true),
}).strict();
const serviceEdit = serviceCreate.partial().extend({
  active: z.boolean().optional(), version: z.number().int().min(0).max(2147483646),
}).strict()
  .refine((value) => Object.keys(value).length > 1);
const transitions: Partial<Record<Status, Status>> = { NEW: "IN_PROGRESS", IN_PROGRESS: "CLOSED" };
const userFields = { ...publicUser, active: true, createdAt: true } satisfies Prisma.UserSelect;
const auditFields = {
  id: true, createdAt: true, action: true, result: true, objectType: true, objectId: true,
  actor: { select: { id: true, name: true } },
} satisfies Prisma.AuditSelect;

async function checkAdmin(tx: Prisma.TransactionClient, req: Request, actorId: string) {
  const active = await tx.user.findFirst({
    where: { id: actorId, active: true, role: "ADMIN", sessionVersion: req.session.auth!.version },
    select: { id: true },
  });
  if (!active) throw forbidden();
  requireRecent(req);
}

function audit(tx: Prisma.TransactionClient, actorId: string, action: string, objectType: string, objectId: string) {
  return tx.audit.create({ data: { actorId, action, result: "SUCCESS", objectType, objectId }, select: { id: true } });
}

async function protectActiveAdmin(tx: Prisma.TransactionClient) {
  if (await tx.user.count({ where: { role: "ADMIN", active: true } }) <= 1) {
    throw conflict("В системе должен остаться активный администратор.");
  }
}

export function adminRouter(db: PrismaClient) {
  const router = Router();
  router.use(["/admin", "/v2/admin"], requireUser(db, true));

  router.get("/admin/tickets", async (req, res) => {
    res.json(await ticketPage(db, parse(ticketQuery, req.query)));
  });

  router.patch("/admin/tickets/:id", async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { status, version } = parse(statusChange, req.body);
    const actorId = actor(res).id;
    const changed = await serializable(db, async (tx) => {
      await checkAdmin(tx, req, actorId);
      const current = await tx.ticket.findUnique({ where: { id }, select: { status: true, version: true } });
      if (!current) throw notFound();
      if (current.version !== version) throw conflict("Заявка была изменена. Обновите данные и повторите.");
      if (transitions[current.status] !== status) throw conflict("Этот переход статуса недоступен.");
      const result = await tx.ticket.updateMany({
        where: { id, version }, data: { status, version: { increment: 1 } },
      });
      if (result.count !== 1) throw conflict("Заявка была изменена. Обновите данные и повторите.");
      await tx.statusEvent.create({ data: { from: current.status, to: status, ticketId: id, actorId } });
      await audit(tx, actorId, "TICKET_STATUS", "TICKET", id);
      return { id, status, version: version + 1 };
    });
    res.json(changed);
  });

  router.get("/admin/users", async (req, res) => {
    const query = parse(page, req.query);
    const search = contains(query.q);
    const where: Prisma.UserWhereInput = query.q ? { OR: [{ name: search }, { email: search }] } : {};
    const window = windowOf(query);
    const [items, total] = await db.$transaction([
      db.user.findMany({ ...window, orderBy: [...window.orderBy], where, select: userFields }), db.user.count({ where }),
    ], { isolationLevel: "RepeatableRead" });
    res.json({ items, total, page: query.page, pageSize: query.pageSize });
  });

  router.patch("/admin/users/:id", async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { active } = parse(activeChange, req.body);
    const actorId = actor(res).id;
    const changed = await db.$transaction(async (tx) => {
      // Take one transaction-scoped lock before reading either the actor or the active-admin count.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(3742688704)`;
      await checkAdmin(tx, req, actorId);
      const current = await tx.user.findUnique({ where: { id }, select: { active: true, role: true } });
      if (!current) throw notFound();
      if (current.active === active) return { id, active };
      if (!active && current.role === "ADMIN") await protectActiveAdmin(tx);
      const [updated] = await tx.$queryRaw<{ allowed: boolean }[]>`SELECT desk_priv.change_user(
        ${actorId}::uuid, ${req.session.auth!.version}::integer, ${id}::uuid, ${active ? "unblock" : "block"}) AS allowed`;
      if (!updated.allowed) throw forbidden();
      await revokeUserSessions(tx, id);
      await audit(tx, actorId, active ? "USER_UNBLOCK" : "USER_BLOCK", "USER", id);
      return { id, active };
    }, { isolationLevel: "ReadCommitted" });
    res.json(changed);
  });

  router.patch("/v2/admin/users/:id/role", async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { action } = parse(roleChange, req.body);
    const actorId = actor(res).id;
    const updated = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(3742688704)`;
      await checkAdmin(tx, req, actorId);
      if (id === actorId) throw forbidden();
      const current = await tx.user.findUnique({ where: { id }, select: { active: true, role: true } });
      if (!current) throw notFound();
      const role = "USER";
      if (current.role === role) return { id, role };
      if (current.active) await protectActiveAdmin(tx);
      const [updated] = await tx.$queryRaw<{ allowed: boolean }[]>`SELECT desk_priv.change_user(
        ${actorId}::uuid, ${req.session.auth!.version}::integer, ${id}::uuid, ${action}) AS allowed`;
      if (!updated.allowed) throw forbidden();
      await revokeUserSessions(tx, id);
      await audit(tx, actorId, "USER_DEMOTE", "USER", id);
      return { id, role };
    }, { isolationLevel: "ReadCommitted" });
    res.json(updated);
  });

  router.get("/admin/services", async (req, res) => {
    const query = parse(page, req.query);
    const search = contains(query.q);
    const where: Prisma.ServiceWhereInput = query.q ? { OR: [{ name: search }, { description: search }] } : {};
    const window = windowOf(query);
    const [items, total] = await db.$transaction([
      db.service.findMany({ ...window, orderBy: [...window.orderBy], where, select: serviceFields }), db.service.count({ where }),
    ], { isolationLevel: "RepeatableRead" });
    res.json({ items, total, page: query.page, pageSize: query.pageSize });
  });

  router.post("/admin/services", async (req, res) => {
    const input = parse(serviceCreate, req.body);
    const actorId = actor(res).id;
    const item = await serializable(db, async (tx) => {
      await checkAdmin(tx, req, actorId);
      const created = await tx.service.create({ data: input, select: serviceFields });
      await audit(tx, actorId, "SERVICE_CREATE", "SERVICE", created.id);
      return created;
    });
    res.status(201).json(item);
  });

  router.patch("/admin/services/:id", async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { version, ...input } = parse(serviceEdit, req.body);
    const actorId = actor(res).id;
    const item = await serializable(db, async (tx) => {
      await checkAdmin(tx, req, actorId);
      const current = await tx.service.findUnique({ where: { id }, select: { id: true, active: true } });
      if (!current) throw notFound();
      const [changed] = await tx.service.updateManyAndReturn({
        where: { id, version },
        data: { ...input, version: { increment: 1 } },
        select: serviceFields,
      });
      if (!changed) throw conflict("Услуга уже изменена. Закройте форму и откройте услугу заново.");
      const action = input.active === false && current.active ? "SERVICE_DISABLE" : "SERVICE_EDIT";
      res.locals.securityAction = action;
      await audit(tx, actorId, action, "SERVICE", id);
      return changed;
    });
    res.json(item);
  });

  router.get("/admin/audit", async (req, res) => {
    const query = parse(page, req.query);
    const search = contains(query.q);
    const where: Prisma.AuditWhereInput = query.q ? {
      OR: [{ action: search }, { objectType: search }, { actor: { name: search } }],
    } : {};
    const window = windowOf(query);
    const [items, total] = await db.$transaction([
      db.audit.findMany({ ...window, orderBy: [...window.orderBy], where, select: auditFields }), db.audit.count({ where }),
    ], { isolationLevel: "RepeatableRead" });
    res.json({ items, total, page: query.page, pageSize: query.pageSize });
  });
  return router;
}
