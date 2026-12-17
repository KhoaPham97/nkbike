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
  // All Render/Node background schedulers are intentionally disabled.
  // Cloudflare Worker is the sole owner of scheduled jobs.
  console.log("[BACKGROUND JOBS] Disabled on Render. Cloudflare Worker owns all schedules.");
});
