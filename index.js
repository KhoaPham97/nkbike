const app = require("./app");
const express = require("express");
const http = require("http");

const { Server } = require("socket.io");

const chatRoutes = require("./src/routes/chatRoute");

const setupChatSocket = require("./src/socket/chatSocket");
const setupStockNotificationSocket = require("./src/socket/stockNotificationSocket");
const setupOrderNotificationSocket = require("./src/socket/orderNotificationSocket");
const setupShopeeOrderSocket = require("./src/socket/shopeeOrderSocket");
const setupShopeeReviewSocket = require("./src/socket/shopeeReviewSocket");

const mongoose = require("./src/db/mongoose");
const { isBackgroundJobsEnabled } = require("./src/utils/backgroundJobs");
const { startShopeeOrderSyncJob } = require("./src/jobs/shopeeOrderSyncJob");
const { startShopeeAutoStockJob } = require("./src/jobs/shopeeAutoStockJob");
const { startShopeeAutoReviewJob } = require("./src/jobs/shopeeAutoReviewJob");
const { startShopeeReviewSyncJob } = require("./src/jobs/shopeeReviewSyncJob");
const { startShopeeStockSyncJob } = require("./src/jobs/shopeeStockSyncJob");
const { startShopeeDocumentJob } = require("./src/jobs/shopeeDocumentJob");
const { startLowStockAlertJob } = require("./src/jobs/lowStockAlertJob");
const { startInventoryReservationReconciliationJob } = require("./src/jobs/inventoryReservationReconciliationJob");

const server = http.createServer(app);

const socketAllowedOrigins = [
  "https://nk-admin.phamdangkhoa0403.workers.dev",
  "https://nk-admin.onrender.com",
  "http://localhost:3000",
  "http://localhost:2999",
  "http://localhost:5173",
];

const io = new Server(server, {
  cors: {
    origin: socketAllowedOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
  },
});

app.set("io", io);

// CORS is configured centrally in app.js before all API routes.
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/api/chat", chatRoutes);

setupChatSocket(io);
setupStockNotificationSocket(io);
setupOrderNotificationSocket(io);
setupShopeeOrderSocket(io);
setupShopeeReviewSocket(io);

app.get("/", (req, res) => {
  res.send("Nhật Khang Bike API started...");
});

const PORT = process.env.PORT || 3001;

server.listen(PORT, () => {
  console.log(
    `Server has started successfully in ${process.env.NODE_ENV} mode at port ${PORT}`,
  );
  startRenderBackgroundJobs().catch((error) => {
    console.error("[BACKGROUND JOBS] Startup failed:", error);
  });
});

async function startRenderBackgroundJobs() {
  if (!isBackgroundJobsEnabled()) {
    console.log("[BACKGROUND JOBS] Disabled. Set ENABLE_BACKGROUND_JOBS=true on the primary Render service.");
    return;
  }

  // Wait until MongoDB is ready before initializing any scheduled task.
  await mongoose.connection.asPromise();

  const jobs = [
    ["Shopee Order Sync", () => startShopeeOrderSyncJob(io)],
    ["Shopee Auto Stock", () => startShopeeAutoStockJob()],
    ["Shopee Auto Review", () => startShopeeAutoReviewJob(io)],
    ["Shopee Review Sync", () => startShopeeReviewSyncJob()],
    ["Shopee Stock Sync", () => startShopeeStockSyncJob()],
    ["Shopee Documents", () => startShopeeDocumentJob()],
    ["Daily Low Stock Alert", () => startLowStockAlertJob()],
    ["Inventory Reservation Reconciliation", () => startInventoryReservationReconciliationJob()],
  ];

  for (const [name, start] of jobs) {
    try {
      const result = await start();
      console.log(`[BACKGROUND JOBS] ${name} initialized:`, result ?? "started");
    } catch (error) {
      console.error(`[BACKGROUND JOBS] ${name} failed to initialize:`, error);
    }
  }

  console.log("[BACKGROUND JOBS] Render scheduler initialization completed.");
}
