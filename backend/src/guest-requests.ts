import { Router } from "express";
import { GuestStatus, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { conflict, forbidden, HttpError, notFound, parse } from "./http.js";
import type { Limits } from "./limits.js";
import { emailField, nameField, textField } from "./security.js";
import { requireMutationActor, requireRecent, requireUser } from "./sessions.js";
import { catalogPage, contains, identifier, pageFields, serializable, uuid, windowOf } from "./tickets.js";

const input = z.object({ name: nameField, email: emailField, serviceId: uuid, description: textField(5, 2000, true) }).strict();
const query = z.object({ ...pageFields, status: z.enum(GuestStatus).optional() }).strict();
const update = z.object({
  status: z.enum(["IN_PROGRESS", "COMPLETED", "REJECTED"]), version: z.number().int().min(0).max(2147483646),
}).strict();
const row = { id: true, name: true, status: true, version: true, createdAt: true, updatedAt: true,
  service: { select: { id: true, name: true } } } as const;
const transitions: Partial<Record<GuestStatus, GuestStatus[]>> = {
  NEW: ["IN_PROGRESS", "REJECTED"], IN_PROGRESS: ["COMPLETED", "REJECTED"],
};

export function guestRequestsRouter(db: PrismaClient, limits: Limits) {
  const router = Router();
  const admin = requireUser(db, true);

  router.get("/public/services", async (req, res) => {
    res.json(await catalogPage(db, req.query));
  });
  router.post("/public/requests", async (req, res) => {
    const data = parse(input, req.body);
    await limits.intake(res);
    const result = await serializable(db, async (tx) => {
      const service = await tx.service.findFirst({ where: { id: data.serviceId, active: true }, select: { id: true } });
      if (!service) throw new HttpError(409, "SERVICE_UNAVAILABLE", "Услуга недоступна.");
      return tx.guestRequest.create({ data, select: { id: true, status: true } });
    });
    res.status(201).json(result);
  });
  router.get("/admin/guest-requests", admin, async (req, res) => {
    const filters = parse(query, req.query);
    const where = { status: filters.status, name: filters.q ? contains(filters.q) : undefined };
    const window = windowOf(filters);
    const [items, total] = await db.$transaction([
      db.guestRequest.findMany({ ...window, orderBy: [...window.orderBy], where, select: row }),
      db.guestRequest.count({ where }),
    ], { isolationLevel: "RepeatableRead" });
    res.json({ items, total, page: filters.page, pageSize: filters.pageSize });
  });
  router.get("/admin/guest-requests/:id", admin, async (req, res) => {
    const { id } = parse(identifier, req.params);
    const item = await db.guestRequest.findUnique({ where: { id }, select: { ...row, email: true, description: true } });
    if (!item) throw notFound();
    res.locals.auditGuestRequestId = item.id;
    res.json(item);
  });
  router.patch("/admin/guest-requests/:id", admin, async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { status, version } = parse(update, req.body);
    const item = await serializable(db, async (tx) => {
      const who = await requireMutationActor(tx, req);
      if (who.role !== "ADMIN") throw forbidden();
      requireRecent(req);
      const current = await tx.guestRequest.findUnique({ where: { id }, select: { status: true, version: true } });
      if (!current) throw notFound();
      if (current.version !== version) throw conflict("Заявка была изменена. Откройте её заново.");
      if (!transitions[current.status]?.includes(status)) throw conflict("Этот переход статуса недоступен.");
      const changed = await tx.guestRequest.updateMany({ where: { id, version }, data: { status, version: { increment: 1 } } });
      if (changed.count !== 1) throw conflict("Заявка была изменена. Откройте её заново.");
      await tx.audit.create({ data: { actorId: who.id, action: "GUEST_REQUEST_STATUS", result: "SUCCESS", objectType: "GUEST_REQUEST", objectId: id } });
      return { id, status, version: version + 1 };
    });
    res.json(item);
  });
  return router;
}
