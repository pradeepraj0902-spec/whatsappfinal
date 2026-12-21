import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadEnv } from "../config/env.js";
import "../config/load-env.js";
import { META_WEBHOOK_QUEUE } from "../queues/meta-webhooks.js";
import { processMetaWebhook } from "../webhooks/process-meta-webhook.js";
import { prisma } from "../db.js";

const config = loadEnv();
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
let lastErrorAt = 0;
connection.on("error", (error: NodeJS.ErrnoException) => {
  if (Date.now() - lastErrorAt < 30_000) return;
  lastErrorAt = Date.now();
  console.error("Redis webhook worker unavailable", { code: error.code ?? error.name });
});
const worker = new Worker(
  META_WEBHOOK_QUEUE,
  async (job) => {
    await processMetaWebhook(job.data);
  },
  { connection, concurrency: 5 }
);

worker.on("failed", (job, error) => {
  console.error("Meta webhook processing failed", {
    jobId: job?.id,
    attemptsMade: job?.attemptsMade,
    errorType: error.name
  });
});

async function shutdown() {
  await worker.close();
  await prisma.$disconnect();
}

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });
