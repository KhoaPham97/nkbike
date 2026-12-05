const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  profileType: { type: String, enum: ["individual", "company"], required: true, unique: true },
  displayName: { type: String, required: true },
  taxCode: { type: String, default: "" },
  legalName: { type: String, default: "" },
  address: { type: String, default: "" },
  taxMethod: { type: String, enum: ["unconfigured", "individual_revenue", "individual_profit", "corporate"], default: "unconfigured" },
  vatRatePercent: { type: Number, default: null, min: 0, max: 100 },
  pitRatePercent: { type: Number, default: null, min: 0, max: 100 },
  citRatePercent: { type: Number, default: null, min: 0, max: 100 },
  annualThreshold: { type: Number, default: null, min: 0 },
  isConfigured: { type: Boolean, default: false },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.TaxProfile || mongoose.model("TaxProfile", schema);
