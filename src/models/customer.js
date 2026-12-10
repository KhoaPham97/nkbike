const mongoose = require("mongoose");

const customerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: "", trim: true },
    address: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true, lowercase: true },

    // Stored only after Zalo token verification and customer JWT authentication.
    zaloMiniAppUserId: { type: String, default: undefined, select: false },
    zaloConsentRevokedAt: { type: Date, default: null },
    zaloDataErasureStatus: {
      type: String,
      enum: ["not_requested", "pending_review", "completed"],
      default: "not_requested",
      index: true,
    },

    username: { type: String, unique: true, trim: true, lowercase: true },
    password: { type: String, required: true, select: false },
    status: { type: String, enum: ["pending", "active", "blocked"], default: "pending", index: true },
    totalOrders: { type: Number, default: 0 },
    totalSpent: { type: Number, default: 0 },
    debt: { type: Number, default: 0 },
    note: { type: String, default: "" },
    lastLoginAt: { type: Date, default: null },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

customerSchema.index({ phone: 1 });
customerSchema.index({ email: 1 });
customerSchema.index({ created_at: -1 });
customerSchema.index(
  { zaloMiniAppUserId: 1 },
  { unique: true, sparse: true, name: "uniq_customer_zalo_miniapp_user" },
);

const Customer =
  mongoose.models.customers || mongoose.model("customers", customerSchema);

module.exports = Customer;
