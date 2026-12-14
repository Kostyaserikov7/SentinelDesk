import { api, post } from "./api.js";
import { enrollmentForm, factorFields, passwordInput, recoveryPanel } from "./auth-ui.js";
import { action, date, el, field, form, link, notice, sectionHeader } from "./dom.js";
import { confirmedMutation, confirmIdentity, dialog } from "./workspace.js";

function settingGroup(label, child) {
  return el("details", { className: "setting-group" }, el("summary", {}, label),
    el("div", { className: "stack" }, child));
}

function showRecovery(modal, { codes }) {
  modal.title("Резервные коды");
  modal.body.replaceChildren(recoveryPanel(codes, modal.close));
}

export async function securityPage(content, user) {
  document.title = "Безопасность аккаунта · SentinelDesk";
  const sessions = el("div", { className: "stack", "aria-live": "polite" }, el("p", { className: "muted" }, "Загрузка сессий…"));

  function changeFactor(mode) {
    const recovering = mode === "recovery";
    return form([
      el("p", { className: "muted" }, recovering ? "Подтвердите пароль и неиспользованный резервный код." :
        "Подтвердите пароль и код текущего аутентификатора."),
      ...factorFields({ password: true, method: recovering ? "recovery" : "totp" }), action("Настроить новый фактор"),
    ], async (values, startForm) => {
      const enrollment = await post("/security/" + mode + "/start", values);
      startForm.reset();
      const modal = dialog("Привязка аутентификатора");
      modal.body.replaceChildren(enrollmentForm(enrollment, "Привязать новый фактор", async (code) => {
        showRecovery(modal, await post("/security/factor/finish", code));
        await loadSessions();
      }));
    });
  }

  async function loadSessions() {
    try {
      const { items } = await api("/security/sessions");
      sessions.replaceChildren(el("ul", { className: "thread" }, items.map((item) =>
        el("li", { className: "stack" },
          el("div", {}, el("strong", {}, item.current ? "Текущая сессия" : "Другая сессия"),
            el("p", { className: "small muted" }, "Вход " + date(item.createdAt) + " · действует до " + date(item.expiresAt))),
          form([action("Завершить сессию")], () => confirmedMutation("Завершить сессию", async () => {
            await post("/security/sessions/revoke", { id: item.id });
            if (item.current) location.assign("/login");
            else await loadSessions();
          }))))));
    } catch (error) { sessions.replaceChildren(el("p", { className: "error", role: "alert" }, error.message)); }
  }

  const feedback = el("p", { role: "status" });
  const passwordForm = form([
    el("p", { className: "muted" }, "Введите текущий пароль и второй фактор. Другие сеансы завершатся.",
      user.role === "ADMIN" ? " Администраторам рекомендуется пароль от 16 символов." : ""),
    ...factorFields({ password: true }),
    field("Новый пароль", "newPassword", { ...passwordInput, autocomplete: "new-password", placeholder: "От 12 до 128 символов" }),
    action("Сохранить новый пароль"), feedback,
  ], async (values, node) => {
    feedback.textContent = "";
    await post("/security/password", values);
    node.reset();
    feedback.textContent = "Пароль изменён.";
    await loadSessions();
  });

  const factors = el("section", { className: "panel pad stack" },
    el("h2", {}, "Пароль и двухфакторный вход"),
    settingGroup("Сменить пароль", passwordForm),
    el("p", { className: "muted" }, "Секрет приложения шифруется и привязан к вашему аккаунту."),
    settingGroup("Заменить приложение-аутентификатор", changeFactor("factor")),
    settingGroup("Восстановить фактор по резервному коду", changeFactor("recovery")),
    settingGroup("Выпустить резервные коды",
      [notice("Выпуск нового набора отменяет прежние коды."), confirmIdentity("Обновить коды", async () => {
        const payload = await post("/security/recovery-codes");
        showRecovery(dialog("Резервные коды"), payload);
      })]));
  content.replaceChildren(
    sectionHeader("Безопасность аккаунта", user.email, link("Помощь со входом", "/help", "secondary")),
    el("div", { className: "columns" }, factors,
      el("section", { className: "panel pad stack" }, el("h2", {}, "Активные сессии"), sessions)));
  await loadSessions();
}
