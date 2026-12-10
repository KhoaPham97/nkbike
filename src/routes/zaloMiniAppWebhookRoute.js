const express = require("express");
const crypto = require("crypto");
const ZaloMiniAppWebhookEvent = require("../models/zaloMiniAppWebhookEvent");

const router = express.Router();

const safeEqual = (left, right) => {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Zalo Mini App Open API signature:
// SHA256(concatenated values of alphabetically sorted payload fields + API Key).
const generateZaloSignature = (payload, apiKey) => {
  const content = Object.keys(payload)
    .sort()
    .map((key) => {
      const value = payload[key];
      return value !== null && typeof value === "object"
        ? JSON.stringify(value)
        : String(value ?? "");
    })
    .join("");

  return crypto.createHash("sha256").update(content + apiKey, "utf8").digest("hex");
};

router.post("/webhook", async (req, res) => {
  try {
    const apiKey = process.env.ZALO_MINI_APP_API_KEY;
    const expectedAppId = process.env.ZALO_MINI_APP_ID || "3738138364586079629";

    if (!apiKey) {
      console.error("[Zalo Mini App Webhook] Missing ZALO_MINI_APP_API_KEY");
      return res.status(503).json({
        success: false,
        message: "Webhook chưa được cấu hình API Key",
      });
    }

    const payload = req.body;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return res.status(400).json({ success: false, message: "Payload không hợp lệ" });
    }

    const signature = req.get("X-ZEvent-Signature");
    const expectedSignature = generateZaloSignature(payload, apiKey);
    if (!signature || !safeEqual(signature.toLowerCase(), expectedSignature)) {
      return res.status(401).json({ success: false, message: "Chữ ký webhook không hợp lệ" });
    }

    const { event, appId, userId, timestamp } = payload;
    if (!event || !appId || !userId) {
      return res.status(400).json({
        success: false,
        message: "Thiếu event, appId hoặc userId",
      });
    }

    if (String(appId) !== String(expectedAppId)) {
      return res.status(200).json({ success: true, ignored: true });
    }

    if (event !== "user.revoke.consent") {
      return res.status(200).json({ success: true, ignored: true });
    }

    const eventKey = crypto
      .createHash("sha256")
      .update([appId, userId, event, timestamp ?? ""].join(":"))
      .digest("hex");

    try {
      await ZaloMiniAppWebhookEvent.create({
        eventKey,
        appId: String(appId),
        userId: String(userId),
        event: String(event),
        eventTimestamp: Number.isFinite(Number(timestamp)) ? Number(timestamp) : null,
        status: "pending_identity_match",
        processingNote:
          "Đã xác minh chữ ký. Chờ liên kết Zalo userId với hồ sơ khách hàng trước khi xóa dữ liệu.",
      });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(200).json({ success: true, duplicate: true });
      }
      throw error;
    }

    console.info("[Zalo Mini App Webhook] Revocation recorded", {
      appId: String(appId),
      event,
      eventKey,
    });

    return res.status(200).json({
      success: true,
      received: true,
      action: "pending_identity_match",
    });
  } catch (error) {
    console.error("[Zalo Mini App Webhook] Processing failed:", error);
    return res.status(500).json({ success: false, message: "Không thể xử lý webhook" });
  }
});

module.exports = router;
