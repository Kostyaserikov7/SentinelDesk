import { createHash, createHmac, randomBytes } from "node:crypto";
import argon2 from "argon2";
import { Secret, TOTP } from "otpauth";
import qrcode from "qrcode";
import { z } from "zod";
import { HttpError } from "./http.js";
import { compromisedPasswords } from "./blocked-passwords.js";

const unsupportedCharacter = /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;

export function textField(minimum: number, maximum: number, multiline = false) {
  return z.string().max(maximum * 2 + 64)
    .transform((value) => multiline ? value.replace(/\r\n/g, "\n") : value)
    .refine((value) => ![...value].some((character) =>
      unsupportedCharacter.test(character) && !(multiline && (character === "\n" || character === "\t"))))
    .transform((value) => value.normalize("NFC").trim())
    .refine((value) => {
      const length = [...value].length;
      return length >= minimum && length <= maximum && Buffer.byteLength(value, "utf8") <= maximum * 4;
    });
}

export const nameField = textField(2, 100);
export const emailField = textField(1, 254).transform((value) => value.toLowerCase()).pipe(z.email());
export const passwordField = z.string().refine((value) => {
  const size = [...value].length;
  return size >= 12 && size <= 128 && !unsupportedCharacter.test(value);
});
const passwordComparison = (value: string) => value.normalize("NFKC").trim().toLowerCase();
export function assertNewPassword(password: string, email: string, name: string) {
  if (!passwordField.safeParse(password).success) {
    throw new HttpError(400, "PASSWORD_POLICY", "Используйте пароль от 12 до 128 символов без управляющих символов.");
  }
  const value = passwordComparison(password);
  const related = [email, email.split("@")[0], name].map(passwordComparison);
  if (related.includes(value) || compromisedPasswords.has(createHash("sha256").update(value).digest("hex"))) {
    throw new HttpError(400, "PASSWORD_POLICY", "Выберите другой пароль. Пароль не должен совпадать с именем, почтой или часто используемым паролем из утечек.");
  }
}
export const totpField = z.string().trim().regex(/^\d{6}$/);
export const factorField = z.object({
  method: z.enum(["totp", "recovery"]),
  code: z.string().trim().min(6).max(35),
}).strict();
export const credentialsField = factorField.extend({ password: passwordField }).strict();
export type Factor = z.infer<typeof factorField>;

const argonOptions = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 3, parallelism: 1 };
// Dummy Argon2id record keeps unknown-account verification in the same bounded work path.
const dummyHash = "$argon2id$v=19$m=19456,t=3,p=1$c2VudGluZWxkZXNrMTIzNA$5MmWzaGNKiVmC8W0oqv1AXleLM9Nwgdo67FTBfhXS8E";
let hashing = 0;

async function withArgon<T>(operation: () => Promise<T>) {
  if (hashing >= 4) throw new HttpError(429, "BUSY", "Слишком много попыток. Повторите чуть позже.");
  hashing++;
  try {
    return await operation();
  } finally {
    hashing--;
  }
}

export function hashPassword(password: string) {
  passwordField.parse(password);
  return withArgon(() => argon2.hash(password, argonOptions));
}

export function checkPassword(hash: string | undefined, password: string) {
  return withArgon(() => argon2.verify(hash ?? dummyHash, password));
}

function totp(secret: Secret, label: string) {
  return new TOTP({ secret, label, issuer: "SentinelDesk", algorithm: "SHA1", digits: 6, period: 30 });
}

export function factorStep(secret: string, code: string, timestamp = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = totp(Secret.fromBase32(secret), "SentinelDesk").validate({ token: code, window: 1, timestamp });
  return delta === null ? null : Math.floor(timestamp / 30_000) + delta;
}

export async function makeEnrollment(email: string) {
  const secret = new Secret({ size: 20 });
  const qr = await qrcode.toDataURL(totp(secret, email).toString(), {
    width: 220,
    margin: 3,
    errorCorrectionLevel: "M",
  });
  return { qr, secret: secret.base32 };
}

export function codeDigest(key: string, code: string) {
  const normalized = code.toUpperCase().replace(/[- ]/g, "");
  if (!/^[A-F0-9]{24}$/.test(normalized)) return null;
  return createHmac("sha256", Buffer.from(key, "hex")).update("recovery:" + normalized).digest("hex");
}

export function makeRecovery(key: string) {
  const codes = Array.from({ length: 8 }, () => randomBytes(12).toString("hex").toUpperCase().match(/.{6}/g)!.join("-"));
  return { codes, records: codes.map((code) => ({ digest: codeDigest(key, code)! })) };
}
