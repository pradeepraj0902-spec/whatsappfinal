ALTER TABLE "Message"
ADD COLUMN "clientRequestId" TEXT;

CREATE UNIQUE INDEX "Message_whatsappAccountId_clientRequestId_key"
ON "Message"("whatsappAccountId", "clientRequestId");
