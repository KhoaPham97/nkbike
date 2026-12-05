const TaxEntry = require("../models/TaxEntry");
const TaxProfile = require("../models/TaxProfile");
const Order = require("../models/orders");
const ShopeeOrder = require("../models/ShopeeOrder");
const ShopeeRevenueSnapshot = require("../models/ShopeeRevenueSnapshot");
const TikTokOrder = require("../models/TikTokOrder");

const asDate = (value, end = false) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Ngày lọc không hợp lệ.");
  if (end) date.setHours(23, 59, 59, 999);
  else date.setHours(0, 0, 0, 0);
  return date;
};
const amount = (value) => Math.max(0, Number(value) || 0);

async function ensureProfiles() {
  await TaxProfile.updateOne(
    { profileType: "individual" },
    { $setOnInsert: { profileType: "individual", displayName: "Hồ sơ cá nhân" } },
    { upsert: true },
  );
  await TaxProfile.updateOne(
    { profileType: "company" },
    { $setOnInsert: { profileType: "company", displayName: "Công ty NHẬT KHANG BIKE" } },
    { upsert: true },
  );
}

exports.getOverview = async (req, res) => {
  try {
    await ensureProfiles();
    const from = req.query.from ? asDate(req.query.from) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const to = req.query.to ? asDate(req.query.to, true) : new Date();
    if (from > to) return res.status(400).json({ success: false, message: "Khoảng ngày không hợp lệ." });

    const [profiles, entries] = await Promise.all([
      TaxProfile.find({}).sort({ profileType: 1 }).lean(),
      TaxEntry.find({ occurredAt: { $gte: from, $lte: to }, status: { $ne: "excluded" } }).sort({ occurredAt: -1 }).limit(5000).lean(),
    ]);
    const summarize = (profileType) => {
      const rows = entries.filter((row) => row.profileType === profileType);
      const sum = (key) => rows.reduce((total, row) => total + amount(row[key]), 0);
      return {
        transactionCount: rows.length,
        grossRevenue: sum("grossRevenue"),
        refundAmount: sum("refundAmount"),
        netRevenue: Math.max(0, sum("grossRevenue") - sum("refundAmount")),
        withheldVat: sum("platformWithheldVat"),
        withheldPit: sum("platformWithheldPit"),
        platformFees: sum("platformFees"),
        otherExpenses: sum("otherExpenses"),
        needsReview: rows.filter((row) => row.status === "needs_review").length,
        unassignedCount: entries.filter((row) => row.profileType === "unassigned").length,
      };
    };
    return res.json({
      success: true,
      period: { from, to },
      profiles: profiles.map((profile) => ({ ...profile, summary: summarize(profile.profileType) })),
      unassigned: entries.filter((row) => row.profileType === "unassigned").length,
      entries,
      notice: "Số liệu là dữ liệu quản trị sơ bộ. Chỉ tính thuế sau khi đối soát chủ thể, doanh thu, hoàn/huỷ và cấu hình phương pháp thuế theo hồ sơ pháp lý.",
    });
  } catch (error) {
    console.error("[Tax] overview:", error);
    return res.status(500).json({ success: false, message: error.message || "Không tải được dữ liệu thuế." });
  }
};

exports.syncSources = async (_req, res) => {
  try {
    await ensureProfiles();
    const operations = [];
    let scanned = 0;
    const push = (row) => {
      scanned += 1;
      operations.push({
        updateOne: {
          filter: { source: row.source, sourceId: row.sourceId },
          update: { $setOnInsert: row, $set: { syncedAt: new Date() } },
          upsert: true,
        },
      });
    };

    const websiteOrders = await Order.find({ status: "completed" }).select("code totalAmount created_at customerName status").lean();
    for (const order of websiteOrders) push({
      source: "website", sourceId: String(order._id), orderCode: order.code || "",
      occurredAt: order.created_at || new Date(), customerLabel: order.customerName || "",
      grossRevenue: amount(order.totalAmount), currency: "VND", profileType: "unassigned",
      status: "needs_review", sourceSnapshot: { orderId: String(order._id), status: order.status },
    });

    const shopeeOrders = await ShopeeOrder.find({ orderStatus: { $in: ["COMPLETED", "completed"] } })
      .select("shopId orderSn totalAmount createTime buyerUsername rawData orderStatus").lean();
    const revenueSnaps = await ShopeeRevenueSnapshot.find({}).select("shopId orderSn totalOrderAmount feeBreakdown rawIncome").lean();
    const revenueMap = new Map(revenueSnaps.map((item) => [String(item.shopId) + ":" + item.orderSn, item]));
    for (const order of shopeeOrders) {
      const snapshot = revenueMap.get(String(order.shopId) + ":" + order.orderSn);
      const raw = snapshot?.rawIncome || {};
      push({
        source: "shopee", sourceId: String(order.shopId) + ":" + order.orderSn, orderCode: order.orderSn,
        occurredAt: order.createTime || new Date(), customerLabel: order.buyerUsername || "",
        grossRevenue: amount(snapshot?.totalOrderAmount || order.totalAmount),
        platformWithheldVat: amount(raw.vat_amount || raw.vat), platformWithheldPit: amount(raw.income_tax_amount || raw.tax_amount),
        currency: "VND", profileType: "unassigned", status: "needs_review",
        sourceSnapshot: { shopId: order.shopId, orderStatus: order.orderStatus, hasRevenueSnapshot: Boolean(snapshot) },
      });
    }

    const tiktokOrders = await TikTokOrder.find({ status: { $in: ["COMPLETED", "completed"] } })
      .select("shopId orderId totalAmount createTime recipientName status rawData").lean();
    for (const order of tiktokOrders) push({
      source: "tiktok", sourceId: String(order.shopId) + ":" + order.orderId, orderCode: order.orderId,
      occurredAt: order.createTime || new Date(), customerLabel: order.recipientName || "",
      grossRevenue: amount(order.totalAmount), currency: order.currency || "VND",
      profileType: "unassigned", status: "needs_review",
      sourceSnapshot: { shopId: order.shopId, orderStatus: order.status },
    });

    if (operations.length) await TaxEntry.bulkWrite(operations, { ordered: false });
    return res.json({ success: true, scanned, message: "Đã quét nguồn đơn hoàn tất. Giao dịch mới được đưa vào danh sách chờ phân loại; dữ liệu đã phân loại không bị ghi đè." });
  } catch (error) {
    console.error("[Tax] sync:", error);
    return res.status(500).json({ success: false, message: error.message || "Không đồng bộ được nguồn dữ liệu." });
  }
};

exports.updateEntry = async (req, res) => {
  try {
    const allowed = ["individual", "company", "unassigned"];
    const profileType = String(req.body.profileType || "");
    const status = String(req.body.status || "needs_review");
    if (!allowed.includes(profileType)) return res.status(400).json({ success: false, message: "Hồ sơ phân loại không hợp lệ." });
    if (!["needs_review", "reconciled", "excluded"].includes(status)) return res.status(400).json({ success: false, message: "Trạng thái đối soát không hợp lệ." });
    const entry = await TaxEntry.findByIdAndUpdate(req.params.id, {
      $set: {
        profileType, status,
        refundAmount: amount(req.body.refundAmount),
        platformWithheldVat: amount(req.body.platformWithheldVat),
        platformWithheldPit: amount(req.body.platformWithheldPit),
        platformFees: amount(req.body.platformFees),
        otherExpenses: amount(req.body.otherExpenses),
        notes: String(req.body.notes || "").slice(0, 2000),
      },
    }, { new: true, runValidators: true });
    if (!entry) return res.status(404).json({ success: false, message: "Không tìm thấy giao dịch thuế." });
    return res.json({ success: true, entry });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Không cập nhật được giao dịch." });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const profileType = req.params.profileType;
    if (!["individual", "company"].includes(profileType)) return res.status(400).json({ success: false, message: "Loại hồ sơ không hợp lệ." });
    const fields = ["displayName", "taxCode", "legalName", "address", "taxMethod", "vatRatePercent", "pitRatePercent", "citRatePercent", "annualThreshold", "isConfigured"];
    const update = {};
    for (const key of fields) if (req.body[key] !== undefined) update[key] = req.body[key];
    const profile = await TaxProfile.findOneAndUpdate({ profileType }, { $set: update }, { new: true, upsert: true, runValidators: true });
    return res.json({ success: true, profile });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || "Không lưu được hồ sơ thuế." });
  }
};
