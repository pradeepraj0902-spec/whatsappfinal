import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { withTimeout } from "./with-timeout.js";

export const META_WEBHOOK_QUEUE = "meta-webhooks";

export function createMetaWebhookQueue(redisUrl: string) {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  let lastErrorAt = 0;
  connection.on("error", (error: NodeJS.ErrnoException) => {
    if (Date.now() - lastErrorAt < 30_000) return;
    lastErrorAt = Date.now();
    console.error("Redis webhook queue unavailable", { code: error.code ?? error.name });
  });
  const queue = new Queue(META_WEBHOOK_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 8,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: { age: 24 * 60 * 60, count: 10_000 },
      removeOnFail: { age: 7 * 24 * 60 * 60 }
    }
  });
  return {
    queue,
    isReady: async () => {
      try {
        await withTimeout(queue.waitUntilReady(), 2000, "Redis connection timed out.");
        return true;
      } catch {
        return false;
      }
    },
    close: async () => { await queue.close(); }
  };
}
