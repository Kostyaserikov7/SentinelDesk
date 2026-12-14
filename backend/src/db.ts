import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

export function connectDatabase(connectionString: string, max = 8) {
  const adapter = new PrismaPg({ connectionString, max, connectionTimeoutMillis: 2500, statement_timeout: 10_000 });
  return new PrismaClient({ adapter, log: [] });
}
