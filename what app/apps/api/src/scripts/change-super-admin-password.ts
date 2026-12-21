import { hashPassword } from "../auth/password.js";
import { prisma } from "../db.js";

const email = process.env.RESET_SUPER_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.RESET_SUPER_ADMIN_PASSWORD;

if (!email || !password || password.length < 12 || password.length > 128) {
  throw new Error("Provide a Super Admin email and a password between 12 and 128 characters.");
}

try {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (!user || user.role !== "SUPER_ADMIN") {
    throw new Error("The requested account is not a Super Admin.");
  }

  const passwordHash = await hashPassword(password);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
    prisma.applicationSession.deleteMany({ where: { userId: user.id } }),
    prisma.auditLog.create({
      data: { userId: user.id, action: "user.password_reset", targetType: "User", targetId: user.id }
    })
  ]);
  console.info("Super Admin password updated; existing sessions revoked.");
} finally {
  await prisma.$disconnect();
}
