ALTER TABLE "Message"
ADD COLUMN "providerRemoteJid" TEXT,
ADD COLUMN "providerRemoteJidAlt" TEXT,
ADD COLUMN "providerParticipantId" TEXT,
ADD COLUMN "providerParticipantAlt" TEXT;

CREATE TABLE "MessageReaction" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "senderKey" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageReaction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MessageReaction_messageId_senderKey_key"
ON "MessageReaction"("messageId", "senderKey");

CREATE INDEX "MessageReaction_messageId_emoji_idx"
ON "MessageReaction"("messageId", "emoji");

ALTER TABLE "MessageReaction"
ADD CONSTRAINT "MessageReaction_messageId_fkey"
FOREIGN KEY ("messageId") REFERENCES "Message"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
