# Implementation plan

The implementation is staged so no stage presents unsupported or unconfigured integration behavior as live.

## Stage 1 — Foundation (implemented)

- Establish the workspace layout, environment contract, local Docker services, TypeScript build configuration, and database schema.
- Implement server startup, health/config status, and a frontend setup state that clearly says Meta is not configured until credentials are supplied.
- Add basic automated checks and local setup/deployment documentation.

## Stage 2 — Application identity and isolation (foundation implemented)

- Add secure user registration/login, password hashing, CSRF defenses, revocable server sessions, and rate limits.
- Add authorization middleware and tests that prove cross-user account access is rejected.
- Add consent capture, audit events, configurable retention, and user/account deletion flows.

## Stage 3 — Real Meta onboarding (Coexistence foundation implemented)

- Configure Meta Embedded Signup and current supported business app coexistence settings.
- Exchange codes server-side, verify account/phone assets, and encrypt tokens at rest with account-bound AES-GCM.
- Persist real account/session status; the Coexistence flow is gated on complete server configuration.
- Live integration tests with approved Meta assets, permission verification, operational revocation, and failure recovery remain required.
- Local disconnect removes credentials and clearly distinguishes that from Meta-side unlinking; provider-side revocation support remains to be verified.

## Stage 3b — Experimental personal-account QR (pairing foundation implemented)

- Use Baileys only behind `ENABLE_UNOFFICIAL_WHATSAPP=true`; keep the Meta Business route separate.
- Require an explicit user risk/ownership acknowledgement and a real scan in WhatsApp Linked Devices. Never fabricate a connected state.
- Persist Baileys credentials and Signal keys encrypted in account-scoped database records; stream transient QR updates only to the owning user.
- Reconnect stored sessions in one API process and remove local keys on disconnect. The user must also unlink the device in WhatsApp settings.
- With explicit consent, the personal adapter requests available direct and group history and captures new messages across synced chats; both remain partial/provider-dependent. Encrypted provider references enable on-demand viewing of received image, video, and audio media without retaining media bytes in Relay. Contacts and group metadata are requested after QR pairing but remain partial/provider-dependent. User-triggered direct and group text, image, video, and document sends are available; provider delivery/read updates remain unsupported. Unread counts are local-only. The unofficial path is not a production-ready WhatsApp integration and may be blocked or conflict with WhatsApp terms.

## Stage 4 — Webhooks and synchronization (initial processor implemented)

- Implement challenge verification, raw-body HMAC signature validation, and durable Redis/BullMQ enqueue.
- Idempotently process supported message, status, history, contact, and Business App echo events.
- Record consent and provider-reported partial synchronization. Test replay/retry behavior and add operational dead-letter/retention controls.
- Add contract tests using sanitized provider fixtures; fixtures are tests only and never seeded as production user data.

## Stage 5 — Messaging, media, and real-time UI (partially implemented)

- Implemented: owner-scoped direct/group chat browsing for connected personal QR accounts; actual group metadata is fetched on demand, and inbound text is persisted only after the user opens a chat.
- Implemented: manual direct and group text, image, video, and document sends with CSRF, rate limiting, owner/account/group validation, and request idempotency. Media bytes are sent to WhatsApp but not retained in Relay. Official Cloud API sending remains subject to its 24-hour/template policy.
- Implemented: local unread counts/filters, cleared when a conversation is viewed; this does not send a WhatsApp read receipt. Emoji picker is integrated into the composer.
- Add private media retention/access controls if Relay later needs to display uploaded media after send; current records contain metadata only.
- Add authenticated Socket.IO rooms, durable reconnect recovery, status updates, failure display, and safe retry/reconciliation.
- Build original-branded responsive conversation/message views from actual API data; show unsupported capabilities and sync completeness.

## Stage 6 — Production readiness

- Complete integration, end-to-end, security, cross-account isolation, reconnect, and load tests.
- Add production migrations, backups, key rotation, observability with redaction, operational runbooks, and deployment configuration.
- Complete Meta App Review/permissions, partner eligibility, billing setup, webhook HTTPS validation, privacy/terms disclosures, and production approval.

## Acceptance criteria

- No dummy or static WhatsApp account/message data is returned by production endpoints.
- Personal QR linking is shown only when explicitly enabled, clearly labeled unofficial/experimental, and backed by real user-scanned authentication.
- Unsupported Coexistence features are not shown as available actions.
- Provider credentials never enter the browser or logs and are encrypted in durable storage.
- Account ownership is enforced on every API and socket operation.
- Webhook duplicates do not create duplicate messages; invalid signatures are rejected.
- Partial history is labeled as partial and the source/reported range is retained.
- A Meta integration that has not been configured or approved displays a clear unavailable/setup state.
