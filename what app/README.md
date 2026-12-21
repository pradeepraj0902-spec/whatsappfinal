# Relay

Relay is an original-branded messaging workspace. The supported integration is the official WhatsApp Business Platform. An optional, explicitly experimental personal-account QR path uses the unofficial Baileys WhatsApp Web library; it is disabled by default and is not supported or endorsed by Meta.

## Integration boundary

Official business onboarding uses Meta Embedded Signup and server-side token exchange. Messaging and account events arrive through Meta webhooks. The experimental personal path requires the user to scan a real Linked Devices QR code; neither path simulates successful authentication or seeds WhatsApp data.

The official Business App Coexistence route is restricted to eligible WhatsApp Business App accounts and a configured Meta partner integration. It can synchronize up to six months of one-to-one chat history and contacts with the owner's permission. Group chats, calls, disappearing/view-once/live-location messages, and various Business App tools are not supported through that route. See [the architecture and feasibility notes](./docs/architecture.md).

Personal-account QR linking is an unofficial protocol integration. WhatsApp may change the protocol, disconnect or restrict linked accounts, and using unofficial clients may conflict with WhatsApp's [Terms of Service](https://www.whatsapp.com/legal/terms-of-service). It is opt-in (`ENABLE_UNOFFICIAL_WHATSAPP=true`), single-process only, and stores linked-device credentials encrypted. After pairing and explicit consent, Relay requests available contacts, group metadata, and direct/group message history; it also stores new messages across synced chats without requiring each chat to be opened first. WhatsApp controls what history it returns, so this is best-effort and complete history is not guaranteed. Encrypted provider message references are retained for media messages; image, video, audio, and document bytes are fetched from WhatsApp only when the user opens or downloads them and are not stored by Relay. For older imported messages missing a reference, Relay can ask the linked phone to resend that message, but WhatsApp may not return it. Direct and group chats support user-triggered text, JPEG/PNG/WebP images, MP4/3GPP videos, and selected document types up to 16 MB. Group messages and attachments go to every group participant. Media bytes sent by the user are not retained in Relay; only safe attachment metadata and a content hash are stored. Provider read receipts and delivery confirmations are not supported. The unread count is local to Relay and opening a chat does not mark it read on the phone. If a send is not confirmed, check WhatsApp before retrying.

## Local development

Requirements: Node.js 22+, npm, Docker with Compose.

1. Copy `.env.example` to `.env`; set a 32-byte `TOKEN_ENCRYPTION_KEY` for session storage (generate with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`). Set `ENABLE_UNOFFICIAL_WHATSAPP=true` only if you explicitly want the experimental personal QR flow.
2. Run `docker compose up -d`.
3. Run `npm install`.
4. Run `npm run db:generate` and `npm run db:migrate`.
5. Run `npm run dev`.

The web app is served at `http://localhost:5173`; the API is at `http://localhost:3000`.
In development, the API also trusts equivalent `localhost`, `127.0.0.1`, and IPv6 loopback origins on the same port. Production remains restricted to the configured `WEB_ORIGIN`; a rejected sign-in offers a reconnect link to that origin.

## Role-based sign-in

Relay uses one sign-in form at `/`. Enter the account email and password; after authentication, the account role automatically opens the User, Admin, or Super Admin workspace. Public registration is disabled. The Super Admin sets the total system scanner capacity and assigns Admin limits within it; each Admin configures a pool within their limit and can request approval for a higher limit. Super Admins can approve or reject pending requests; approval remains subject to global capacity. User creation is unlimited: one free slot is assigned automatically, otherwise the User waits in FIFO order. Explicit account disconnects and Admin revocations release slots for the oldest waiting Users; temporary reconnects do not. Actual WhatsApp accounts still need to be connected by each User. Admins can review company WhatsApp accounts, reset User passwords, and create company-shared quick replies; Users can insert quick replies from the chat composer and review the message before sending.

Development allows 100 authentication attempts per IP every 15 minutes; production defaults to 10. Set `AUTH_LOGIN_ATTEMPT_LIMIT` in `.env` to a value from 1 to 1000 to override the default.

To create the initial Super Admin, set `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env` (passwords must be at least 12 characters), apply migrations with `npm run db:deploy`, then run `npm run bootstrap:super-admin`. The bootstrap command creates one Super Admin and refuses to promote an existing non-Super-Admin account. Do not commit the populated `.env`.

Without Meta app credentials, official business onboarding remains **Not configured**. The personal QR option is separate and does not require Meta credentials, but it carries the risks above. Meta onboarding additionally requires a Business app, an approved Embedded Signup configuration, partner eligibility, app review/permissions as applicable, and a public HTTPS webhook URL. See [the implementation plan](./docs/implementation-plan.md) and [API notes](./docs/api.md).

Production deployment is intentionally not enabled for live WhatsApp use in this foundation stage. See [deployment prerequisites](./docs/deployment.md).

## Current implementation status

The architecture, schema/migrations, account authentication, official Business App Coexistence onboarding foundation, signed webhook processor, and experimental personal-account QR pairing/session persistence are implemented. Personal direct and group chats support user-triggered text, image, video, and document sends, and incoming direct/group messages are captured across synced chats after history consent. The personal adapter requests available provider history and supports older-page requests; it does not claim complete history. Encrypted provider references allow media to be fetched from WhatsApp on demand, while media bytes are not retained by Relay. Actual groups can be synced and filtered; conversation search covers synced contact/group identity and numbers; Relay-local favourites and the in-app unread notification panel are available. Unread counts are local and clear when chats are opened. Provider read/delivery status, complete deletion/retention workflows, production Meta approval/testing, and live WhatsApp send/pairing tests remain. A green local build is not a substitute for provider approval or end-to-end live account testing.
