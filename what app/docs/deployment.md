# Deployment prerequisites

This repository is a development foundation, not a production-ready WhatsApp service. Do not expose it as a complete WhatsApp client: although the initial Coexistence onboarding and webhook processing paths exist, conversation/message APIs, message sending, media, real-time sockets, full account deletion, and live Meta end-to-end tests are not implemented.

## Local container services

`docker compose up -d` starts PostgreSQL and Redis for local development. The API uses PostgreSQL-backed Prisma for application accounts and sessions, and Redis/BullMQ to process signed Meta webhooks asynchronously. Keep Redis private; webhook job payloads can contain personal message content and are retained for retry/short-term diagnostics.

The personal-account Baileys adapter is experimental and disabled by default. Local testing requires `ENABLE_UNOFFICIAL_WHATSAPP=true`, a stable `TOKEN_ENCRYPTION_KEY`, and exactly one API process. It is not suitable for a horizontally scaled or production deployment; WhatsApp may change or block the private protocol, and chat/history synchronization is not implemented.

## Production setup checklist

Before deploying the completed product:

1. Use managed PostgreSQL and Redis with private networking, TLS, backups, restore drills, and least-privilege credentials.
2. Provide `DATABASE_URL`, `WEB_ORIGIN`, `API_PORT`, `NODE_ENV=production`, the Meta app/config values, and `TOKEN_ENCRYPTION_KEY` through a secret manager. Never commit `.env` or provider credentials.
3. Use a fresh, random 32-byte encryption key encoded as base64. Protect it separately from the database, document a rotation procedure, and never log it.
4. Build and deploy the web/API behind HTTPS on a same-origin reverse proxy. Configure restrictive CSP, rate limits, trusted proxy behavior, monitoring/redaction, and incident alerts.
5. Apply migrations with `npm run db:deploy`; do not use `prisma migrate dev` in production.
6. Configure a Meta Business app and current Embedded Signup v5 configuration, required app review/permissions, partner eligibility, customer billing, webhook subscriptions, privacy notice/consent, and a public HTTPS callback. Business App onboarding must be enabled in the Meta configuration.
7. Test onboarding, revocation, webhook signatures, retries, deduplication, deletion, and cross-account isolation with approved Meta test assets before any live users.

Until the later integration stages exist and pass those checks, set no live WhatsApp credentials and keep account connection unavailable.
