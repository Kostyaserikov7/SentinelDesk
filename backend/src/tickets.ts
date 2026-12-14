import { Router } from "express";
import { Prisma, Status, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { HttpError, isTransactionConflict, notFound, parse } from "./http.js";
import { actor, requireMutationActor, requireRecent, requireUser, type PublicUser } from "./sessions.js";

import { textField } from "./security.js";

export const OPEN_QUOTA = 10;
export const uuid = z.uuid();
export const identifier = z.object({ id: uuid }).strict();
const decimal = z.string().regex(/^[1-9]\d{0,4}$/).transform(Number);
export const pageFields = {
  page: decimal.pipe(z.number().int().max(10_000)).default(1),
  pageSize: decimal.pipe(z.number().int().max(50)).default(20),
  q: textField(0, 120).default(""),
  sort: z.enum(["newest", "oldest"]).default("newest"),
};
export const ticketQuery = z.object({ ...pageFields, status: z.enum(Status).optional() }).strict();
const createTicket = z.object({
  subject: textField(3, 140),
  description: textField(5, 4000, true),
  serviceId: uuid,
}).strict();
const createComment = z.object({ body: textField(1, 2000, true) }).strict();
const commentPage = z.object({ commentsPage: pageFields.page }).strict();
const latest = { createdAt: "desc", id: "desc" } as const;
const named = { id: true, name: true } as const;
export const catalogFields = { ...named, version: true, description: true };
const catalogQuery = z.object({ page: pageFields.page, pageSize: pageFields.pageSize, q: pageFields.q, id: uuid.optional() }).strict();
export async function catalogPage(db: PrismaClient, input: unknown) {
  const { page, pageSize, q, id } = parse(catalogQuery, input);
  const items = await db.service.findMany({
    where: { active: true, id, name: q ? contains(q) : undefined },
    orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize + 1,
    select: catalogFields,
  });
  return { items: items.slice(0, pageSize), page, pageSize, hasMore: page < 10_000 && items.length > pageSize };
}
export const serviceFields = { ...catalogFields, active: true };
const ticketRow = {
  id: true, subject: true, status: true, version: true, createdAt: true, updatedAt: true, service: { select: named },
} satisfies Prisma.TicketSelect;
const adminRow = { ...ticketRow, owner: { select: named } } satisfies Prisma.TicketSelect;
const commentFields = { id: true, body: true, createdAt: true, author: { select: named } } satisfies Prisma.CommentSelect;
const historyFields = { id: true, from: true, to: true, createdAt: true, actor: { select: named } } satisfies Prisma.StatusEventSelect;

export function contains(value: string) {
  return { contains: value.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } as const;
}

export function windowOf(query: { page: number; pageSize: number; sort: "newest" | "oldest" }) {
  const order = query.sort === "oldest" ? "asc" : "desc";
  return { take: query.pageSize, skip: (query.page - 1) * query.pageSize, orderBy: [{ createdAt: order }, { id: order }] } as const;
}

export async function serializable<T>(db: PrismaClient, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(action, { isolationLevel: "Serializable" }); }
    catch (error) {
      if (attempt === 3 || !isTransactionConflict(error)) throw error;
    }
  }
}

export async function ticketPage(db: PrismaClient, query: z.infer<typeof ticketQuery>, ownerId?: string) {
  const base: Prisma.TicketWhereInput = {
    ownerId,
    OR: query.q ? [
      { subject: contains(query.q) }, { description: contains(query.q) }, { service: { name: contains(query.q) } },
      ...(!ownerId ? [{ owner: { name: contains(query.q) } }] : []),
    ] : undefined,
  };
  const where = { ...base, status: query.status };
  const paging = windowOf(query);
  const selection = {
    ...paging,
    orderBy: [...paging.orderBy],
    where,
  };
  const [items, total, newCount, workCount, closedCount] = await db.$transaction([
    ownerId ? db.ticket.findMany({ ...selection, select: ticketRow }) : db.ticket.findMany({ ...selection, select: adminRow }),
    db.ticket.count({ where }),
    db.ticket.count({ where: { ...base, status: "NEW" } }),
    db.ticket.count({ where: { ...base, status: "IN_PROGRESS" } }),
    db.ticket.count({ where: { ...base, status: "CLOSED" } }),
  ], { isolationLevel: "RepeatableRead" });
  const counts = { NEW: newCount, IN_PROGRESS: workCount, CLOSED: closedCount };
  return { items, total, page: query.page, pageSize: query.pageSize, counts };
}

const visibleTicket = (id: string, user: PublicUser) => ({
  id, ownerId: user.role === "ADMIN" ? undefined : user.id,
});

export function ticketsRouter(db: PrismaClient) {
  const router = Router();
  const authenticate = requireUser(db);

  router.get("/services", authenticate, async (req, res) => {
    res.json(await catalogPage(db, req.query));
  });

  router.get("/tickets", authenticate, async (req, res) => {
    res.json(await ticketPage(db, parse(ticketQuery, req.query), actor(res).id));
  });

  router.post("/tickets", authenticate, async (req, res) => {
    const input = parse(createTicket, req.body);
    const ownerId = actor(res).id;
    const ticket = await serializable(db, async (tx) => {
      await requireMutationActor(tx, req);
      const active = await tx.service.findFirst({ where: { id: input.serviceId, active: true }, select: named });
      if (!active) throw new HttpError(409, "SERVICE_UNAVAILABLE", "Услуга недоступна. Выберите другую.");
      const count = await tx.ticket.count({ where: { ownerId, status: { not: "CLOSED" } } });
      if (count >= OPEN_QUOTA) throw new HttpError(409, "OPEN_QUOTA", "Достигнут лимит в 10 открытых заявок.");
      return tx.ticket.create({
        data: { ...input, ownerId, history: { create: { to: "NEW", actorId: ownerId } } },
        select: { id: true },
      });
    });
    res.status(201).json(ticket);
  });

  router.get("/tickets/:id", authenticate, async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { commentsPage } = parse(commentPage, req.query);
    const where = visibleTicket(id, actor(res));
    const detail = await db.$transaction(async (tx) => {
      const ticket = await tx.ticket.findFirst({ where, select: { ...adminRow, description: true } });
      if (!ticket) throw notFound();
      const [comments, history, commentsTotal] = await Promise.all([
        tx.comment.findMany({ where: { ticket: where }, select: commentFields,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30, skip: (commentsPage - 1) * 30 }),
        tx.statusEvent.findMany({ where: { ticket: where }, select: historyFields, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
        tx.comment.count({ where: { ticket: where } }),
      ]);
      return { ticket, comments, history, commentsTotal };
    }, { isolationLevel: "RepeatableRead" });
    res.json(detail);
  });

  router.post("/tickets/:id/comments", authenticate, async (req, res) => {
    const { id } = parse(identifier, req.params);
    const { body } = parse(createComment, req.body);
    const comment = await serializable(db, async (tx) => {
      const user = await requireMutationActor(tx, req);
      const ticket = await tx.ticket.findFirst({ where: visibleTicket(id, user), select: { id: true, ownerId: true } });
      if (!ticket) throw notFound();
      if (ticket.ownerId !== user.id) requireRecent(req);
      const created = await tx.comment.create({ data: { ticketId: ticket.id, authorId: user.id, body }, select: commentFields });
      if (user.role === "ADMIN") await tx.audit.create({
        data: { actorId: user.id, action: "TICKET_COMMENT", result: "SUCCESS", objectType: "TICKET", objectId: ticket.id },
        select: { id: true },
      });
      return created;
    });
    res.status(201).json({ comment });
  });
  return router;
}
