ALTER TABLE "WhatsAppAccount" ADD COLUMN "personalJid" TEXT;

CREATE UNIQUE INDEX "WhatsAppAccount_personalJid_key" ON "WhatsAppAccount"("personalJid");
