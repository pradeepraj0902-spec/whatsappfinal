-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('NOT_CONFIGURED', 'CONNECTING', 'CONNECTED', 'DISCONNECTED', 'SESSION_EXPIRED', 'ERROR');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CLOUD_API', 'BUSINESS_APP_COEXISTENCE');

-- CreateEnum
CREATE TYPE "ConversationType" AS ENUM ('DIRECT', 'GROUP');

-- CreateEnum
CREATE TYPE "MessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "MessageType" AS ENUM ('TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT', 'STICKER', 'LOCATION', 'INTERACTIVE', 'UNSUPPORTED');

-- CreateEnum
CREATE TYPE "DeliveryState" AS ENUM ('SENT', 'DELIVERED', 'READ', 'FAILED');

-- CreateEnum
CREATE TYPE "SyncState" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicationSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "csrfTokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicationSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignupAttempt" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignupAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppAccount" (
    "id" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "accountType" "AccountType" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'CONNECTING',
    "providerAccountId" TEXT NOT NULL,
    "providerPhoneNumberId" TEXT NOT NULL,
    "phoneNumber" TEXT,
    "profileName" TEXT,
    "profilePictureUrl" TEXT,
    "historyFrom" TIMESTAMP(3),
    "historyTo" TIMESTAMP(3),
    "historyIsPartial" BOOLEAN NOT NULL DEFAULT true,
    "consentGrantedAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3),
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppSession" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "encryptedAccessToken" BYTEA NOT NULL,
    "tokenNonce" BYTEA NOT NULL,
    "tokenAuthTag" BYTEA NOT NULL,
    "encryptionKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "providerContactId" TEXT NOT NULL,
    "phoneNumber" TEXT,
    "displayName" TEXT,
    "profilePictureUrl" TEXT,
    "isInAddressBook" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "providerConversationId" TEXT NOT NULL,
    "type" "ConversationType" NOT NULL DEFAULT 'DIRECT',
    "contactId" TEXT,
    "groupId" TEXT,
    "title" TEXT,
    "lastMessageAt" TIMESTAMP(3),
    "lastInboundAt" TIMESTAMP(3),
    "unreadCount" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Group" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "providerGroupId" TEXT NOT NULL,
    "name" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupMember" (
    "groupId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupMember_pkey" PRIMARY KEY ("groupId","contactId")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "senderContactId" TEXT,
    "direction" "MessageDirection" NOT NULL,
    "type" "MessageType" NOT NULL,
    "body" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "replyToProviderId" TEXT,
    "providerErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageAttachment" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "providerMediaId" TEXT,
    "objectKey" TEXT,
    "mimeType" TEXT,
    "fileName" TEXT,
    "byteSize" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageDeliveryStatus" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "state" "DeliveryState" NOT NULL,
    "recipientId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "providerError" TEXT,

    CONSTRAINT "MessageDeliveryStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SynchronizationLog" (
    "id" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "state" "SyncState" NOT NULL,
    "kind" TEXT NOT NULL,
    "providerRequestId" TEXT,
    "historyFrom" TIMESTAMP(3),
    "historyTo" TIMESTAMP(3),
    "isPartial" BOOLEAN NOT NULL DEFAULT true,
    "recordsProcessed" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "SynchronizationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicationSession_tokenHash_key" ON "ApplicationSession"("tokenHash");

-- CreateIndex
CREATE INDEX "ApplicationSession_userId_expiresAt_idx" ON "ApplicationSession"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "ApplicationSession_expiresAt_idx" ON "ApplicationSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SignupAttempt_tokenHash_key" ON "SignupAttempt"("tokenHash");

-- CreateIndex
CREATE INDEX "SignupAttempt_userId_expiresAt_idx" ON "SignupAttempt"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "SignupAttempt_expiresAt_idx" ON "SignupAttempt"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppAccount_providerPhoneNumberId_key" ON "WhatsAppAccount"("providerPhoneNumberId");

-- CreateIndex
CREATE INDEX "WhatsAppAccount_ownerUserId_status_idx" ON "WhatsAppAccount"("ownerUserId", "status");

-- CreateIndex
CREATE INDEX "WhatsAppAccount_providerPhoneNumberId_idx" ON "WhatsAppAccount"("providerPhoneNumberId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppSession_whatsappAccountId_key" ON "WhatsAppSession"("whatsappAccountId");

-- CreateIndex
CREATE INDEX "Contact_whatsappAccountId_displayName_idx" ON "Contact"("whatsappAccountId", "displayName");

-- CreateIndex
CREATE INDEX "Contact_phoneNumber_idx" ON "Contact"("phoneNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_whatsappAccountId_providerContactId_key" ON "Contact"("whatsappAccountId", "providerContactId");

-- CreateIndex
CREATE INDEX "Conversation_whatsappAccountId_lastMessageAt_idx" ON "Conversation"("whatsappAccountId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "Conversation_whatsappAccountId_isArchived_isPinned_idx" ON "Conversation"("whatsappAccountId", "isArchived", "isPinned");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_whatsappAccountId_providerConversationId_key" ON "Conversation"("whatsappAccountId", "providerConversationId");

-- CreateIndex
CREATE INDEX "Group_whatsappAccountId_name_idx" ON "Group"("whatsappAccountId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Group_whatsappAccountId_providerGroupId_key" ON "Group"("whatsappAccountId", "providerGroupId");

-- CreateIndex
CREATE INDEX "GroupMember_contactId_idx" ON "GroupMember"("contactId");

-- CreateIndex
CREATE INDEX "Message_conversationId_sentAt_id_idx" ON "Message"("conversationId", "sentAt", "id");

-- CreateIndex
CREATE INDEX "Message_whatsappAccountId_sentAt_idx" ON "Message"("whatsappAccountId", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "Message_whatsappAccountId_providerMessageId_key" ON "Message"("whatsappAccountId", "providerMessageId");

-- CreateIndex
CREATE INDEX "MessageAttachment_messageId_idx" ON "MessageAttachment"("messageId");

-- CreateIndex
CREATE INDEX "MessageAttachment_providerMediaId_idx" ON "MessageAttachment"("providerMediaId");

-- CreateIndex
CREATE INDEX "MessageDeliveryStatus_messageId_occurredAt_idx" ON "MessageDeliveryStatus"("messageId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "MessageDeliveryStatus_messageId_state_recipientId_key" ON "MessageDeliveryStatus"("messageId", "state", "recipientId");

-- CreateIndex
CREATE INDEX "SynchronizationLog_whatsappAccountId_startedAt_idx" ON "SynchronizationLog"("whatsappAccountId", "startedAt");

-- CreateIndex
CREATE INDEX "SynchronizationLog_state_startedAt_idx" ON "SynchronizationLog"("state", "startedAt");

-- CreateIndex
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_targetType_targetId_idx" ON "AuditLog"("targetType", "targetId");

-- AddForeignKey
ALTER TABLE "ApplicationSession" ADD CONSTRAINT "ApplicationSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignupAttempt" ADD CONSTRAINT "SignupAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppAccount" ADD CONSTRAINT "WhatsAppAccount_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppSession" ADD CONSTRAINT "WhatsAppSession_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Group" ADD CONSTRAINT "Group_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_senderContactId_fkey" FOREIGN KEY ("senderContactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageAttachment" ADD CONSTRAINT "MessageAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageDeliveryStatus" ADD CONSTRAINT "MessageDeliveryStatus_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SynchronizationLog" ADD CONSTRAINT "SynchronizationLog_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
