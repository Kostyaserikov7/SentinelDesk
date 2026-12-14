import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";

export const invitationField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const invitationDigest = (code: string) => createHash("sha256").update(code).digest("hex");

export function prepareInvitation(email: string) {
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
  return { code, record: { digest: invitationDigest(code), email, expiresAt } };
}

export async function saveInvitation(db: PrismaClient, record: ReturnType<typeof prepareInvitation>["record"]) {
  await db.$transaction(async (tx) => {
    const registered = await tx.user.findUnique({ where: { email: record.email }, select: { id: true } });
    if (!registered) await tx.registrationInvite.create({ data: record });
  }, { isolationLevel: "Serializable" });
}
