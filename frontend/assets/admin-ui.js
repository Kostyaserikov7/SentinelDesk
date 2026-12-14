import { patch, post } from "./api.js";
import { action, announce, badge, button, date, el, field, form, link, sectionHeader, statusNames } from "./dom.js";
import { confirmedMutation, dialog, listing } from "./workspace.js";
import { guestDetails } from "./guest-ui.js";

const nextStatus = { NEW: "IN_PROGRESS", IN_PROGRESS: "CLOSED" };
const logNames = {
  TICKET_STATUS: "Изменение статуса", TICKET_COMMENT: "Ответ администратора", USER_BLOCK: "Блокировка",
  USER_UNBLOCK: "Разблокировка", SERVICE_CREATE: "Создание услуги", SERVICE_EDIT: "Изменение услуги",
  SERVICE_DISABLE: "Деактивация услуги", ADMIN_CREATE: "Создание администратора",
  USER_PROMOTE: "Назначение администратора", USER_DEMOTE: "Снятие полномочий",
  GUEST_REQUEST_STATUS: "Изменение статуса гостевой заявки",
};
const objectNames = { TICKET: "Заявка", SERVICE: "Услуга", USER: "Аккаунт", GUEST_REQUEST: "Гостевая заявка" };
const stateBadge = (active, yes, no) => el("span", { className: "badge " + (active ? "closed" : "blocked") }, active ? yes : no);

function statusDialog(item, refresh) {
  const modal = dialog("Изменить статус");
  const target = nextStatus[item.status];
  if (!target) { modal.body.append(el("p", {}, "Заявка закрыта.")); return; }
  modal.body.replaceChildren(
    el("h3", {}, item.subject),
    el("p", {}, "Следующий статус ", badge(target)),
    form([action("Применить статус")], () => confirmedMutation("Применить статус", async () => {
      try {
        await patch("/admin/tickets/" + item.id, { status: target, version: item.version });
        modal.close(); announce("Статус изменён"); await refresh();
      } catch (error) {
        if (error.status === 409) modal.body.append(button("Обновить список", "secondary", async () => {
          modal.close(); await refresh();
        }));
        throw error;
      }
    }, modal)));
}

function userDialog(item, refresh) {
  const label = item.active ? "Заблокировать" : "Разблокировать";
  const modal = dialog(label + " аккаунт");
  const apply = async () => {
    await patch("/admin/users/" + item.id, { active: !item.active });
    modal.close();
    announce("Состояние аккаунта изменено");
    await refresh();
  };
  modal.body.replaceChildren(
    el("p", {}, item.name + " · " + item.email),
    form([action(label)], () => confirmedMutation(label, apply, modal)));
}

function roleDialog(item, refresh) {
  const label = "Снять полномочия";
  const modal = dialog(label);
  modal.body.replaceChildren(el("p", {}, item.name), form([action(label)], () => confirmedMutation(label, async () => {
    await patch("/v2/admin/users/" + item.id + "/role", { action: "demote" });
    modal.close(); announce("Роль изменена"); await refresh();
  }, modal)));
}

async function updateService(item, changes, refresh) {
  try {
    await patch("/admin/services/" + item.id, { ...changes, version: item.version });
  } catch (error) {
    if (error.status === 409) await refresh();
    throw error;
  }
}

function serviceDialog(item, refresh) {
  const modal = dialog(item ? "Редактировать услугу" : "Новая услуга");
  modal.body.append(form([
    field("Название", "name", { value: item?.name, required: true, minlength: 2, maxlength: 100 }),
    field("Описание", "description", { tag: "textarea", value: item?.description, required: true, maxlength: 500, rows: 4 }),
    action("Сохранить услугу"),
  ], (data) => confirmedMutation("Сохранить услугу", async () => {
    if (item) await updateService(item, data, refresh);
    else await post("/admin/services", data);
    modal.close(); announce("Услуга сохранена"); await refresh();
  }, modal)));
}

function changeService(item, refresh) {
  const label = item.active ? "Деактивировать" : "Активировать";
  const modal = dialog(label + " услугу");
  modal.body.replaceChildren(el("p", {}, item.name), form([action(label)], () => confirmedMutation(label, async () => {
    await updateService(item, { active: !item.active }, refresh);
    modal.close(); announce("Состояние услуги изменено"); await refresh();
  }, modal)));
}

export async function adminPage(content, user) {
  document.title = "Администрирование · SentinelDesk";
  const outlet = el("div", { className: "stack" });
  const tabs = el("nav", { className: "tabs", "aria-label": "Разделы администрирования" });
  const sections = {
    "guest-requests": {
      label: "Гостевые заявки", headings: ["Имя", "Услуга", "Статус", "Обновлена", "Действия"],
      hint: "Имя заявителя", empty: "Гостевых заявок нет.",
      row: (item, refresh) => [item.name, item.service.name, badge(item.status), date(item.updatedAt),
        button("Открыть заявку", "secondary", () => void guestDetails(item.id, refresh))],
    },
    tickets: {
      label: "Заявки", headings: ["Тема", "Автор", "Услуга", "Статус", "Обновлена", "Действия"],
      hint: "Тема, автор или услуга", withStatus: true, empty: "Заявок по этим условиям нет.",
      row: (item, refresh) => [link(item.subject, "/tickets/" + item.id + "?from=admin"), item.owner.name, item.service.name,
        badge(item.status), date(item.updatedAt), nextStatus[item.status] ? button("Изменить статус", "secondary", () =>
          statusDialog(item, refresh)) : "—"],
    },
    users: {
      label: "Пользователи", headings: ["Имя", "Электронная почта", "Роль", "Состояние", "Действия"],
      hint: "Имя или электронная почта", empty: "Пользователи не найдены.",
      row: (item, refresh) => [item.name, item.email, item.role === "ADMIN" ? "Администратор" : "Пользователь",
        stateBadge(item.active, "Активен", "Заблокирован"),
        el("div", { className: "stack" },
          button(item.active ? "Заблокировать" : "Разблокировать", item.active ? "danger" : "secondary", () => userDialog(item, refresh)),
          item.id !== user.id && item.role === "ADMIN" && button("Снять полномочия",
            "secondary", () => roleDialog(item, refresh)))],
    },
    services: {
      label: "Услуги", headings: ["Название", "Описание", "Состояние", "Действия"],
      hint: "Название или описание", empty: "Услуги не найдены.",
      row: (item, refresh) => [item.name, item.description, stateBadge(item.active, "Активна", "Неактивна"),
        el("div", { className: "stack" }, button("Редактировать", "secondary", () => serviceDialog(item, refresh)),
          button(item.active ? "Деактивировать" : "Активировать", "secondary", () => changeService(item, refresh)))],
    },
    audit: {
      label: "Журнал", headings: ["Дата", "Исполнитель", "Действие", "Результат", "Объект"],
      hint: "Исполнитель, действие или тип объекта", empty: "Записей в журнале нет.",
      row: (item) => [date(item.createdAt), item.actor.name, logNames[item.action] ?? item.action,
        item.result === "SUCCESS" ? stateBadge(true, "Выполнено", "") : item.result,
        el("div", {}, objectNames[item.objectType] ?? item.objectType, el("p", { className: "muted small" }, item.objectId))],
    },
  };
  function select(key) {
    for (const [name, tab] of Object.entries(controls)) tab.setAttribute("aria-pressed", String(key === name));
    const listingView = listing({ endpoint: "/admin/" + key, ...sections[key] });
    const addService = key === "services" && button("＋ Новая услуга", "primary", () => serviceDialog(null, listingView.load));
    outlet.replaceChildren(...[addService, listingView.target].filter(Boolean));
    void listingView.load();
  }
  const controls = Object.fromEntries(Object.entries(sections).map(([key, section]) =>
    [key, button(section.label, "", () => select(key))]));
  tabs.append(...Object.values(controls));
  content.replaceChildren(sectionHeader("Администрирование", "Управляйте заявками, аккаунтами и каталогом поддержки."), tabs, outlet);
  select("tickets");
}
