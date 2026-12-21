UPDATE "User" AS account_owner
SET "scannerLimit" = (
  SELECT COUNT(*)::INTEGER
  FROM "WhatsAppAccount" AS whatsapp_account
  WHERE whatsapp_account."ownerUserId" = account_owner."id"
    AND whatsapp_account."status" IN ('CONNECTING', 'CONNECTED', 'SESSION_EXPIRED', 'ERROR')
)
WHERE account_owner."role" = 'USER';
