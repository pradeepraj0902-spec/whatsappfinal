# Architecture and integration feasibility

## Feasibility decision

The primary integration targets the **official WhatsApp Business Platform**, including Embedded Signup and the WhatsApp Business App Coexistence option for eligible businesses. A separate, opt-in experimental adapter supports personal-account Linked Devices pairing using Baileys; it is disabled by default and is not an official Meta integration.

Meta's official APIs are business messaging APIs. The supported onboarding path is Meta OAuth/Embedded Signup, not a generic QR-code session that pairs any personal WhatsApp account. Coexistence is a separate, official onboarding option for an existing WhatsApp **Business App** account. It requires the user to approve sharing, the integration to be an eligible Tech Provider or Solution Partner, a correctly configured Meta app, and webhook/session logging support. Its onboarding flow is controlled by Meta; this application must not invent a QR scan or authentication success.

Meta's current Business App onboarding documentation describes Embedded Signup v5 with Business App onboarding enabled by default. The integration uses that flow's session logging and expects the explicit `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` result. Meta changes these flows over time, so the signup configuration/version and event shape must be revalidated against the Meta app before production.

### Coexistence capabilities and limits

According to Meta's Business App onboarding documentation:

- Up to six months of one-to-one message history and WhatsApp-number contacts can be synchronized if the business explicitly allows it.
- New one-to-one messages can be mirrored through the supported webhook events.
- Group chats are not synchronized.
- Calls, disappearing messages, view-once and live-location messages, channels, broadcast lists, and various Business App tools are unavailable through Cloud API.
- Existing companion devices are unlinked as part of onboarding and have to be linked again.
- Cloud API messaging has its own pricing and customer-service-window/template rules; coexistence throughput is fixed at 20 messages per second.
- Synchronization is partial by design. The UI and logs must report the provider's actual history status and must never claim complete account history.

Ordinary Cloud API onboarding is also supported by the adapter design, but it does not turn a personal account into a general WhatsApp Web session. Account type and provider capabilities must be visible to users.

### Experimental personal-account QR adapter

The personal QR path uses Baileys to establish a user-approved Linked Devices session. It does not bypass the phone's QR confirmation, decrypt messages without the linked-device keys, or claim official WhatsApp support. The integration can stop working when WhatsApp changes its private web protocol; WhatsApp may disconnect or restrict an account, and use may conflict with its [Terms of Service](https://www.whatsapp.com/legal/terms-of-service). Enable it only with `ENABLE_UNOFFICIAL_WHATSAPP=true` after explicit user consent.

The QR is streamed only to the authenticated owner and is never logged or persisted. Baileys credentials and Signal keys are stored in separate PostgreSQL records encrypted with AES-256-GCM and account/type/key-bound associated data. A single API process must own each personal-account socket; do not horizontally scale this experimental path. Disconnection deletes the local session, and the user is instructed to remove the linked device in WhatsApp settings as well. With separate account-scoped consent, after pairing the adapter requests the `regular_low` app-state collection and stores/displays only contacts emitted by Baileys; it also fetches available group metadata. Both sets may be partial, and no data is fabricated. Consent can be revoked for contact sync, which deletes that account's locally stored contacts. Group metadata can also be refreshed manually. With explicit chat-history consent, the adapter requests the history Baileys supports and stores returned direct and group messages (including outbound messages) and media metadata; group sender display names are stored when the provider supplies them. Older pages can be requested from the oldest stored conversation-message key. The provider may return only partial history. For media messages, an account/message-bound encrypted provider message is stored so an authenticated owner can fetch the media from WhatsApp on demand; downloaded media bytes are streamed to the client and not retained by Relay. New live direct and group messages are also captured across synced conversations without requiring users to open each chat first; messages are deduplicated by provider message ID and streamed to the authenticated owner. A synced group is available for user-triggered text and image, video, and document sends once selected in Relay; group messages and attachments are delivered to all participants. Direct chats also support user-triggered text and image, video, and document sends. File bytes are passed to WhatsApp and not retained by Relay, which stores attachment metadata and a content hash only for user-sent media. Provider delivery/read updates are unsupported. Unread counts are local and opening a chat does not send a provider read receipt. Inbox search covers locally synced names and numbers only; favourites are a Relay-local pin preference, and the in-app notification panel does not mirror WhatsApp's full unread state or provide operating-system notifications.

Sources:

- [About the WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform)
- [Embedded Signup overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview)
- [Onboard WhatsApp Business App users (Coexistence)](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- [WhatsApp webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)

## Product and trust boundaries

1. The browser never receives provider access tokens or encrypted session credentials.
2. A signed-in application user owns each WhatsApp account. Every query and mutation is scoped by that owner.
3. Embedded Signup returns a short-lived code to the browser; the API exchanges it server-to-server and encrypts any long-lived credential before storage.
4. Webhook authenticity is checked against the raw request body before processing. Provider message IDs are idempotency keys.
5. Webhooks are the source of truth for inbound messages and delivery statuses. The UI does not fabricate account, contact, conversation, history, presence, or message data.
6. User consent and provider synchronization results are recorded. The system can represent incomplete history and unsupported message types.
7. Account disconnect removes stored credentials and revokes/unsubscribes where Meta's API supports it; it does not claim that provider-side asset deletion has occurred unless confirmed by Meta.
8. The experimental QR path is feature-flagged and stores its linked-device keys separately from Meta access tokens. Do not enable it for production or expose QR/session material to logs or third parties.

## System architecture

```text
React + TypeScript SPA
    │ HTTPS / same-origin session cookie
    ▼
Express API ───── Socket.IO (authorized user rooms)
    │                    ▲
    ├── PostgreSQL/Prisma│
    ├── Redis + BullMQ   │
    ├── Meta Graph API   │
    └── Baileys (opt-in personal QR)
             ▲           │
             └── signed Meta webhooks
```

### Runtime components

- `apps/web`: responsive original-branded React UI, account connection and status, conversation list and chat workspace. It displays capability limits.
- `apps/api`: application authentication, user/account-scoped REST endpoints, Embedded Signup token exchange, webhook verification/ingestion, and the opt-in experimental Baileys connection manager.
- `prisma`: relational schema for app users, sessions, provider accounts, synchronized data, and audit/synchronization records.
- PostgreSQL: durable application state and encrypted provider credentials.
- Redis/BullMQ: webhook processing and synchronization/retry jobs; provider webhooks are acknowledged quickly and processed idempotently.
- Object storage (later phase): private media objects with short-lived authorized access URLs. Do not proxy public media URLs or expose provider credentials.
- `packages/shared` (later phase): API contracts and capability types shared between frontend and backend.

## Folder structure

```text
.
├── apps/
│   ├── api/
│   │   └── src/{config,middleware,routes,services,webhooks}/
│   └── web/
│       └── src/{components,features,lib}/
├── docs/
│   ├── api.md
│   ├── architecture.md
│   └── implementation-plan.md
├── prisma/
│   └── schema.prisma
├── docker-compose.yml
├── .env.example
└── package.json
```

## Data model

The schema in `prisma/schema.prisma` contains the required account-isolated entities:

- `User`, `ApplicationSession`: app identity and revocable browser sessions.
- `WhatsAppAccount`, `WhatsAppSession`, `PersonalWhatsAppSession`, `PersonalWhatsAppSignalKey`: provider asset metadata, encrypted Meta tokens, and separately encrypted Baileys credentials/Signal keys.
- `Contact`, `Conversation`, `Group`, `GroupMember`: account-scoped synchronized identity and conversation records. Group entities are reserved for provider adapters that support groups; Coexistence does not.
- `Message`, `MessageAttachment`, `MessageDeliveryStatus`: idempotent provider message records, account-scoped client request IDs for outbound sends, private media references, and delivery receipts where supported.
- `SynchronizationLog`, `AuditLog`: consented synchronization outcome and security-relevant actions.

Provider IDs are never assumed globally unique where they are account-scoped. Unique constraints combine the owning WhatsApp account and provider identifiers. Deletes should use explicit account deletion workflows so audit/retention policy can be applied rather than relying on broad cascading deletion.

## Security design

- Password hashes use a slow password KDF; app sessions are random, revocable, HTTP-only cookies, never local storage.
- Session cookies use `SameSite` and secure production flags; unsafe requests require CSRF protection and rate limits.
- Provider access tokens use authenticated encryption (AES-256-GCM with a deployment-managed key); keys are not in source control. Key rotation needs a key-version migration.
- Webhook GET verification is limited to Meta's challenge protocol; webhook POST signatures are verified against raw bytes and the configured app secret.
- Validate all request and webhook fields, enforce body limits, and avoid logging credentials, message bodies, media URLs, or raw webhook payloads.
- Use TLS, restrictive CORS/CSP, security headers, least-privilege DB credentials, and per-user authorization on every endpoint/socket subscription.
- Retention and deletion are explicit product controls and must match legal obligations and Meta policy.

## Real-time and delivery model

Meta webhooks are the authoritative inbound stream for the official Business integration. After signature verification, the API enqueues idempotent processing keyed by provider webhook/message ID. A successful durable enqueue is acknowledged to Meta; retries use bounded exponential backoff and dead-letter visibility. Processed data is committed before an authorized `account:<id>`/user-room event is emitted. Official business outbound sends use Cloud API and provider message IDs. The experimental personal adapter listens for Baileys `notify` events only for opened direct/group conversations, persists deduplicated text messages and increments a local unread counter, then emits an owner-scoped SSE event so the UI reloads durable state. Opening a conversation clears only Relay's unread count and does not send a WhatsApp read receipt. The personal adapter sends direct text/media and group text through its linked socket; provider responses are persisted but delivery/read updates are not claimed. Neither path should automatically retry an ambiguous send unless provider idempotency/reconciliation makes duplicates impossible.

Presence/last-seen, archived/pinned state, arbitrary history export, editing/deleting/reacting, forwarding, and read receipts are capability-dependent and are not assumed to be available.

## Scale and resilience

Paginate conversations and messages by stable provider timestamp/ID cursors, not offsets. Deduplicate webhook deliveries with database unique keys. Queue history sync and media transfers with per-account concurrency limits and retry policy. Keep sockets as a delivery optimization; clients recover by fetching paginated durable state after reconnect.
