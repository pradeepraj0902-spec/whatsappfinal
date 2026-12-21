ALTER TABLE "User"
ADD COLUMN "scannerCapacity" INTEGER NOT NULL DEFAULT 0;

UPDATE "User"
SET "scannerCapacity" = "scannerLimit"
WHERE "role" = 'ADMIN';
