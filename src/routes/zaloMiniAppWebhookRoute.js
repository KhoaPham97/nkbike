const express = require("express");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const Customer = require("../models/customer");
const ZaloMiniAppWebhookEvent = require("../models/zaloMiniAppWebhookEvent");

const router = express.Router();

const safeEqual = (left, right) => {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const generateZaloSignature = (payload, apiKey) => {
  const content = Object.keys(payload).sort().map((key) => {
    const value = payload[key];
    return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value ?? "");
  }).join("");
  return crypto.createHash("sha256").update(content + apiKey, "utf8").digest("hex");
};

const verifyZaloAccessToken = async (accessToken) => {
  if (!accessToken || typeof accessToken !== "string" || accessToken.length > 4096) {
    throw new Error("Invalid Zalo access token");
  }
  const url = new URL("https://graph.zalo.me/v2.0/me");
  url.searchParams.set("access_token", accessToken);
  url.searchParams.set("fields", "id");
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Zalo rejected access token");
  const data = await response.json();
  const userId = data && (data.id || data.user_id);
  if (data?.error || !userId) throw new Error("Zalo identity not returned");
  return String(userId);
};

// Link only to the customer authenticated by the existing customer-login JWT.
router.post("/identity/link", async (req, res) => {
  try {
    const header = String(req.get("Authorization") || "");
    const customerToken = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!customerToken || !process.env.JWT_SECRET) {
      return res.status(401).json({ success: false, message: "Cần đăng nhập tài khoản khách hàng" });
    }

    let claims;
    try {
      claims = jwt.verify(customerToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ success: false, message: "Phiên đăng nhập khách hàng không hợp lệ hoặc đã hết hạn" });
    }
    if (claims?.role !== "customer" || !claims?.customerId) {
      return res.status(403).json({ success: false, message: "Token không thuộc tài khoản khách hàng" });
    }

    const { accessToken, userId: clientUserId } = req.body || {};
    const verifiedUserId = await verifyZaloAccessToken(accessToken);
    if (clientUserId && String(clientUserId) !== verifiedUserId) {
      return res.status(401).json({ success: false, message: "Zalo user ID không khớp Access Token" });
    }

    const customer = await Customer.findById(claims.customerId).select("+zaloMiniAppUserId");
    if (!customer) return res.status(404).json({ success: false, message: "Không tìm thấy tài khoản khách hàng" });

    const existingOwner = await Customer.findOne({
      zaloMiniAppUserId: verifiedUserId,
      _id: { $ne: customer._id },
    }).select("_id");
    if (existingOwner) {
      return res.status(409).json({ success: false, message: "Tài khoản Zalo này đã liên kết với khách hàng khác" });
    }

    customer.zaloMiniAppUserId = verifiedUserId;
    customer.zaloConsentRevokedAt = null;
    customer.zaloDataErasureStatus = "not_requested";
    customer.updated_at = new Date();
    await customer.save();

    return res.status(200).json({ success: true, message: "Đã liên kết tài khoản Zalo với tài khoản khách hàng" });
  } catch (error) {
    console.error("[Zalo Mini App Identity] Link failed:", error.message);
    return res.status(401).json({ success: false, message: "Không thể xác minh tài khoản Zalo" });
  }
});

router.post("/webhook", async (req, res) => {
  try {
    const apiKey = process.env.ZALO_MINI_APP_API_KEY;
    const expectedAppId = process.env.ZALO_MINI_APP_ID || "3738138364586079629";
    if (!apiKey) {
      console.error("[Zalo Mini App Webhook] Missing ZALO_MINI_APP_API_KEY");
      return res.status(503).json({ success: false, message: "Webhook chưa được cấu hình API Key" });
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
      return res.status(400).json({ success: false, message: "Thiếu event, appId hoặc userId" });
    }
    if (String(appId) !== String(expectedAppId) || event !== "user.revoke.consent") {
      return res.status(200).json({ success: true, ignored: true });
    }

    const eventKey = crypto.createHash("sha256")
      .update([appId, userId, event, timestamp ?? ""].join(":"))
      .digest("hex");

    const linkedCustomer = await Customer.findOne({ zaloMiniAppUserId: String(userId) })
      .select("_id name +zaloMiniAppUserId");
    const eventStatus = linkedCustomer ? "pending_data_erasure" : "pending_identity_match";
    const processingNote = linkedCustomer
      ? "Đã tìm thấy hồ sơ khách hàng liên kết. Đã đánh dấu yêu cầu ẩn danh/xóa dữ liệu để rà soát; không tự xóa chứng từ/đơn hàng."
      : "Đã xác minh chữ ký nhưng chưa tìm thấy hồ sơ khách hàng liên kết.";

    try {
      await ZaloMiniAppWebhookEvent.create({
        eventKey,
        appId: String(appId),
        userId: String(userId),
        event: String(event),
        eventTimestamp: Number.isFinite(Number(timestamp)) ? Number(timestamp) : null,
        status: eventStatus,
        processingNote,
      });
    } catch (error) {
      if (error?.code === 11000) {
        // Retry the side effect if the event was persisted but the customer update failed.
        const previousEvent = await ZaloMiniAppWebhookEvent.findOne({ eventKey }).lean();
        if (!previousEvent || !linkedCustomer) {
          return res.status(200).json({ success: true, duplicate: true });
        }
        if (previousEvent.status !== "pending_data_erasure") {
          await ZaloMiniAppWebhookEvent.updateOne(
            { eventKey },
            { $set: { status: "pending_data_erasure", processingNote } },
          );
        }
      } else {
        throw error;
      }
    }

    if (linkedCustomer) {
      linkedCustomer.zaloMiniAppUserId = undefined;
      linkedCustomer.zaloConsentRevokedAt = new Date();
      linkedCustomer.zaloDataErasureStatus = "pending_review";
      linkedCustomer.updated_at = new Date();
      await linkedCustomer.save();
    }

    console.info("[Zalo Mini App Webhook] Revocation recorded", {
      appId: String(appId), event, eventKey, matchedCustomer: Boolean(linkedCustomer),
    });
    return res.status(200).json({ success: true, received: true, action: eventStatus });
  } catch (error) {
    console.error("[Zalo Mini App Webhook] Processing failed:", error);
    return res.status(500).json({ success: false, message: "Không thể xử lý webhook" });
  }
});

module.exports = router;
