import { api, post } from "./api.js";
import { factorFields } from "./auth-ui.js";
import { action, app, brand, button, el, field, form, icon, path, statusNames } from "./dom.js";

export function dialog(title) {
  const body = el("div", { className: "dialog-body stack" });
  const heading = el("h2", { id: "dialog-title" }, title);
  const node = el("dialog", { "aria-labelledby": "dialog-title" },
    el("div", { className: "dialog-head" }, heading, button("Закрыть", "secondary", () => node.close())), body);
  node.addEventListener("close", () => node.remove(), { once: true });
  app.append(node);
  node.showModal();
  return { body, close: () => node.close(), title: (value) => { heading.textContent = value; } };
}

export function workspace(user) {
  const current = path.startsWith("/tickets/") ? "/tickets" : path;
  const navigation = (label, target, mark) => el("a", {
    href: target, "aria-current": current === target ? "page" : null,
  }, icon(mark), label);
  const content = el("main", { className: "main", id: "content" });
  const status = el("p", { className: "error", role: "alert", hidden: true });
  const sidebar = el("aside", { className: "sidebar" }, brand(),
    el("nav", { className: "sidebar-nav", "aria-label": "Основные разделы" },
      navigation("Мои заявки", "/tickets", "▤"),
      navigation("Каталог услуг", "/services", "◇"),
      navigation("Безопасность", "/security", "⚙"),
      user.role === "ADMIN" && navigation("Администрирование", "/admin", "◫"),
      navigation("Помощь со входом", "/help", "?"),
      el("button", { type: "button", onclick: async () => {
        try { await post("/logout"); location.assign("/login"); }
        catch (error) { status.textContent = error.message; status.hidden = false; }
      } }, icon("↪"), "Выйти")),
    status,
    el("div", { className: "profile" },
      el("span", { className: "avatar", "aria-hidden": "true" }, user.name.trim().slice(0, 1).toUpperCase()),
      el("div", { className: "profile-name" }, el("strong", {}, user.name),
        el("small", {}, user.role === "ADMIN" ? "Администратор" : "Пользователь"))));
  app.replaceChildren(el("div", { className: "workspace" }, sidebar, content));
  return content;
}

export function confirmIdentity(label, after) {
  return form([...factorFields({ password: true }), action(label)], async (values, node) => {
    await post("/security/reauth", values);
    node.elements.namedItem("password").value = "";
    node.elements.namedItem("code").value = "";
    await after();
  });
}

export async function confirmedMutation(label, mutation, modal) {
  try {
    await mutation();
  } catch (error) {
    if (error.code !== "REAUTH_REQUIRED") throw error;
    const confirmation = modal ?? dialog("Подтверждение личности");
    confirmation.body.replaceChildren(
      el("p", { className: "muted" }, "Подтвердите пароль и второй фактор."),
      confirmIdentity(label, async () => {
        await mutation();
        if (!modal) confirmation.close();
      }));
  }
}

export function table(headings, rows) {
  return el("div", { className: "table-wrap" }, el("table", {},
    el("thead", {}, el("tr", {}, headings.map((item) => el("th", { scope: "col" }, item)))),
    el("tbody", {}, rows.map((row) => el("tr", {}, row.map((item) => el("td", {}, item)))))));
}

export function searchBar({ q = "", status, withStatus = false, hint = "Введите поисковый запрос" }, submit) {
  return el("div", { className: "toolbar" }, form([
    field("Поиск", "q", { type: "search", maxlength: 120, value: q, placeholder: hint }),
    withStatus && field("Статус", "status", {
      tag: "select", value: status ?? "", choices: [["", "Все статусы"], ...Object.entries(statusNames)],
    }),
    action("Найти"),
  ], submit));
}

export function paging(data, onChange) {
  const count = Math.max(1, Math.ceil(data.total / data.pageSize));
  return el("footer", { className: "pagination" },
    el("p", {}, "Всего " + data.total + " · страница " + data.page + " из " + count),
    data.page > 1 && button("Назад", "secondary", () => void onChange(data.page - 1)),
    data.page < count && button("Далее", "secondary", () => void onChange(data.page + 1)));
}

export function listing({ endpoint, headings, row, hint, withStatus, empty, stats }) {
  const target = el("div", { className: "panel" });
  const results = el("div", { "aria-live": "polite" }, el("p", { className: "empty" }, "Загрузка…"));
  const state = { page: 1, q: "", status: "" };
  let generation = 0;
  const load = async (update = {}) => {
    const attempt = ++generation;
    Object.assign(state, update);
    const query = new URLSearchParams(Object.entries(state).filter(([, value]) => value !== ""));
    try {
      const data = await api(endpoint + "?" + query);
      if (attempt !== generation) return;
      if (data.page > 1 && (data.page - 1) * data.pageSize >= data.total) return load({ page: 1 });
      if (data.counts) stats?.(data.counts);
      results.replaceChildren(data.items.length ? table(headings, data.items.map((item) => row(item, load))) :
        el("p", { className: "empty" }, empty), paging(data, (page) => load({ page })));
    } catch (error) {
      if (attempt === generation) results.replaceChildren(el("p", { className: "error", role: "alert" }, error.message));
    }
  };
  target.append(searchBar({ hint, withStatus }, (values) => load({ page: 1, ...values })), results);
  return { target, load };
}
