const mongoose = require("mongoose");

const zaloMiniAppWebhookEventSchema = new mongoose.Schema(
  {
    eventKey: { type: String, required: true, unique: true, index: true },
    appId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    event: { type: String, required: true },
    eventTimestamp: { type: Number, default: null },
    receivedAt: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: ["pending_identity_match", "pending_data_erasure", "processed", "ignored"],
      default: "pending_identity_match",
      index: true,
    },
    processingNote: { type: String, default: "" },
  },
  { versionKey: false },
);

module.exports =
  mongoose.models.ZaloMiniAppWebhookEvent ||
  mongoose.model("ZaloMiniAppWebhookEvent", zaloMiniAppWebhookEventSchema);
