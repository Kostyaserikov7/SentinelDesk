import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";

const format = "v2";
const derivedKeyId = "derived";
const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
const keyHex = z.string().regex(/^[a-f0-9]{64}$/i);
const keyringSchema = z.record(keyId, keyHex);
const algorithm = "aes-256-gcm";
const authTagLength = 16;
const nonceLength = 12;

export type TotpVaultSettings = {
  TOTP_KEY: string;
  TOTP_KEYS: string;
  TOTP_ACTIVE_KID: string;
  TOTP_READ_LEGACY: "true" | "false";
};

type Binding = { slot: "account" | "registration" | "replacement"; id: string };

function decodePart(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid TOTP envelope.");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Invalid TOTP envelope.");
  return bytes;
}

function associatedData(id: string, context: Binding) {
  return Buffer.from(JSON.stringify(["SentinelDesk", "TOTP", format, id, context.slot, context.id]));
}

export function createTotpVault(settings: TotpVaultSettings) {
  const legacy = Buffer.from(settings.TOTP_KEY, "hex");
  const keys = new Map<string, Buffer>();
  const derived = hkdfSync("sha256", legacy, Buffer.alloc(0), "SentinelDesk TOTP AES-GCM v2", 32);
  keys.set(derivedKeyId, Buffer.from(derived));
  try {
    const additional = keyringSchema.parse(JSON.parse(settings.TOTP_KEYS || "{}"));
    for (const [id, hex] of Object.entries(additional)) {
      if (id === derivedKeyId) throw new Error("Reserved TOTP key identifier.");
      keys.set(id, Buffer.from(hex, "hex"));
    }
  } catch {
    throw new Error("TOTP_KEYS должен содержать JSON с идентификаторами и 32-байтными ключами в hex. Идентификатор derived зарезервирован.");
  }
  const activeId = settings.TOTP_ACTIVE_KID;
  const activeKey = keys.get(activeId);
  if (!activeKey) throw new Error("TOTP_ACTIVE_KID отсутствует в наборе ключей TOTP.");

  function seal(secret: string, context: Binding) {
    const nonce = randomBytes(nonceLength);
    const cipher = createCipheriv(algorithm, activeKey!, nonce, { authTagLength });
    cipher.setAAD(associatedData(activeId, context));
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return [format, activeId, ...[nonce, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url"))].join(".");
  }

  function open(envelope: string, context: Binding) {
    const fields = envelope.split(".");
    let key: Buffer | undefined;
    let id: string | undefined;
    if (fields.length === 5 && fields[0] === format) {
      fields.shift();
      id = fields.shift()!;
      key = keys.get(id);
    } else if (fields.length === 3 && settings.TOTP_READ_LEGACY === "true") {
      key = legacy;
    }
    if (!key || fields.length !== 3) throw new Error("Unknown TOTP envelope or key.");
    const [nonce, tag, ciphertext] = fields.map(decodePart);
    if (nonce.length !== nonceLength || tag.length !== authTagLength) throw new Error("Invalid TOTP envelope.");
    const decipher = createDecipheriv(algorithm, key, nonce, { authTagLength });
    if (id) decipher.setAAD(associatedData(id, context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }

  return { seal, open, current: (envelope: string) => envelope.startsWith(format + "." + activeId + ".") };
}

export type TotpVault = ReturnType<typeof createTotpVault>;
