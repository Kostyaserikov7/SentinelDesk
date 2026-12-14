const urlAttributes = new Set(["href", "src", "action", "formaction", "poster", "cite", "xlink:href"]);

function permittedUrl(tag, attribute, value) {
  if (typeof value !== "string") return false;
  if (tag === "img" && attribute === "src" && value.length <= 65_536 &&
      /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return true;
  return /^\/(?![\/\\])/.test(value) && !/[\u0000-\u0020\\]/.test(value);
}

// All string children, including user and API data, are inserted as text nodes.
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    const attribute = name.toLowerCase();
    if (attribute.startsWith("on")) {
      if (typeof value === "function") node.addEventListener(attribute.slice(2), value);
      continue;
    }
    if (attribute === "srcdoc" || attribute === "srcset") continue;
    if (urlAttributes.has(attribute) && !permittedUrl(tag, attribute, value)) continue;
    node.setAttribute(name === "className" ? "class" : name, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child instanceof Node) node.append(child);
    else if (child !== null && child !== undefined && child !== false) {
      const item = document.createTextNode("");
      item.textContent = String(child);
      node.append(item);
    }
  }
  return node;
}

export const app = document.querySelector("#app");
export const path = location.pathname.replace(/\/$/, "") || "/login";
export const statusNames = { NEW: "Новая", IN_PROGRESS: "В работе", CLOSED: "Закрыта" };
export const date = (value) => new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
export const icon = (mark) => el("span", { className: "icon", "aria-hidden": "true" }, mark);
const statusClasses = { NEW: "new", IN_PROGRESS: "in_progress", CLOSED: "closed", COMPLETED: "closed", REJECTED: "blocked" };
const guestLabels = { COMPLETED: "Выполнена", REJECTED: "Отклонена" };
export const badge = (value) => el("span", { className: "badge " + (Object.hasOwn(statusClasses, value) ? statusClasses[value] : "") },
  Object.hasOwn(statusNames, value) ? statusNames[value] : Object.hasOwn(guestLabels, value) ? guestLabels[value] : "Неизвестный статус");
export const notice = (message) => el("p", { className: "notice" }, message);
export const button = (label, className = "secondary", onclick) => el("button", { type: "button", className, onclick }, label);
export const action = (label) => el("button", { type: "submit", className: "primary" }, label);
export const link = (label, href, className) => el("a", { href, className }, label);

export function field(label, name, attributes = {}) {
  const { tag = "input", choices, ...props } = attributes;
  const input = el(tag, { name, ...props }, choices?.map(([value, title]) => el("option", { value }, title)));
  if (props.value !== undefined) input.value = props.value;
  return el("label", { className: "field" }, el("span", {}, label), input);
}

export function form(children, submit) {
  const error = el("p", { className: "error", role: "alert", hidden: true });
  const node = el("form", { className: "form" }, children, error);
  node.addEventListener("submit", async (event) => {
    event.preventDefault();
    const buttons = Array.from(node.querySelectorAll("button[type=submit]")).filter((item) => !item.disabled);
    buttons.forEach((item) => { item.disabled = true; });
    error.hidden = true;
    try {
      await submit(Object.fromEntries(new FormData(node)), node);
    } catch (issue) {
      error.textContent = issue.message || "Не удалось выполнить действие.";
      error.hidden = false;
    } finally {
      buttons.forEach((item) => { item.disabled = false; });
    }
  });
  return node;
}

export function brand() {
  return el("div", { className: "brand" }, el("span", { className: "brand-mark", "aria-hidden": "true" }),
    el("span", {}, "Sentinel", el("b", {}, "Desk")));
}

export function sectionHeader(title, description, extra) {
  return el("header", { className: "section-header" },
    el("div", {}, el("h1", {}, title), el("p", {}, description)), extra);
}

export function announce(message) {
  document.querySelector("#announcements").textContent = message;
}
