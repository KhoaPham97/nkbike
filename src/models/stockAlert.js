const mongoose = require("mongoose");

const stockAlertConfigSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  variantCode: { type: String, default: "PRODUCT", trim: true },
  threshold: { type: Number, required: true, min: 0 },
  enabled: { type: Boolean, default: true },
  belowThreshold: { type: Boolean, default: false },
  lastCheckedQty: { type: Number, default: 0 },
  lastTriggeredAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

stockAlertConfigSchema.index({ productId: 1, variantCode: 1 }, { unique: true });

const stockAlertEventSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  productTitle: { type: String, default: "" },
  productCode: { type: String, default: "" },
  productType: { type: String, default: "" },
  variantCode: { type: String, default: "PRODUCT" },
  variantName: { type: String, default: "" },
  availableQty: { type: Number, required: true },
  threshold: { type: Number, required: true },
  message: { type: String, required: true },
  deliveryStatus: { type: String, enum: ["pending_setup", "sent", "failed"], default: "pending_setup", index: true },
  deliveryError: { type: String, default: "Zalo OA chưa được cấu hình" },
}, { timestamps: true, versionKey: false });

const StockAlertConfig = mongoose.models.StockAlertConfig || mongoose.model("StockAlertConfig", stockAlertConfigSchema);
const StockAlertEvent = mongoose.models.StockAlertEvent || mongoose.model("StockAlertEvent", stockAlertEventSchema);

module.exports = { StockAlertConfig, StockAlertEvent };
