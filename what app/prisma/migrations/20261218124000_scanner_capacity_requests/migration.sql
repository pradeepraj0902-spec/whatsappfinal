CREATE TABLE "ScannerCapacityRequest" (
  "id" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "requestedCapacity" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "reviewedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "reviewedAt" TIMESTAMP(3),
  CONSTRAINT "ScannerCapacityRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ScannerCapacityRequest_adminId_status_createdAt_idx"
  ON "ScannerCapacityRequest"("adminId", "status", "createdAt");
CREATE INDEX "ScannerCapacityRequest_status_createdAt_idx"
  ON "ScannerCapacityRequest"("status", "createdAt");

ALTER TABLE "ScannerCapacityRequest"
  ADD CONSTRAINT "ScannerCapacityRequest_adminId_fkey"
  FOREIGN KEY ("adminId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScannerCapacityRequest"
  ADD CONSTRAINT "ScannerCapacityRequest_reviewedById_fkey"
  FOREIGN KEY ("reviewedById") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
