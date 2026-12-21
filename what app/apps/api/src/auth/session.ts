import { createHash, randomBytes } from "node:crypto";
import type { Response } from "express";
import type { UserRole } from "../generated/prisma/client.js";

export const SESSION_COOKIE = "relay_session";
export const CSRF_COOKIE = "relay_csrf";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
}

export function createOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function setSessionCookies(
  response: Response,
  sessionToken: string,
  csrfToken: string,
  secure: boolean
) {
  const common = `Path=/; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? "; Secure" : ""}`;
  response.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=${sessionToken}; ${common}; HttpOnly`,
    `${CSRF_COOKIE}=${csrfToken}; ${common}`
  ]);
}

export function clearSessionCookies(response: Response, secure: boolean) {
  const common = `Path=/; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
  response.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=; ${common}; HttpOnly`,
    `${CSRF_COOKIE}=; ${common}`
  ]);
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  const prefix = `${name}=`;
  const entry = cookieHeader?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return entry?.slice(prefix.length);
}
