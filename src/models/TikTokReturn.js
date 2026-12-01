const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  shopId: { type: String, required: true, index: true },
  returnId: { type: String, required: true },
  orderId: { type: String, default: "", index: true },
  returnType: { type: String, default: "" },
  returnStatus: { type: String, default: "", index: true },
  refundAmount: { type: Number, default: 0 },
  currency: { type: String, default: "VND" },
  rawData: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastSyncedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

schema.index({ shopId: 1, returnId: 1 }, { unique: true });
module.exports = mongoose.models.TikTokReturn || mongoose.model("TikTokReturn", schema);
