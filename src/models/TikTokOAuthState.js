const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  state: { type: String, required: true, unique: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  usedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.TikTokOAuthState || mongoose.model("TikTokOAuthState", schema);
