CREATE TYPE "HtmlTemplateStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

CREATE TABLE "HtmlTemplate" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "createdById" TEXT,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "category" VARCHAR(60) NOT NULL DEFAULT 'General',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "htmlContent" TEXT NOT NULL,
    "sourceFileName" VARCHAR(255),
    "status" "HtmlTemplateStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HtmlTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "HtmlTemplate_adminId_name_key" ON "HtmlTemplate"("adminId", "name");
CREATE INDEX "HtmlTemplate_adminId_status_category_updatedAt_idx" ON "HtmlTemplate"("adminId", "status", "category", "updatedAt");
CREATE INDEX "HtmlTemplate_createdById_idx" ON "HtmlTemplate"("createdById");

ALTER TABLE "HtmlTemplate"
ADD CONSTRAINT "HtmlTemplate_adminId_fkey"
FOREIGN KEY ("adminId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "HtmlTemplate"
ADD CONSTRAINT "HtmlTemplate_createdById_fkey"
FOREIGN KEY ("createdById") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
