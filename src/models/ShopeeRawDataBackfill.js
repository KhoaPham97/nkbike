const mongoose = require("mongoose");

const shopeeRawDataBackfillSchema = new mongoose.Schema({
  shopId: { type: String, required: true, unique: true, index: true },
  status: { type: String, enum: ["idle", "running", "completed", "error"], default: "idle", index: true },
  fromTime: { type: Number, required: true },
  toTime: { type: Number, required: true },
  windowFrom: { type: Number, required: true },
  windowTo: { type: Number, required: true },
  cursor: { type: String, default: "" },
  processingAt: { type: Date, default: null },
  totalPages: { type: Number, default: 0 },
  scannedOrders: { type: Number, default: 0 },
  updatedOrders: { type: Number, default: 0 },
  createdOrders: { type: Number, default: 0 },
  missingDetails: { type: Number, default: 0 },
  lastError: { type: String, default: "" },
  startedAt: Date,
  completedAt: Date,
  lastRunAt: Date,
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.ShopeeRawDataBackfill ||
  mongoose.model("ShopeeRawDataBackfill", shopeeRawDataBackfillSchema);
