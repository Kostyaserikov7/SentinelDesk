import { randomBytes, randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Secret, TOTP } from "otpauth";
import { promoteAdmin } from "./promote-admin.js";
import { readConfig } from "./config.js";
import { publishCredentials } from "./credential-output.js";
import { prepareInvitation, saveInvitation } from "./invitations.js";
import { connectDatabase } from "./db.js";
import { assertNewPassword, emailField, factorStep, hashPassword, makeRecovery, nameField, passwordField } from "./security.js";
import { createTotpVault } from "./totp-vault.js";

const config = readConfig();
const vault = createTotpVault(config);
const [action, ...args] = process.argv.slice(2);
const target = new URL(config.DATABASE_URL);
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const reset = args.includes("--reset");

if (action !== "admin" && action !== "promote-admin" && action !== "invite" && action !== "demo" && action !== "rekey-totp") {
  throw new Error("Команды: npm run admin, npm run promote-admin, npm run invite, npm run demo -- [--reset] или npm run rekey:totp.");
}
if (action === "demo" && (config.DEMO_MODE !== "true" || target.pathname !== "/sentineldesk_demo")) {
  throw new Error("Демонстрационная команда доступна только для изолированной БД sentineldesk_demo при DEMO_MODE=true.");
}
if ((reset && action !== "demo") || !migrationUrl ||
    new URL(migrationUrl).pathname !== target.pathname ||
    new URL(migrationUrl).hostname !== target.hostname || new URL(migrationUrl).port !== target.port) {
  throw new Error("Команда требует MIGRATION_DATABASE_URL того же экземпляра.");
}
const db = connectDatabase(migrationUrl, 3);

function privatePrompt() {
  if (!process.stdin.isTTY) throw new Error("Запустите команду в интерактивном терминале.");
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  return {
    ask: async (label: string) => {
      process.stdout.write(label);
      try { return await terminal.question(""); } finally { process.stdout.write("\n"); }
    },
    close: () => terminal.close(),
  };
}

async function firstAdmin() {
  if (await db.user.count({ where: { role: "ADMIN" } })) throw new Error("Первый администратор уже создан.");
  const terminal = privatePrompt();
  const output = process.env.DESK_ADMIN_OUTPUT;
  try {
    const name = nameField.parse(await terminal.ask("Имя администратора: "));
    const email = emailField.parse(await terminal.ask("Email: "));
    const password = passwordField.parse(await terminal.ask("Пароль 12–128 символов (для ADMIN рекомендуется от 16): "));
    assertNewPassword(password, email, name);
    const secret = new Secret({ size: 20 });
    const otp = new TOTP({ secret, label: email, issuer: "SentinelDesk", period: 30, digits: 6, algorithm: "SHA1" });
    const enrollment = { secret: secret.base32, uri: otp.toString() };
    await publishCredentials(output, enrollment, async () => {});
    console.log("Откройте admin-enrollment.json во внешнем хранилище и настройте аутентификатор.");
    const step = factorStep(secret.base32, (await terminal.ask("Первый код: ")).trim());
    if (step === null) throw new Error("Код не принят. Администратор не создан.");
    const passwordHash = await hashPassword(password);
    const recovery = makeRecovery(config.TOTP_KEY);
    const id = randomUUID();
    await publishCredentials(output, { ...enrollment, codes: recovery.codes }, () => db.$transaction(async (tx) => {
      if (await tx.user.count({ where: { role: "ADMIN" } })) throw new Error("Первый администратор уже создан.");
      const user = await tx.user.create({ data: {
        id, name, email, passwordHash, role: "ADMIN", totpCipher: vault.seal(secret.base32, { slot: "account", id }),
        lastTotpStep: step, codes: { create: recovery.records },
      } });
      await tx.audit.create({ data: { actorId: user.id, action: "ADMIN_CREATE", result: "SUCCESS", objectType: "USER", objectId: user.id } });
    }, { isolationLevel: "Serializable" }));
    console.log("Администратор создан. Резервные коды записаны во внешнее хранилище.");
  } finally { terminal.close(); }
}

async function invite() {
  const term = privatePrompt();
  let email: string;
  try {
    email = emailField.parse(await term.ask("Адрес получателя приглашения: "));
  } finally { term.close(); }
  const { code, record } = prepareInvitation(email);
  await publishCredentials(process.env.DESK_INVITE_OUTPUT, { code, expiresAt: record.expiresAt }, () =>
    saveInvitation(db, record));
  console.log("Код записан во внешнее хранилище. Передайте его получателю по доверенному каналу.");
}

async function seedDemo() {
  const fixtures = [
    { email: "olga@sentinel.test", name: "Ольга Орлова", role: "USER" },
    { email: "ivan@sentinel.test", name: "Иван Соколов", role: "USER" },
    { email: "admin@sentinel.test", name: "Алексей Волков", role: "ADMIN" },
  ] as const;
  const credentials = await Promise.all(fixtures.map(async (user) => {
    const password = randomBytes(18).toString("base64url");
    const id = randomUUID();
    const secret = new Secret({ size: 20 }).base32;
    const recovery = makeRecovery(config.TOTP_KEY);
    return {
      user, password, secret, codes: recovery.codes,
      data: { ...user, id, passwordHash: await hashPassword(password), totpCipher: vault.seal(secret, { slot: "account", id }),
        codes: { create: recovery.records } },
    };
  }));
  const output = credentials.map(({ user, password, secret, codes }) => ({ ...user, password, secret, codes }));
  await publishCredentials(process.env.DESK_DEMO_OUTPUT, output, () => db.$transaction(async (tx) => {
    if (reset) {
      await tx.$executeRaw`TRUNCATE "Audit", "Comment", "StatusEvent", "Ticket", "GuestRequest", "RecoveryCode", "session", "User", "Service"`;
      await tx.service.create({ data: {
        id: "5510340f-bf08-49fb-9d69-b4730783ade6", name: "Рабочее место",
        description: "Компьютеры, периферия и программное обеспечение.",
      } });
    }
    if (await tx.user.count()) throw new Error("В демонстрационной БД уже есть аккаунты. Для исходного состояния используйте --reset.");
    const [olga, ivan, admin] = await Promise.all(credentials.map(({ data }) =>
      tx.user.create({ data, select: { id: true } })));
    const serviceId = "5510340f-bf08-49fb-9d69-b4730783ade6";
    await tx.ticket.create({ data: {
      subject: "Монитор мерцает", description: "После выхода из спящего режима экран периодически гаснет.",
      ownerId: olga.id, serviceId, history: { create: { to: "NEW", actorId: olga.id } },
    } });
    await tx.ticket.create({ data: {
      subject: "Нужна мышь для рабочего места", description: "Колесо прокрутки перестало работать.",
      ownerId: ivan.id, serviceId, history: { create: { to: "NEW", actorId: ivan.id } },
    } });
    await tx.audit.create({ data: { actorId: admin.id, action: "ADMIN_CREATE", result: "SUCCESS", objectType: "USER", objectId: admin.id } });
  }, { isolationLevel: "Serializable" }));
  console.log("Демодоступы записаны во внешнее хранилище.");
}

async function rekeyTotp() {
  let cursor: string | undefined;
  const counts = { rewrapped: 0, current: 0, changedConcurrently: 0, unreadable: 0 };
  while (true) {
    const users = await db.user.findMany({
      where: cursor ? { id: { gt: cursor } } : undefined,
      orderBy: { id: "asc" }, take: 100, select: { id: true, totpCipher: true },
    });
    if (users.length === 0) break;
    for (const user of users) {
      const binding = { slot: "account", id: user.id } as const;
      let secret: string;
      try {
        secret = vault.open(user.totpCipher, binding);
      } catch {
        counts.unreadable++;
        continue;
      }
      if (vault.current(user.totpCipher)) {
        counts.current++;
        continue;
      }
      const result = await db.user.updateMany({
        where: { id: user.id, totpCipher: user.totpCipher },
        data: { totpCipher: vault.seal(secret, binding) },
      });
      if (result.count) counts.rewrapped++;
      else counts.changedConcurrently++;
    }
    cursor = users.at(-1)!.id;
  }
  console.log(JSON.stringify(counts));
  if (counts.unreadable || counts.changedConcurrently) process.exitCode = 1;
}

try {
  if (action === "admin") await firstAdmin();
  else if (action === "promote-admin") {
    const term = privatePrompt();
    try {
      await promoteAdmin(db, vault, {
        operator: emailField.parse(await term.ask("Почта действующего администратора: ")),
        target: emailField.parse(await term.ask("Проверенная почта пользователя: ")),
        id: await term.ask("UUID пользователя (сверьте личность независимо от email): "),
        password: passwordField.parse(await term.ask("Текущий пароль администратора: ")),
        code: await term.ask("Код TOTP администратора: "),
      });
      console.log("Права ADMIN выданы. Предыдущие сессии пользователя отозваны. Рекомендуется пароль от 16 символов.");
    } finally { term.close(); }
  }
  else if (action === "invite") await invite();
  else if (action === "demo") await seedDemo();
  else await rekeyTotp();
} catch (error) {
  console.error(error instanceof Error && !("clientVersion" in error) ? error.message : "Операция завершилась ошибкой базы данных.");
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
