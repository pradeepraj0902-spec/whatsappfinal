ALTER TABLE "MessageAttachment"
ADD COLUMN "encryptedProviderMessage" BYTEA,
ADD COLUMN "providerMessageNonce" BYTEA,
ADD COLUMN "providerMessageAuthTag" BYTEA;
