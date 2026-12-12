const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  platform: { type: String, enum: ["shopee", "tiktok", "website"], required: true, index: true },
  orderId: { type: String, required: true, index: true },
  trackingNumber: { type: String, required: true, trim: true, index: true },
  shopId: { type: String, default: "" },
  orderCode: { type: String, default: "" },
  cloudinaryPublicId: { type: String, required: true, unique: true },
  durationSeconds: { type: Number, required: true, min: 1, max: 180 },
  bytes: { type: Number, required: true, min: 1, max: 104857600 },
  format: { type: String, default: "mp4" },
  recordedAt: { type: Date, default: Date.now },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  status: { type: String, enum: ["ready", "deleted"], default: "ready", index: true },
}, { timestamps: true, versionKey: false });

schema.index({ platform: 1, orderId: 1, createdAt: -1 });
schema.index({ trackingNumber: 1, createdAt: -1 });

module.exports = mongoose.models.PackagingVideo || mongoose.model("PackagingVideo", schema);
