import type { Response } from "express";

export type ScannerAllocationEvent = {
  action: "assigned" | "released";
  scannerLimit: number;
  message: string;
};

const listeners = new Map<string, Set<Response>>();

export function subscribeScannerAllocation(userId: string, response: Response): () => void {
  const userListeners = listeners.get(userId) ?? new Set<Response>();
  userListeners.add(response);
  listeners.set(userId, userListeners);

  return () => {
    userListeners.delete(response);
    if (userListeners.size === 0) listeners.delete(userId);
  };
}

export function publishScannerAllocation(userId: string, event: ScannerAllocationEvent): void {
  const userListeners = listeners.get(userId);
  if (!userListeners) return;
  const payload = `event: scanner-allocation\ndata: ${JSON.stringify(event)}\n\n`;
  for (const response of userListeners) {
    if (!response.writableEnded) response.write(payload);
  }
}
