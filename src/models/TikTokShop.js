const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  shopId: { type: String, required: true },
  shopCipher: { type: String, required: true },
  shopName: { type: String, default: "" },
  region: { type: String, default: "VN" },
  currency: { type: String, default: "VND" },
  authorizationId: { type: mongoose.Schema.Types.ObjectId, ref: "TikTokAuthorization", required: true },
  status: { type: String, enum: ["connected", "disconnected", "error"], default: "connected", index: true },
  lastConnectedAt: Date,
  lastOrderSyncAt: Date,
  lastProductSyncAt: Date,
  lastStockSyncAt: Date,
  lastError: { type: String, default: "" },
}, { timestamps: true, versionKey: false });

schema.index({ shopId: 1 }, { unique: true });
schema.index({ authorizationId: 1, status: 1 });

module.exports = mongoose.models.TikTokShop || mongoose.model("TikTokShop", schema);
