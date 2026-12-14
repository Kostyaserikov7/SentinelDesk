import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { checkPassword, factorStep } from "./security.js";
import { revokeUserSessions } from "./sessions.js";
import type { TotpVault } from "./totp-vault.js";

// Only the maintenance CLI receives a database login with UPDATE on User.
export async function promoteAdmin(db: PrismaClient, vault: TotpVault, input: {
  operator: string; target: string; id: string; password: string; code: string;
}) {
  const denied = new Error("Назначение отклонено. Проверьте пользователя и данные администратора.");
  if (!z.uuid().safeParse(input.id).success) throw denied;
  const admin = await db.user.findFirst({
    where: { email: input.operator, active: true, role: "ADMIN" },
    select: { id: true, passwordHash: true, totpCipher: true, sessionVersion: true },
  });
  if (!await checkPassword(admin?.passwordHash, input.password) || !admin || admin.id === input.id) throw denied;
  const step = factorStep(vault.open(admin.totpCipher, { slot: "account", id: admin.id }), input.code);
  if (step === null) throw denied;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(3742688704)`;
    const verified = await tx.user.updateMany({
      where: { id: admin.id, active: true, role: "ADMIN", sessionVersion: admin.sessionVersion,
        OR: [{ lastTotpStep: null }, { lastTotpStep: { lt: step } }] },
      data: { lastTotpStep: step },
    });
    if (verified.count !== 1) throw denied;
    const result = await tx.user.updateMany({
      where: { id: input.id, email: input.target, active: true, role: "USER" },
      data: { role: "ADMIN", sessionVersion: { increment: 1 } },
    });
    if (result.count !== 1) throw denied;
    await revokeUserSessions(tx, input.id);
    await tx.audit.create({ data: {
      actorId: admin.id, action: "USER_PROMOTE", result: "SUCCESS", objectType: "USER", objectId: input.id,
    } });
  });
}
