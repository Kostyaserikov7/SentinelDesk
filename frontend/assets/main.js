import { api } from "./api.js";
import { renderPublic } from "./auth-ui.js";
import { app, brand, el, link, path } from "./dom.js";
import { workspace } from "./workspace.js";
import { ticketsPage, ticketPage } from "./tickets-ui.js";
import { adminPage } from "./admin-ui.js";
import { helpPage, servicesPage } from "./info-ui.js";
import { securityPage } from "./security-ui.js";
import { guestRequestPage } from "./guest-ui.js";

function showMessage(title, text) {
  app.replaceChildren(el("main", { className: "center-page", id: "content" }, brand(),
    el("h1", {}, title), el("p", {}, text), link("Перейти ко входу", "/login", "primary")));
}

document.addEventListener("session-ended", () => showMessage("Сессия завершена", "Войдите снова, чтобы продолжить."));

try {
  const session = await api("/session");
  if (path === "/login" || path === "/register") renderPublic(session);
  else if (path === "/help") helpPage(session.user ? workspace(session.user) : null, Boolean(session.user));
  else if (path === "/request") await guestRequestPage(session.user ? workspace(session.user) : null);
  else if (!session.user) showMessage("Требуется вход", "Войдите, чтобы открыть рабочее пространство.");
  else {
    const content = workspace(session.user);
    if (path === "/admin" && session.user.role === "ADMIN") await adminPage(content, session.user);
    else if (path === "/admin") content.replaceChildren(el("h1", {}, "Доступ запрещён"), link("К моим заявкам", "/tickets"));
    else if (path === "/tickets") ticketsPage(content);
    else if (path === "/services") await servicesPage(content);
    else if (path === "/security") await securityPage(content, session.user);
    else await ticketPage(content, session.user);
  }
} catch (error) {
  showMessage("Не удалось открыть SentinelDesk", error.message);
}
