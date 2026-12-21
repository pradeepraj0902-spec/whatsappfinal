CREATE TABLE "SystemScannerCapacity" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "totalSlots" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SystemScannerCapacity_pkey" PRIMARY KEY ("id")
);

INSERT INTO "SystemScannerCapacity" ("id", "totalSlots", "updatedAt")
SELECT
  'global',
  COALESCE(SUM("scannerLimit"), 0)::INTEGER,
  CURRENT_TIMESTAMP
FROM "User"
WHERE "role" = 'ADMIN';
