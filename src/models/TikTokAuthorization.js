const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  openId: { type: String, required: true, unique: true, index: true },
  accessToken: { type: String, required: true, select: false },
  refreshToken: { type: String, required: true, select: false },
  accessTokenExpiresAt: Date,
  refreshTokenExpiresAt: Date,
  grantedScopes: { type: [String], default: [] },
  sellerName: { type: String, default: "" },
  userType: { type: Number, default: 0 },
  status: { type: String, enum: ["connected", "disconnected", "error"], default: "connected" },
  lastConnectedAt: Date,
  lastRefreshedAt: Date,
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.TikTokAuthorization || mongoose.model("TikTokAuthorization", schema);
