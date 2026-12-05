const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  source: { type: String, enum: ["website", "shopee", "tiktok", "other"], required: true },
  sourceId: { type: String, required: true, trim: true },
  profileType: { type: String, enum: ["individual", "company", "unassigned"], default: "unassigned", index: true },
  occurredAt: { type: Date, required: true, index: true },
  orderCode: { type: String, default: "" },
  customerLabel: { type: String, default: "" },
  grossRevenue: { type: Number, default: 0, min: 0 },
  refundAmount: { type: Number, default: 0, min: 0 },
  platformWithheldVat: { type: Number, default: 0, min: 0 },
  platformWithheldPit: { type: Number, default: 0, min: 0 },
  platformFees: { type: Number, default: 0, min: 0 },
  otherExpenses: { type: Number, default: 0, min: 0 },
  currency: { type: String, default: "VND" },
  status: { type: String, enum: ["needs_review", "reconciled", "excluded"], default: "needs_review", index: true },
  notes: { type: String, default: "" },
  sourceSnapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
  syncedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

schema.index({ source: 1, sourceId: 1 }, { unique: true });
schema.index({ profileType: 1, occurredAt: -1 });
module.exports = mongoose.models.TaxEntry || mongoose.model("TaxEntry", schema);
