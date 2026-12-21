import assert from "node:assert/strict";
import test from "node:test";
import {
  canReserveScannerSlots,
  getAvailableScannerSlots,
  getInitialUserScannerAllocation
} from "./scanner-capacity.js";

test("reports the remaining scanner pool after reservations", () => {
  assert.equal(getAvailableScannerSlots(500, 300), 200);
  assert.equal(getAvailableScannerSlots(200, 300), 0);
});

test("allows allocations through the pool limit and rejects over-allocation", () => {
  assert.equal(canReserveScannerSlots(500, 300, 200), true);
  assert.equal(canReserveScannerSlots(500, 300, 201), false);
  assert.equal(canReserveScannerSlots(500, 0, -1), false);
});

test("creates Users with one slot when available and queues them at zero otherwise", () => {
  assert.equal(getInitialUserScannerAllocation(1, 0), 1);
  assert.equal(getInitialUserScannerAllocation(500, 499), 1);
  assert.equal(getInitialUserScannerAllocation(0, 0), 0);
  assert.equal(getInitialUserScannerAllocation(500, 500), 0);
});
