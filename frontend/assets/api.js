import { path } from "./dom.js";

let token;

export class ApiError extends Error {
  constructor(error, status) {
    super(error?.message ?? "Сервис временно недоступен.");
    this.code = error?.code;
    this.status = status;
  }
}

export async function api(endpoint, options = {}) {
  const method = options.method ?? "GET";
  const headers = { Accept: "application/json" };
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    headers["X-CSRF-Token"] = token ?? "";
  }
  const response = await fetch("/api" + endpoint, {
    method, headers, body: method !== "GET" ? JSON.stringify(options.body ?? {}) : undefined,
    credentials: "same-origin", cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (data?.error?.code === "AUTH_REQUIRED" && path !== "/login" && path !== "/register") {
      document.dispatchEvent(new CustomEvent("session-ended"));
    }
    throw new ApiError(data?.error, response.status);
  }
  if (data?.csrfToken) token = data.csrfToken;
  return data;
}

export const post = (endpoint, body) => api(endpoint, { method: "POST", body });
export const patch = (endpoint, body) => api(endpoint, { method: "PATCH", body });
