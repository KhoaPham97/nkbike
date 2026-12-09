const cron = require("node-cron");
const { isBackgroundJobsEnabled } = require("../utils/backgroundJobs");
const { reconcileInventoryReservations } = require("../services/inventoryReservationReconciliationService");

let scheduledTask = null;
let isRunning = false;

async function runInventoryReservationReconciliation() {
  if (isRunning) {
    return { success: false, skipped: true, message: "Đối soát hàng giữ đang chạy." };
  }

  isRunning = true;
  try {
    const result = await reconcileInventoryReservations({ apply: true });
    console.log("[Inventory Reservation Reconciliation]", JSON.stringify(result.summary));
    return result;
  } catch (error) {
    console.error("[Inventory Reservation Reconciliation] Failed:", error);
    return { success: false, error: error.message || String(error) };
  } finally {
    isRunning = false;
  }
}

function startInventoryReservationReconciliationJob() {
  if (!isBackgroundJobsEnabled()) {
    if (scheduledTask) {
      scheduledTask.stop();
      scheduledTask = null;
    }
    console.log("[Inventory Reservation Reconciliation] Background jobs disabled; skipped.");
    return { success: true, enabled: false, skipped: true };
  }

  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }

  // Run daily after Shopee and stock sync activity has quieted down.
  scheduledTask = cron.schedule(
    "17 3 * * *",
    async () => {
      console.log("[Inventory Reservation Reconciliation] Daily run started.");
      await runInventoryReservationReconciliation();
    },
    { timezone: "Asia/Ho_Chi_Minh" },
  );

  console.log("[Inventory Reservation Reconciliation] Scheduled daily at 03:17.");
  return { success: true, enabled: true, cronExpression: "17 3 * * *" };
}

function stopInventoryReservationReconciliationJob() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
  return { success: true };
}

module.exports = {
  startInventoryReservationReconciliationJob,
  stopInventoryReservationReconciliationJob,
  runInventoryReservationReconciliation,
};
