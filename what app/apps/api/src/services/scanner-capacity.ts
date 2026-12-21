import type { Prisma } from "../generated/prisma/client.js";

export function getAvailableScannerSlots(capacity: number, reserved: number): number {
  return Math.max(0, capacity - reserved);
}

export function canReserveScannerSlots(capacity: number, reserved: number, requested: number): boolean {
  return Number.isInteger(capacity) &&
    Number.isInteger(reserved) &&
    Number.isInteger(requested) &&
    capacity >= 0 &&
    reserved >= 0 &&
    requested >= 0 &&
    reserved + requested <= capacity;
}

export function getInitialUserScannerAllocation(capacity: number, reserved: number): number {
  return canReserveScannerSlots(capacity, reserved, 1) ? 1 : 0;
}

export class ScannerLimitError extends Error {
  constructor() {
    super("No scanner slot is currently available. Contact your Admin or wait for a slot to be released.");
    this.name = "ScannerLimitError";
  }
}

export type ScannerReleaseResult = {
  released: boolean;
  activeAccountsPreventRelease: boolean;
  scannerLimit: number;
  reassignedUserIds: string[];
};

export async function reserveInitialUserScannerSlot(
  transaction: Prisma.TransactionClient,
  adminId: string
): Promise<number> {
  await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
  const admin = await transaction.user.findFirst({
    where: { id: adminId, role: "ADMIN" },
    select: { scannerCapacity: true }
  });
  if (!admin) throw new Error("The owning Admin account was not found.");

  const assigned = await transaction.user.aggregate({
    where: { adminId, role: "USER" },
    _sum: { scannerLimit: true }
  });
  return getInitialUserScannerAllocation(admin.scannerCapacity, assigned._sum.scannerLimit ?? 0);
}

export async function allocatePendingUserScannerSlots(
  transaction: Prisma.TransactionClient,
  adminId: string,
  actorUserId: string,
  reason: "capacity_increased" | "slot_released" | "user_created" | "user_activated"
): Promise<string[]> {
  await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
  const admin = await transaction.user.findFirst({
    where: { id: adminId, role: "ADMIN" },
    select: { scannerCapacity: true }
  });
  if (!admin) return [];

  const assigned = await transaction.user.aggregate({
    where: { adminId, role: "USER" },
    _sum: { scannerLimit: true }
  });
  const available = getAvailableScannerSlots(admin.scannerCapacity, assigned._sum.scannerLimit ?? 0);
  if (available === 0) return [];

  const pendingUsers = await transaction.user.findMany({
    where: { adminId, role: "USER", isActive: true, scannerLimit: 0 },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: available,
    select: { id: true }
  });
  if (pendingUsers.length === 0) return [];

  const userIds = pendingUsers.map((pendingUser) => pendingUser.id);
  const updated = await transaction.user.updateMany({
    where: { id: { in: userIds }, adminId, role: "USER", scannerLimit: 0, isActive: true },
    data: { scannerLimit: 1 }
  });
  if (updated.count !== userIds.length) {
    throw new Error("Pending scanner allocations changed during assignment.");
  }

  await transaction.auditLog.createMany({
    data: userIds.map((userId) => ({
      userId: actorUserId,
      action: "scanner.slot_assigned",
      targetType: "User",
      targetId: userId,
      metadata: { reason }
    }))
  });
  return userIds;
}

export async function releaseUserScannerSlot(
  transaction: Prisma.TransactionClient,
  userId: string,
  actorUserId: string,
  reason: "account_disconnected" | "admin_revoked",
  excludingAccountId?: string
): Promise<ScannerReleaseResult> {
  const initialUser = await transaction.user.findUnique({
    where: { id: userId },
    select: { adminId: true }
  });
  if (!initialUser?.adminId) {
    return { released: false, activeAccountsPreventRelease: false, scannerLimit: 0, reassignedUserIds: [] };
  }

  await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${initialUser.adminId} FOR UPDATE`;
  await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  const user = await transaction.user.findFirst({
    where: { id: userId, adminId: initialUser.adminId, role: "USER" },
    select: { scannerLimit: true }
  });
  if (!user || user.scannerLimit === 0) {
    const reassignedUserIds = await allocatePendingUserScannerSlots(
      transaction,
      initialUser.adminId,
      actorUserId,
      "slot_released"
    );
    return {
      released: false,
      activeAccountsPreventRelease: false,
      scannerLimit: user?.scannerLimit ?? 0,
      reassignedUserIds
    };
  }

  const activeAccounts = await transaction.whatsAppAccount.count({
    where: {
      ownerUserId: userId,
      status: { in: ["CONNECTING", "CONNECTED", "SESSION_EXPIRED", "ERROR"] },
      ...(excludingAccountId ? { id: { not: excludingAccountId } } : {})
    }
  });
  if (user.scannerLimit - 1 < activeAccounts) {
    return {
      released: false,
      activeAccountsPreventRelease: true,
      scannerLimit: user.scannerLimit,
      reassignedUserIds: []
    };
  }

  await transaction.user.update({
    where: { id: userId },
    data: { scannerLimit: { decrement: 1 } }
  });
  await transaction.auditLog.create({
    data: {
      userId: actorUserId,
      action: "scanner.slot_released",
      targetType: "User",
      targetId: userId,
      metadata: { reason }
    }
  });

  const reassignedUserIds = await allocatePendingUserScannerSlots(
    transaction,
    initialUser.adminId,
    actorUserId,
    "slot_released"
  );
  return {
    released: true,
    activeAccountsPreventRelease: false,
    scannerLimit: user.scannerLimit - 1,
    reassignedUserIds
  };
}

export async function assertScannerCapacity(
  transaction: Prisma.TransactionClient,
  userId: string,
  excludingAccountId?: string
): Promise<void> {
  const initialUser = await transaction.user.findUnique({
    where: { id: userId },
    select: { adminId: true }
  });
  if (initialUser?.adminId) {
    await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${initialUser.adminId} FOR UPDATE`;
  }
  await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  const user = await transaction.user.findUnique({
    where: { id: userId },
    select: { role: true, isActive: true, scannerLimit: true, adminId: true }
  });
  if (!user || user.role !== "USER" || !user.isActive) {
    throw new Error("Only an active User can reserve a WhatsApp scanner.");
  }

  const used = await transaction.whatsAppAccount.count({
    where: {
      ownerUserId: userId,
      status: { in: ["CONNECTING", "CONNECTED", "SESSION_EXPIRED", "ERROR"] },
      ...(excludingAccountId ? { id: { not: excludingAccountId } } : {})
    }
  });
  if (used >= user.scannerLimit) throw new ScannerLimitError();
}
