const ShopeeShop = require("../models/ShopeeShop");
const ShopeeOrder = require("../models/ShopeeOrder");
const ShopeeRawDataBackfill = require("../models/ShopeeRawDataBackfill");
const { getShopeeOrders } = require("../services/shopeeService");

const WINDOW_SECONDS = 15 * 24 * 60 * 60;
const PAGE_SIZE = 50;

const toDate = (seconds) => seconds ? new Date(Number(seconds) * 1000) : null;
const nonEmpty = (value) => value !== undefined && value !== null && String(value).trim() !== "";

function buildOrderInsertFields(order) {
  const recipient = order.recipient_address || {};
  const items = Array.isArray(order.item_list) ? order.item_list : [];
  return {
    orderStatus: String(order.order_status || ""),
    createTime: toDate(order.create_time),
    updateTime: toDate(order.update_time),
    totalAmount: Number(order.total_amount || 0),
    paymentMethod: String(order.payment_method || ""),
    shippingCarrier: String(order.shipping_carrier || ""),
    items: items.map((item) => ({
      itemId: String(item.item_id || ""),
      modelId: String(item.model_id || "0"),
      itemName: String(item.item_name || ""),
      modelName: String(item.model_name || ""),
      itemSku: String(item.item_sku || ""),
      variationSku: String(item.model_sku || item.variation_sku || ""),
      quantity: Math.max(1, Number(item.model_quantity_purchased || item.quantity || 1)),
      unitPrice: Number(item.model_discounted_price || item.discounted_price || 0),
      totalPrice: Number(item.model_discounted_price || item.discounted_price || 0) *
        Math.max(1, Number(item.model_quantity_purchased || item.quantity || 1)),
    })),
    buyerUserId: String(order.buyer_user_id || ""),
    buyerUsername: String(order.buyer_username || ""),
    recipientName: String(recipient.name || ""),
    recipientPhone: String(recipient.phone || ""),
    recipientAddress: String(recipient.full_address || ""),
    recipientProvince: String(recipient.state || recipient.province || recipient.province_name || ""),
  };
}

async function startRawDataBackfill(req, res) {
  try {
    const shopId = String(req.body.shopId || "").trim();
    const fromDate = String(req.body.fromDate || "").trim();
    const toDate = String(req.body.toDate || "").trim();
    if (!shopId || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return res.status(400).json({ success: false, message: "Vui lòng chọn gian hàng và khoảng ngày hợp lệ." });
    }
    const shop = await ShopeeShop.findOne({ shopId, status: "connected" }).select("_id shopId");
    if (!shop) return res.status(404).json({ success: false, message: "Gian hàng chưa kết nối hoặc không tồn tại." });
    const fromTime = Math.floor(new Date(fromDate + "T00:00:00+07:00").getTime() / 1000);
    const toTime = Math.floor(new Date(toDate + "T23:59:59+07:00").getTime() / 1000);
    if (!Number.isFinite(fromTime) || !Number.isFinite(toTime) || fromTime <= 0 || fromTime > toTime) {
      return res.status(400).json({ success: false, message: "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc." });
    }
    const existing = await ShopeeRawDataBackfill.findOne({ shopId });
    if (existing?.status === "running") {
      return res.status(409).json({ success: false, message: "Đang có tiến trình đồng bộ cho gian hàng này.", progress: existing });
    }
    const progress = await ShopeeRawDataBackfill.findOneAndUpdate(
      { shopId },
      { $set: {
        status: "running", fromTime, toTime, windowFrom: fromTime,
        windowTo: Math.min(fromTime + WINDOW_SECONDS - 1, toTime),
        cursor: "", totalPages: 0, scannedOrders: 0, updatedOrders: 0,
        createdOrders: 0, missingDetails: 0, lastError: "",
        startedAt: new Date(), completedAt: null, lastRunAt: null,
      } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    return res.json({ success: true, progress });
  } catch (error) {
    console.error("[Shopee RawData Backfill] Start failed:", error);
    return res.status(500).json({ success: false, message: error.message || "Không thể khởi tạo đồng bộ RawData." });
  }
}

async function runRawDataBackfillPage(req, res) {
  try {
    const shopId = String(req.body.shopId || req.query.shopId || "").trim();
    if (!shopId) return res.status(400).json({ success: false, message: "Thiếu shopId." });
    const progress = await ShopeeRawDataBackfill.findOne({ shopId });
    if (!progress) return res.status(404).json({ success: false, message: "Chưa khởi tạo đồng bộ RawData." });
    if (progress.status === "completed") return res.json({ success: true, done: true, progress });
    if (progress.status !== "running") return res.status(409).json({ success: false, message: "Tiến trình không ở trạng thái chạy. Hãy khởi động lại." });
    const lockTime = new Date(Date.now() - 10 * 60 * 1000);
    const locked = await ShopeeRawDataBackfill.findOneAndUpdate(
      { shopId, status: "running", $or: [{ processingAt: null }, { processingAt: { $lt: lockTime } }] },
      { $set: { processingAt: new Date() } },
      { new: true },
    );
    if (!locked) return res.status(409).json({ success: false, message: "Đang xử lý một trang dữ liệu của gian hàng này." });

    const page = await getShopeeOrders({
      shopId,
      timeFrom: progress.windowFrom,
      timeTo: progress.windowTo,
      pageSize: PAGE_SIZE,
      cursor: progress.cursor || "",
      timeRangeField: "create_time",
    });

    const details = page.raw?.orderDetails || [];
    const list = page.orderList || [];
    const listBySn = new Map(list.map((item) => [String(item.order_sn), item]));
    let updated = 0;
    let created = 0;

    for (const detail of details) {
      const orderSn = String(detail.order_sn || "").trim();
      if (!orderSn) continue;
      const summary = listBySn.get(orderSn) || detail;
      const fields = buildOrderInsertFields({ ...summary, ...detail });
      const set = {
        rawData: detail,
        lastSyncedAt: new Date(),
      };
      for (const key of ["buyerUserId", "buyerUsername", "recipientName", "recipientPhone", "recipientAddress", "recipientProvince"]) {
        if (nonEmpty(fields[key])) set[key] = fields[key];
      }
      const insertFields = Object.fromEntries(
        Object.entries(fields).filter(([key]) => !Object.prototype.hasOwnProperty.call(set, key)),
      );
      const result = await ShopeeOrder.updateOne(
        { shopId, orderSn },
        { $set: set, $setOnInsert: {
          shopId, orderSn, ...insertFields,
          // Backfill chỉ tạo bản ghi dữ liệu; tuyệt đối không thực hiện thao tác kho.
          stockStatus: "pending", stockDeducted: false, returnReceived: false,
        } },
        { upsert: true },
      );
      if (result.upsertedCount) created += 1;
      else if (result.matchedCount) updated += 1;
    }

    const scanned = list.length;
    const next = {
      processingAt: null,
      cursor: page.more ? page.nextCursor || "" : "",
      totalPages: progress.totalPages + 1,
      scannedOrders: progress.scannedOrders + scanned,
      updatedOrders: progress.updatedOrders + updated,
      createdOrders: progress.createdOrders + created,
      missingDetails: progress.missingDetails + Math.max(0, scanned - details.length),
      lastRunAt: new Date(),
      lastError: "",
    };
    if (page.more && !page.nextCursor) {
      throw new Error("Shopee báo còn trang tiếp theo nhưng không trả cursor.");
    }
    if (!page.more) {
      if (progress.windowTo >= progress.toTime) {
        next.status = "completed";
        next.completedAt = new Date();
      } else {
        next.windowFrom = progress.windowTo + 1;
        next.windowTo = Math.min(next.windowFrom + WINDOW_SECONDS - 1, progress.toTime);
        next.cursor = "";
      }
    }
    const saved = await ShopeeRawDataBackfill.findOneAndUpdate(
      { shopId, status: "running" }, { $set: next }, { new: true },
    );
    return res.json({ success: true, done: saved?.status === "completed", progress: saved });
  } catch (error) {
    console.error("[Shopee RawData Backfill] Page failed:", error);
    const shopId = String(req.body.shopId || req.query.shopId || "").trim();
    if (shopId) await ShopeeRawDataBackfill.updateOne(
      { shopId }, { $set: { processingAt: null, lastError: error.message || String(error), lastRunAt: new Date() } },
    ).catch(() => {});
    return res.status(500).json({ success: false, message: error.message || "Đồng bộ RawData thất bại." });
  }
}

async function getRawDataBackfillStatus(req, res) {
  try {
    const shopId = String(req.query.shopId || "").trim();
    if (!shopId) return res.status(400).json({ success: false, message: "Thiếu shopId." });
    const progress = await ShopeeRawDataBackfill.findOne({ shopId }).lean();
    return res.json({ success: true, progress: progress || null });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Không tải được tiến trình." });
  }
}

module.exports = { startRawDataBackfill, runRawDataBackfillPage, getRawDataBackfillStatus };
