const ShopeeOrder = require("../models/ShopeeOrder");

const TIME_ZONE = "Asia/Ho_Chi_Minh";

function formatDateInTimeZone(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function parseLocalDate(value, endOfDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) {
    throw new Error("Ngày phải có định dạng YYYY-MM-DD.");
  }
  const [year, month, day] = String(value).split("-").map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error("Ngày thống kê không hợp lệ.");
  }
  const date = new Date(`${value}T00:00:00+07:00`);
  if (endOfDay) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

// GET /api/shopee/analytics/products?shop_id=...&from=YYYY-MM-DD&to=YYYY-MM-DD
// Chỉ tính đơn COMPLETED; doanh thu là giá trị hàng bán theo unitPrice,
// chưa trừ phí sàn/vận chuyển và không phải số tiền quyết toán.
exports.getProductSalesAnalytics = async (req, res) => {
  try {
    const shopId = String(req.query.shop_id || req.query.shopId || "").trim();
    if (!shopId) {
      return res.status(400).json({ success: false, message: "Vui lòng chọn gian hàng Shopee." });
    }

    const now = new Date();
    const today = formatDateInTimeZone(now);
    const defaultFromDate = new Date(`${today}T00:00:00+07:00`);
    defaultFromDate.setUTCDate(defaultFromDate.getUTCDate() - 29);
    const defaultFrom = formatDateInTimeZone(defaultFromDate);

    const fromValue = String(req.query.from || defaultFrom);
    const toValue = String(req.query.to || today);
    const from = parseLocalDate(fromValue);
    const toExclusive = parseLocalDate(toValue, true);

    if (from >= toExclusive) {
      return res.status(400).json({ success: false, message: "Ngày bắt đầu phải nhỏ hơn hoặc bằng ngày kết thúc." });
    }
    const dayCount = Math.ceil((toExclusive - from) / 86400000);
    if (dayCount > 366) {
      return res.status(400).json({ success: false, message: "Mỗi lần thống kê tối đa 366 ngày." });
    }

    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const [result] = await ShopeeOrder.aggregate([
      {
        $match: {
          shopId,
          orderStatus: "COMPLETED",
          createTime: { $gte: from, $lt: toExclusive },
        },
      },
      { $unwind: "$items" },
      {
        $addFields: {
          _soldQty: {
            $max: [
              0,
              { $subtract: [
                { $ifNull: ["$items.quantity", 0] },
                {
                  $divide: [
                    { $ifNull: ["$items.returnedQty", 0] },
                    { $max: [0.000001, { $ifNull: ["$items.quantityMultiplier", 1] }] },
                  ],
                },
              ] },
            ],
          },
        },
      },
      {
        $addFields: {
          _lineRevenue: { $multiply: ["$_soldQty", { $ifNull: ["$items.unitPrice", 0] }] },
        },
      },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                orderIds: { $addToSet: "$_id" },
                soldQuantity: { $sum: "$_soldQty" },
                revenue: { $sum: "$_lineRevenue" },
              },
            },
            {
              $project: {
                _id: 0,
                orderCount: { $size: "$orderIds" },
                soldQuantity: 1,
                revenue: 1,
              },
            },
          ],
          products: [
            {
              $group: {
                _id: { $ifNull: ["$items.itemId", "$items.itemName"] },
                itemId: { $first: "$items.itemId" },
                itemName: { $first: "$items.itemName" },
                itemSku: { $first: "$items.itemSku" },
                soldQuantity: { $sum: "$_soldQty" },
                revenue: { $sum: "$_lineRevenue" },
                orderIds: { $addToSet: "$_id" },
              },
            },
            {
              $project: {
                _id: 0,
                itemId: 1,
                itemName: 1,
                itemSku: 1,
                soldQuantity: 1,
                revenue: 1,
                orderCount: { $size: "$orderIds" },
              },
            },
            { $sort: { soldQuantity: -1, revenue: -1, itemName: 1 } },
            { $limit: limit },
          ],
          daily: [
            {
              $group: {
                _id: {
                  $dateToString: { format: "%Y-%m-%d", date: "$createTime", timezone: TIME_ZONE },
                },
                revenue: { $sum: "$_lineRevenue" },
                soldQuantity: { $sum: "$_soldQty" },
                orderIds: { $addToSet: "$_id" },
              },
            },
            {
              $project: {
                _id: 0,
                date: "$_id",
                revenue: 1,
                soldQuantity: 1,
                orderCount: { $size: "$orderIds" },
              },
            },
            { $sort: { date: 1 } },
          ],
        },
      },
    ]);

    const data = result || {};
    const summary = (data.summary || [])[0] || { orderCount: 0, soldQuantity: 0, revenue: 0 };
    return res.json({
      success: true,
      shopId,
      period: { from: fromValue, to: toValue, timezone: TIME_ZONE },
      summary,
      products: data.products || [],
      daily: data.daily || [],
      basis: "COMPLETED orders; item unitPrice × quantity after recorded returnedQty; before Shopee fees and shipping settlement.",
      syncedAt: new Date(),
    });
  } catch (error) {
    console.error("[Shopee Product Sales Analytics]", error);
    return res.status(400).json({
      success: false,
      message: error.message || "Không thể thống kê sản phẩm Shopee.",
    });
  }
};
