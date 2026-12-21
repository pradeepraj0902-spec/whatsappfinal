import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "../generated/prisma/client.js";
import { prisma } from "../db.js";
import { CSRF_COOKIE, hashToken, readCookie, SESSION_COOKIE } from "../auth/session.js";

function equalToken(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export async function requireAuth(request: Request, response: Response, next: NextFunction) {
  const token = readCookie(request.headers.cookie, SESSION_COOKIE);
  if (!token) {
    response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
    return;
  }

  const session = await prisma.applicationSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, email: true, role: true, isActive: true } } }
  });

  if (!session || session.expiresAt <= new Date() || !session.user.isActive) {
    if (session) await prisma.applicationSession.delete({ where: { id: session.id } });
    response.status(401).json({ error: { code: "SESSION_EXPIRED", message: "Your session has expired. Sign in again." } });
    return;
  }

  request.auth = {
    sessionId: session.id,
    csrfTokenHash: session.csrfTokenHash,
    user: session.user
  };
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (request: Request, response: Response, next: NextFunction) => {
    if (!request.auth) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!roles.includes(request.auth.user.role)) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "You do not have permission to access this resource." } });
      return;
    }
    next();
  };
}

export async function requireUser(request: Request, response: Response, next: NextFunction) {
  let authenticated = false;
  await requireAuth(request, response, () => {
    authenticated = true;
  });
  if (!authenticated) return;
  requireRole("USER")(request, response, next);
}

export function isTrustedOrigin(origin: string | undefined, webOrigin: string, allowLoopbackAliases = false) {
  if (origin === webOrigin) return true;
  if (!allowLoopbackAliases || !origin) return false;

  try {
    const requestUrl = new URL(origin);
    const trustedUrl = new URL(webOrigin);
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    return requestUrl.protocol === "http:" &&
      trustedUrl.protocol === "http:" &&
      loopbackHosts.has(requestUrl.hostname) &&
      loopbackHosts.has(trustedUrl.hostname) &&
      requestUrl.port === trustedUrl.port;
  } catch {
    return false;
  }
}

export function requireTrustedOrigin(webOrigin: string, allowLoopbackAliases = false) {
  return (request: Request, response: Response, next: NextFunction) => {
    if (!isTrustedOrigin(request.get("origin"), webOrigin, allowLoopbackAliases)) {
      response.status(403).json({
        error: {
          code: "ORIGIN_REJECTED",
          message: "The request origin is not allowed.",
          reconnectUrl: new URL(webOrigin).origin
        }
      });
      return;
    }
    next();
  };
}

export function requireCsrf(request: Request, response: Response, next: NextFunction) {
  const cookieToken = readCookie(request.headers.cookie, CSRF_COOKIE);
  const headerToken = request.get("x-csrf-token");
  if (!cookieToken || !headerToken || !equalToken(cookieToken, headerToken)) {
    response.status(403).json({ error: { code: "CSRF_REJECTED", message: "Refresh the page and try again." } });
    return;
  }

  if (request.auth && !equalToken(hashToken(cookieToken), request.auth.csrfTokenHash)) {
    response.status(403).json({ error: { code: "CSRF_REJECTED", message: "Refresh the page and try again." } });
    return;
  }
  next();
}
