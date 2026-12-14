import { Secret } from "otpauth";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { readConfig } from "../backend/src/config.js";
import { createTotpVault, type TotpVaultSettings } from "../backend/src/totp-vault.js";

const hexKey = () => randomBytes(32).toString("hex");
const rootKey = hexKey();
const settings: TotpVaultSettings = {
  TOTP_KEY: rootKey, TOTP_KEYS: "{}", TOTP_ACTIVE_KID: "derived", TOTP_READ_LEGACY: "true",
};
const account = { slot: "account", id: randomUUID() } as const;
const secret = new Secret({ size: 20 }).base32;

test("v2 encrypts with fresh nonces and authenticates account and usage", () => {
  const vault = createTotpVault(settings);
  const envelope = vault.seal(secret, account);
  expect(envelope).toMatch(/^v2\.derived\./);
  expect(vault.open(envelope, account)).toBe(secret);
  expect(vault.seal(secret, account)).not.toBe(envelope);
  expect(() => vault.open(envelope, { ...account, id: randomUUID() })).toThrow();
  expect(() => vault.open(envelope, { ...account, slot: "replacement" })).toThrow();
  const tampered = envelope.split(".");
  tampered[4] = (tampered[4][0] === "A" ? "B" : "A") + tampered[4].slice(1);
  expect(() => vault.open(tampered.join("."), account)).toThrow();
});

test("a new active key reads a previous slot and authenticates rewrapped records", () => {
  const former = hexKey();
  const next = hexKey();
  const initial = createTotpVault({ ...settings, TOTP_KEYS: JSON.stringify({ former }), TOTP_ACTIVE_KID: "former" });
  const previous = initial.seal(secret, account);
  const rolling = createTotpVault({ ...settings, TOTP_KEYS: JSON.stringify({ former, next }), TOTP_ACTIVE_KID: "next" });
  expect(rolling.current(previous)).toBe(false);
  const updated = rolling.seal(rolling.open(previous, account), account);
  const final = createTotpVault({ ...settings, TOTP_KEYS: JSON.stringify({ next }), TOTP_ACTIVE_KID: "next" });
  expect(() => final.open(previous, account)).toThrow();
  expect(final.current(updated)).toBe(true);
  expect(final.open(updated, account)).toBe(secret);
  expect(() => createTotpVault({ ...settings, TOTP_ACTIVE_KID: "missing" })).toThrow(/TOTP_ACTIVE_KID/);
});

test("legacy reading can be disabled after rewrapping", () => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(rootKey, "hex"), nonce, { authTagLength: 16 });
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const legacy = [nonce, cipher.getAuthTag(), data].map((buffer) => buffer.toString("base64url")).join(".");
  const transitioning = createTotpVault(settings);
  const updated = transitioning.seal(transitioning.open(legacy, account), account);
  const strict = createTotpVault(readConfig({
    DATABASE_URL: "postgresql://test@localhost/sentineldesk_test",
    PUBLIC_ORIGIN: "https://localhost:8443", SESSION_SECRET: randomBytes(32).toString("hex"), TOTP_KEY: rootKey,
  }));
  expect(() => strict.open(legacy, account)).toThrow();
  expect(strict.open(updated, account)).toBe(secret);
});
