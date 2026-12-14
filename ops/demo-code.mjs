import { readFile } from "node:fs/promises";
import { Secret, TOTP } from "otpauth";

const [email, path = process.env.DESK_DEMO_OUTPUT] = process.argv.slice(2);
if (!path || !process.stdout.isTTY) throw new Error("Запустите ops/demo-code.ps1 из локального интерактивного терминала.");
const accounts = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const account = accounts.find((item) => item.email === email);
if (!account) throw new Error("Укажите email одного из аккаунтов стенда.");
console.log(new TOTP({ secret: Secret.fromBase32(account.secret) }).generate());
