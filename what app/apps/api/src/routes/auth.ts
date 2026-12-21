import { randomBytes } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { verifyPassword } from "../auth/password.js";
import {
  clearSessionCookies,
  createOpaqueToken,
  hashToken,
  readCookie,
  setSessionCookies,
  CSRF_COOKIE,
  SESSION_TTL_SECONDS
} from "../auth/session.js";
import { prisma } from "../db.js";
import { requireAuth, requireCsrf, requireTrustedOrigin } from "../middleware/auth.js";
import type { UserRole } from "../generated/prisma/client.js";
import type { AppConfig } from "../types.js";

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(128)
});

const loginPortals: Record<string, UserRole> = {
  user: "USER",
  admin: "ADMIN",
  "super-admin": "SUPER_ADMIN"
};

export function createAuthRouter(config: AppConfig) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  const secure = config.nodeEnv === "production";
  const authAttemptLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.authLoginAttemptLimit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many sign-in attempts. Try again later." } }
  });
  const login = (expectedRole?: UserRole) => async (request: import("express").Request, response: import("express").Response) => {
    const parsed = credentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_INPUT", message: "Enter a valid email and password." } });
      return;
    }

    const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
    const valid = user ? await verifyPassword(parsed.data.password, user.passwordHash) : false;
    if (!user || !valid || !user.isActive || (expectedRole && user.role !== expectedRole)) {
      response.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } });
      return;
    }

    const sessionToken = createOpaqueToken();
    const csrfToken = createOpaqueToken();
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
    await prisma.$transaction([
      prisma.applicationSession.create({
        data: {
          tokenHash: hashToken(sessionToken),
          csrfTokenHash: hashToken(csrfToken),
          userId: user.id,
          expiresAt
        }
      }),
      prisma.auditLog.create({
        data: { userId: user.id, action: "user.signed_in", targetType: "User", targetId: user.id }
      })
    ]);

    setSessionCookies(response, sessionToken, csrfToken, secure);
    response.json({ user: { id: user.id, email: user.email, role: user.role }, csrfToken });
  };

  router.get("/csrf", (_request, response) => {
    const token = randomBytes(32).toString("base64url");
    response.setHeader(
      "Set-Cookie",
      `${CSRF_COOKIE}=${token}; Path=/; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? "; Secure" : ""}`
    );
    response.json({ csrfToken: token });
  });

  router.post("/register", authAttemptLimit, trustedOrigin, requireCsrf, (_request, response) => {
    response.status(403).json({
      error: { code: "ADMIN_PROVISIONING_REQUIRED", message: "Ask your Admin to create a User account." }
    });
  });

  router.post("/login", authAttemptLimit, trustedOrigin, requireCsrf, (request, response, next) => {
    void login()(request, response).catch(next);
  });
  router.post("/login/:portal", authAttemptLimit, trustedOrigin, requireCsrf, (request, response, next) => {
    const expectedRole = loginPortals[request.params.portal];
    if (!expectedRole) {
      response.status(404).json({ error: { code: "LOGIN_PORTAL_NOT_FOUND", message: "The sign-in portal does not exist." } });
      return;
    }
    void login(expectedRole)(request, response).catch(next);
  });

  router.get("/me", requireAuth, (request, response) => {
    response.json({
      user: request.auth?.user,
      csrfToken: readCookie(request.headers.cookie, CSRF_COOKIE)
    });
  });

  router.post("/logout", trustedOrigin, requireAuth, requireCsrf, async (request, response) => {
    await prisma.applicationSession.delete({ where: { id: request.auth!.sessionId } });
    await prisma.auditLog.create({
      data: {
        userId: request.auth!.user.id,
        action: "user.signed_out",
        targetType: "User",
        targetId: request.auth!.user.id
      }
    });
    clearSessionCookies(response, secure);
    response.status(204).end();
  });

  return router;
}
