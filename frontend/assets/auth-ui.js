import { post } from "./api.js";
import { action, app, brand, button, el, field, form, link, notice, path } from "./dom.js";

export const passwordInput = { type: "password", required: true, pattern: ".{12,128}", title: "От 12 до 128 символов", autocomplete: "current-password" };
export const otpInput = { required: true, inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", maxlength: 6, placeholder: "000000" };

function authPage(title, detail, body, footer) {
  document.title = title + " · SentinelDesk";
  app.replaceChildren(el("div", { className: "auth-layout" },
    el("aside", { className: "auth-aside" },
      brand(),
      el("div", { className: "auth-aside-inner" },
        el("div", { className: "signal", "aria-hidden": "true" }, el("div", {}, el("span", {}))),
        el("h2", {}, "Поддержка", el("br"), "на связи."),
        el("p", {}, "Единое пространство для заявок и общения с командой поддержки.")),
      el("div", { className: "auth-aside-footer" }, "Служба технической поддержки")),
    el("main", { className: "auth-main", id: "content" },
      el("section", { className: "auth-card" },
        el("div", { className: "mobile-brand" }, brand()),
        el("h1", {}, title), el("p", { className: "intro" }, detail), body, footer))));
}

export function enrollmentForm(enrollment, finishLabel, submit) {
  return el("div", { className: "stack" },
    el("div", { className: "enrollment" },
      el("img", { width: 184, height: 184, alt: "QR-код для приложения-аутентификатора", src: enrollment.qr }),
      el("span", { className: "muted" }, "Ключ для ручного ввода"),
      el("code", { "data-testid": "totp-secret" }, enrollment.secret)),
    form([field("Код из приложения", "code", otpInput), action(finishLabel)], submit));
}

export function recoveryPanel(codes, finish) {
  const grid = el("ul", { className: "recovery-grid", "aria-label": "Резервные коды" },
    codes.map((code) => el("li", {}, el("code", {}, code))));
  return el("div", { className: "stack" },
    notice("Сохраните коды сейчас. Каждый действует один раз. После закрытия экрана этот список исчезнет."),
    grid, button("Готово", "primary", finish));
}

function switchFactor(onChange) {
  return field("Способ подтверждения", "method", {
    tag: "select", choices: [["totp", "Код из приложения"], ["recovery", "Резервный код"]], onchange: onChange,
  });
}

export function factorFields({ password = false, method } = {}) {
  const code = field("Код подтверждения", "code", { required: true, maxlength: 35, autocomplete: "one-time-code" });
  const update = (selected) => {
    const input = code.querySelector("input");
    input.inputMode = selected === "totp" ? "numeric" : "text";
    if (selected === "totp") input.pattern = "[0-9]{6}";
    else input.removeAttribute("pattern");
    input.placeholder = selected === "totp" ? "000000" : "XXXXXX-XXXXXX-XXXXXX-XXXXXX";
  };
  update(method ?? "totp");
  return [
    password && field("Пароль", "password", passwordInput),
    method ? el("input", { type: "hidden", name: "method", value: method }) : switchFactor((event) => update(event.target.value)),
    code,
  ].filter(Boolean);
}

function factorLogin() {
  const verify = form([...factorFields(), action("Войти")], async (data) => {
    await post("/v2/login/factor", data);
    location.assign("/tickets");
  });
  authPage("Подтвердите вход", "Введите код из приложения или один из резервных кодов.", verify,
    el("div", { className: "auth-footer" }, button("Вернуться к входу", "text-button", async () => {
      try { await post("/logout"); location.assign("/login"); }
      catch (error) { verify.querySelector(".error").textContent = error.message; verify.querySelector(".error").hidden = false; }
    })));
}

export function renderPublic(session) {
  if (session?.user) { location.replace("/tickets"); return; }
  if (path === "/register") {
    authPage("Создайте аккаунт", "Укажите свои данные, затем настройте приложение-аутентификатор.", form([
      field("Имя", "name", { required: true, minlength: 2, maxlength: 100, autocomplete: "name", placeholder: "Ваше имя" }),
      field("Электронная почта", "email", { type: "email", required: true, maxlength: 254, autocomplete: "email", placeholder: "me@example.com" }),
      field("Пароль", "password", { ...passwordInput, autocomplete: "new-password", placeholder: "От 12 до 128 символов" }),
      action("Настроить второй фактор"),
    ], async (data) => {
      const enrollment = await post("/v2/register/start", data);
      authPage("Настройте второй фактор", "Отсканируйте QR-код в приложении-аутентификаторе и введите первый код.",
        enrollmentForm(enrollment, "Подтвердить регистрацию", async (input) => {
          const result = await post("/v2/register/finish", input);
          authPage("Резервные коды", "Они помогут восстановить доступ к аккаунту.", recoveryPanel(result.codes, () => location.assign("/tickets")));
        }), el("div", { className: "auth-footer" }, link("Начать заново", "/register")));
    }), el("div", { className: "auth-footer" }, "Уже есть аккаунт? ", link("Войти", "/login"),
      el("p", { className: "auth-help" }, link("Помощь со входом", "/help"))));
    return;
  }
  if (session?.stage === "factor") { factorLogin(); return; }
  authPage("Вход в систему", "Введите почту и пароль своего аккаунта.", form([
    field("Электронная почта", "email", { type: "email", required: true, maxlength: 254, autocomplete: "username", placeholder: "me@example.com" }),
    field("Пароль", "password", { ...passwordInput, placeholder: "Ваш пароль" }),
    action("Продолжить"),
  ], async (data) => { await post("/v2/login/password", data); factorLogin(); }),
  el("div", { className: "auth-footer" }, "Впервые в SentinelDesk? ", link("Зарегистрироваться", "/register"),
    el("p", { className: "auth-help" }, link("Помощь со входом", "/help")),
    el("p", { className: "auth-help" }, link("Оставить заявку без регистрации", "/request"))));
}
