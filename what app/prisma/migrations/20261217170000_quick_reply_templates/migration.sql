CREATE TABLE "QuickReplyTemplate" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "body" VARCHAR(4096) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuickReplyTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "QuickReplyTemplate_adminId_name_key" ON "QuickReplyTemplate"("adminId", "name");
CREATE INDEX "QuickReplyTemplate_adminId_createdAt_idx" ON "QuickReplyTemplate"("adminId", "createdAt");

ALTER TABLE "QuickReplyTemplate"
ADD CONSTRAINT "QuickReplyTemplate_adminId_fkey"
FOREIGN KEY ("adminId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
