-- AlterEnum
ALTER TYPE "AccountType" ADD VALUE 'PERSONAL_WHATSAPP_UNOFFICIAL';

-- CreateTable
CREATE TABLE "PersonalWhatsAppSession" (
    "whatsappAccountId" TEXT NOT NULL,
    "encryptedCreds" BYTEA NOT NULL,
    "nonce" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonalWhatsAppSession_pkey" PRIMARY KEY ("whatsappAccountId")
);

-- CreateTable
CREATE TABLE "PersonalWhatsAppSignalKey" (
    "whatsappAccountId" TEXT NOT NULL,
    "keyType" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "encryptedValue" BYTEA NOT NULL,
    "nonce" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonalWhatsAppSignalKey_pkey" PRIMARY KEY ("whatsappAccountId","keyType","keyId")
);

-- CreateIndex
CREATE INDEX "PersonalWhatsAppSignalKey_whatsappAccountId_keyType_idx" ON "PersonalWhatsAppSignalKey"("whatsappAccountId", "keyType");

-- AddForeignKey
ALTER TABLE "PersonalWhatsAppSession" ADD CONSTRAINT "PersonalWhatsAppSession_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonalWhatsAppSignalKey" ADD CONSTRAINT "PersonalWhatsAppSignalKey_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "PersonalWhatsAppSession"("whatsappAccountId") ON DELETE CASCADE ON UPDATE CASCADE;
