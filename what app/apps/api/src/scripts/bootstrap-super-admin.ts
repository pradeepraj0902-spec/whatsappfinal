import "../config/load-env.js";
import { loadEnv } from "../config/env.js";
import { hashPassword } from "../auth/password.js";
import { prisma } from "../db.js";

async function bootstrapSuperAdmin() {
  const env = loadEnv();
  if (!env.SUPER_ADMIN_EMAIL || !env.SUPER_ADMIN_PASSWORD) {
    throw new Error("Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in the environment before bootstrapping.");
  }

  const existingSuperAdmin = await prisma.user.findFirst({
    where: { role: "SUPER_ADMIN" },
    select: { id: true }
  });
  if (existingSuperAdmin) {
    console.info("Super Admin bootstrap skipped: a Super Admin already exists.");
    return;
  }

  const existingAccount = await prisma.user.findUnique({
    where: { email: env.SUPER_ADMIN_EMAIL.toLowerCase() },
    select: { role: true }
  });
  if (existingAccount) {
    throw new Error("The configured Super Admin email already belongs to a non-Super-Admin account.");
  }

  await prisma.user.create({
    data: {
      email: env.SUPER_ADMIN_EMAIL.toLowerCase(),
      passwordHash: await hashPassword(env.SUPER_ADMIN_PASSWORD),
      role: "SUPER_ADMIN",
      isActive: true
    }
  });
  console.info("Initial Super Admin account created.");
}

try {
  await bootstrapSuperAdmin();
} finally {
  await prisma.$disconnect();
}
