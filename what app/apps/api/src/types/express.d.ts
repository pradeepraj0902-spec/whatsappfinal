import type { AuthenticatedUser } from "../auth/session.js";

declare global {
  namespace Express {
    interface Request {
      auth?: {
        sessionId: string;
        csrfTokenHash: string;
        user: AuthenticatedUser;
      };
    }
  }
}

export {};
