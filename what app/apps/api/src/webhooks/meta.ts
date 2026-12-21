import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { Request, Response } from "express";
import { z } from "zod";
import { createMetaWebhookQueue } from "../queues/meta-webhooks.js";
import { withTimeout } from "../queues/with-timeout.js";
import type { AppConfig } from "../types.js";

const webhookEnvelopeSchema = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({
    id: z.string(),
    changes: z.array(z.object({
      field: z.string(),
      value: z.record(z.string(), z.unknown())
    }))
  })).min(1)
});

export function isValidSignature(rawBody: Buffer, signature: string | undefined, appSecret: string): boolean {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const provided = Buffer.from(signature.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function equalText(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export function createMetaWebhookRouter(config: AppConfig) {
  const router = Router();
  const { queue, close, isReady } = createMetaWebhookQueue(config.redisUrl);

  router.get("/", (request: Request, response: Response) => {
    const mode = request.query["hub.mode"];
    const token = request.query["hub.verify_token"];
    const challenge = request.query["hub.challenge"];
    if (
      mode !== "subscribe" ||
      typeof token !== "string" ||
      typeof challenge !== "string" ||
      !config.metaWebhookVerifyToken ||
      !equalText(token, config.metaWebhookVerifyToken)
    ) {
      response.sendStatus(403);
      return;
    }
    response.status(200).type("text/plain").send(challenge);
  });

  router.post(
    "/",
    async (request: Request, response: Response) => {
      const rawBody = request.body;
      if (!Buffer.isBuffer(rawBody) || !config.metaAppSecret) {
        response.status(400).json({ error: { code: "INVALID_WEBHOOK", message: "Invalid webhook request." } });
        return;
      }
      if (!isValidSignature(rawBody, request.get("x-hub-signature-256"), config.metaAppSecret)) {
        response.status(401).json({ error: { code: "INVALID_SIGNATURE", message: "Webhook signature validation failed." } });
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        response.status(400).json({ error: { code: "INVALID_WEBHOOK", message: "Webhook body is not valid JSON." } });
        return;
      }
      const parsed = webhookEnvelopeSchema.safeParse(payload);
      if (!parsed.success) {
        response.status(400).json({ error: { code: "INVALID_WEBHOOK", message: "Webhook payload is not supported." } });
        return;
      }

      const jobId = createHash("sha256").update(rawBody).digest("hex");
      try {
        await withTimeout(
          queue.add("process-meta-webhook", parsed.data, { jobId }),
          3000,
          "Webhook queue timed out."
        );
      } catch {
        response.status(503).json({
          error: { code: "WEBHOOK_QUEUE_UNAVAILABLE", message: "Webhook processing is temporarily unavailable." }
        });
        return;
      }
      response.sendStatus(200);
    }
  );

  return { router, close, isReady };
}
