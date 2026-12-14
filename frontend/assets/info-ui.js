import { app, brand, el, link, sectionHeader } from "./dom.js";
import { catalogPages } from "./catalog-ui.js";

export async function servicesPage(content) {
  document.title = "Каталог услуг · SentinelDesk";
  const listing = el("div", { className: "stack", "aria-live": "polite" }, el("p", { className: "muted" }, "Загрузка услуг…"));
  content.replaceChildren(sectionHeader("Каталог услуг", "Выберите услугу, чтобы создать заявку."), listing);
  try {
    const controls = await catalogPages("/services", ({ items }) => {
      listing.replaceChildren(items.length ? el("div", { className: "service-grid" }, items.map((item) =>
      el("article", { className: "panel pad stack" },
        el("h2", {}, item.name), el("p", { className: "body-text muted" }, item.description),
        link("Создать заявку", "/tickets?service=" + encodeURIComponent(item.id), "primary")))) :
        el("p", { className: "panel empty" }, "На этой странице нет активных услуг."));
    });
    listing.after(controls);
  } catch (error) {
    listing.replaceChildren(el("p", { className: "error", role: "alert" }, error.message));
  }
}

export function helpPage(content, signedIn) {
  document.title = "Помощь со входом · SentinelDesk";
  if (!content) {
    content = el("main", { className: "main help-page", id: "content" });
    app.replaceChildren(el("div", { className: "public-shell" },
      el("header", { className: "public-top" }, brand(), link("Войти", "/login", "secondary")), content));
  }
  const topics = [
    ["Код из приложения не принимается", "Включите автоматическую настройку времени на телефоне. Дождитесь нового шестизначного кода и введите его в SentinelDesk. После использования код нельзя ввести повторно."],
    ["Телефон с аутентификатором недоступен", "После ввода пароля выберите «Резервный код». Войдите с одним из сохранённых кодов. Затем на странице безопасности привяжите новый аутентификатор с помощью другого резервного кода."],
    ["Как хранить ключ и резервные коды", "Сохраните резервные коды в менеджере паролей или в защищённом месте. Никому не передавайте QR-код настройки, пароль или одноразовые коды, даже от имени поддержки."],
  ];
  content.replaceChildren(sectionHeader("Помощь со входом", "Восстановите доступ с помощью сохранённых резервных кодов.",
    signedIn && link("К настройкам безопасности", "/security", "secondary")),
  el("div", { className: "stack help-topics" }, topics.map(([title, detail], index) =>
    el("details", { className: "panel pad setting-group", open: index === 0 },
      el("summary", {}, title), el("div", {}, el("p", { className: "body-text muted" }, detail))))));
}
