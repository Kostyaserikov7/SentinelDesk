import type { NextFunction, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { technicalLog } from "./technical-log.js";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const invalidAuth = () => new HttpError(401, "INVALID_AUTH", "Проверьте данные для входа или код.");
export const forbidden = () => new HttpError(403, "FORBIDDEN", "Доступ запрещён.");
export const notFound = () => new HttpError(404, "NOT_FOUND", "Запись не найдена.");
export const conflict = (message: string) => new HttpError(409, "CONFLICT", message);

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  return schema.parse(value);
}

export function singleHeader(req: Pick<Request, "rawHeaders">, name: string) {
  let value: string | undefined;
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    if (req.rawHeaders[index].toLowerCase() !== name) continue;
    if (value !== undefined) return undefined;
    value = req.rawHeaders[index + 1];
  }
  return value;
}

export function isPrismaError(error: unknown, code: string) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

export function isTransactionConflict(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2034") return true;
    if (error.code !== "P2010") return false;
    if (["40001", "40P01"].includes(String(error.meta?.code))) return true;
    error = error.meta?.driverAdapterError;
  }
  if (!(error instanceof Error) || error.name !== "DriverAdapterError") return false;
  const cause = error.cause;
  return !!cause && typeof cause === "object" && "kind" in cause && cause.kind === "TransactionWriteConflict";
}

export function respondError(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    technicalLog("RESPONSE_STREAM", res.locals.requestId);
    res.destroy();
    return;
  }
  let issue = new HttpError(500, "INTERNAL", "Внутренняя ошибка. Сообщите номер запроса администратору.");
  if (error instanceof HttpError) issue = error;
  else if (error instanceof z.ZodError) issue = new HttpError(400, "VALIDATION", "Проверьте заполнение полей.");
  else if (isPrismaError(error, "P2002")) issue = conflict("Запись с таким значением уже существует.");
  else if (isTransactionConflict(error)) issue = conflict("Данные изменились. Обновите страницу и повторите.");
  else if (error && typeof error === "object" && "type" in error) {
    if (error.type === "entity.too.large") issue = new HttpError(413, "BODY_LIMIT", "Данные слишком велики.");
    if (error.type === "entity.parse.failed") issue = new HttpError(400, "VALIDATION", "Некорректный JSON.");
  }
  res.locals.securityError = issue.code;
  if (issue.status >= 500) technicalLog(issue.code, res.locals.requestId);
  res.status(issue.status).json({ error: { code: issue.code, message: issue.message, requestId: res.locals.requestId } });
}
