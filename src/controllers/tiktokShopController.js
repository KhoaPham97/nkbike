const crypto = require("crypto");
const TikTokAuthorization = require("../models/TikTokAuthorization");
const TikTokShop = require("../models/TikTokShop");
const TikTokOAuthState = require("../models/TikTokOAuthState");
const TikTokOrder = require("../models/TikTokOrder");
const TikTokProduct = require("../models/TikTokProduct");
const TikTokReturn = require("../models/TikTokReturn");
const TikTokSkuMapping = require("../models/TikTokSkuMapping");
const { Product } = require("../models/products");
const service = require("../services/tiktokShopService");

const adminRedirect = () => process.env.TIKTOK_ADMIN_REDIRECT_URL || "https://nk-admin.onrender.com/admin/tiktok";

function money(value) {
  if (value == null) return 0;
  const number = Number(typeof value === "object" ? (value.amount ?? value.value ?? value.sale_price ?? 0) : value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeOrder(shopId, raw) {
  const address = raw.recipient_address || raw.recipientAddress || {};
  const items = (raw.line_items || raw.items || []).map((item) => ({
    productId: String(item.product_id || ""),
    skuId: String(item.sku_id || ""),
    sellerSku: String(item.seller_sku || ""),
    productName: item.product_name || item.productName || "",
    skuName: item.sku_name || item.skuName || "",
    quantity: Number(item.quantity || 0),
    unitPrice: money(item.sale_price || item.original_price || item.price),
  }));
  return {
    shopId: String(shopId),
    orderId: String(raw.id || raw.order_id || ""),
    status: String(raw.status || raw.order_status || ""),
    trackingNumber: String(raw.tracking_number || raw.trackingNumber || raw.shipping?.tracking_number || raw.shipping_info?.tracking_number || raw.tracking_info?.tracking_number || raw.package_list?.find((p) => p.tracking_number)?.tracking_number || raw.packages?.find((p) => p.tracking_number)?.tracking_number || raw.package_info?.tracking_number || ""),
    buyerUserId: String(raw.buyer_user_id || ""),
    recipientName: address.name || address.recipient_name || "",
    recipientPhone: address.phone_number || address.phone || "",
    recipientAddress: [address.address_line1, address.address_line2, address.address_line3, address.address_line4].filter(Boolean).join(", "),
    totalAmount: money(raw.payment?.total_amount || raw.total_amount),
    currency: raw.payment?.currency || raw.currency || "VND",
    createTime: raw.create_time ? new Date(Number(raw.create_time) * 1000) : null,
    updateTime: raw.update_time ? new Date(Number(raw.update_time) * 1000) : null,
    items,
    rawData: raw,
    lastSyncedAt: new Date(),
  };
}

function normalizeProduct(shopId, raw) {
  return {
    shopId: String(shopId),
    productId: String(raw.id || raw.product_id || ""),
    title: raw.title || "",
    status: raw.status || "",
    image: raw.main_images?.[0]?.url || raw.images?.[0]?.url || "",
    skus: (raw.skus || []).map((sku) => ({
      skuId: String(sku.id || ""),
      sellerSku: sku.seller_sku || "",
      skuName: sku.sales_attributes?.map((x) => x.value_name).filter(Boolean).join(" / ") || "",
      price: money(sku.price?.tax_exclusive_price || sku.price?.sale_price || sku.price),
      currency: sku.price?.currency || "VND",
      inventory: (sku.inventory || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    })),
    rawData: raw,
    lastSyncedAt: new Date(),
  };
}

exports.getAuthUrl = async (req, res) => {
  try {
    const state = crypto.randomBytes(32).toString("hex");
    await TikTokOAuthState.create({ state, createdBy: req.user?._id || null, expiresAt: new Date(Date.now() + 15 * 60 * 1000) });
    return res.json({ success: true, authUrl: service.buildAuthorizationUrl(state) });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

exports.callback = async (req, res) => {
  try {
    const { code, state, error, error_description: errorDescription } = req.query;
    if (error) return res.redirect(adminRedirect() + "?tiktok=error&message=" + encodeURIComponent(errorDescription || error));
    if (!code || !state) throw new Error("Callback TikTok Shop thiếu code hoặc state.");
    const savedState = await TikTokOAuthState.findOneAndUpdate(
      { state: String(state), usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { new: true },
    );
    if (!savedState) throw new Error("OAuth state không hợp lệ hoặc đã hết hạn. Hãy kết nối lại.");
    const tokens = await service.exchangeCode(code);
    const data = tokens.data || tokens;
    if (!data.access_token || !data.refresh_token) throw new Error("TikTok không trả về access token hợp lệ.");
    const auth = await TikTokAuthorization.findOneAndUpdate(
      { openId: String(data.open_id || data.seller_id || "seller") },
      { $set: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        accessTokenExpiresAt: new Date(Date.now() + Number(data.access_token_expire_in || 604800) * 1000),
        refreshTokenExpiresAt: data.refresh_token_expire_in ? new Date(Date.now() + Number(data.refresh_token_expire_in) * 1000) : null,
        grantedScopes: Array.isArray(data.granted_scopes) ? data.granted_scopes : String(data.granted_scopes || "").split(",").filter(Boolean),
        sellerName: data.seller_name || "",
        userType: Number(data.user_type ?? 0),
        status: "connected",
        lastConnectedAt: new Date(),
      } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    const shopsResult = await service.getAuthorizedShops(data.access_token);
    const shops = shopsResult.shops || shopsResult.data?.shops || [];
    if (!shops.length) throw new Error("Ủy quyền thành công nhưng TikTok không trả về shop nào. Kiểm tra scope seller.authorization.info.");
    for (const item of shops) {
      await TikTokShop.findOneAndUpdate(
        { shopId: String(item.id || item.shop_id) },
        { $set: {
          shopId: String(item.id || item.shop_id),
          shopCipher: String(item.cipher || item.shop_cipher),
          shopName: item.name || item.shop_name || "",
          region: item.region || "VN",
          currency: item.currency || "VND",
          authorizationId: auth._id,
          status: "connected",
          lastConnectedAt: new Date(),
          lastError: "",
        } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }
    return res.redirect(adminRedirect() + "?tiktok=connected");
  } catch (error) {
    console.error("[TikTok Shop OAuth]", error.message);
    return res.redirect(adminRedirect() + "?tiktok=error&message=" + encodeURIComponent(error.message));
  }
};

exports.getShops = async (_req, res) => {
  const shops = await TikTokShop.find({ status: "connected" }).select("-authorizationId").sort({ shopName: 1 }).lean();
  return res.json({ success: true, shops });
};

exports.disconnectShop = async (req, res) => {
  await TikTokShop.updateOne({ shopId: String(req.params.shopId) }, { $set: { status: "disconnected" } });
  return res.json({ success: true });
};

exports.getOrders = async (req, res) => {
  const filter = { shopId: String(req.query.shopId || "") };
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const [orders, total] = await Promise.all([
    TikTokOrder.find(filter).sort({ createTime: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    TikTokOrder.countDocuments(filter),
  ]);
  return res.json({ success: true, orders, total, page, limit });
};

exports.syncOrders = async (req, res) => {
  const shopId = String(req.body.shopId || "");
  if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop TikTok." });
  const result = await service.searchOrders(shopId, { pageToken: req.body.pageToken, startTime: req.body.startTime, endTime: req.body.endTime, pageSize: req.body.pageSize || 100 });
  const rows = result.orders || [];
  let saved = 0;
  const skuIds = [...new Set(rows.flatMap((row) => (row.line_items || row.items || []).map((item) => String(item.sku_id || "")).filter(Boolean)))];
  const skuMappings = skuIds.length
    ? await TikTokSkuMapping.find({ shopId, skuId: { $in: skuIds }, isActive: true }).lean()
    : [];
  const mappingBySku = new Map(skuMappings.map((item) => [String(item.skuId), item]));
  for (const row of rows) {
    let detailed = row;
    try {
      const detail = await service.getOrderDetail(shopId, row.id || row.order_id);
      detailed = { ...row, ...detail, ...((detail.order || detail.order_detail) || {}) };
    } catch (detailError) {
      console.warn("[TikTok Shop] Không lấy được chi tiết đơn:", row.id || row.order_id, detailError.message);
    }
    const normalized = normalizeOrder(shopId, detailed);
    if (!normalized.orderId) continue;
    normalized.items = normalized.items.map((item) => {
      const mapping = mappingBySku.get(String(item.skuId));
      return mapping ? {
        ...item,
        productIdInternal: mapping.internalProductId,
        variantCode: mapping.variantCode,
        mappingStatus: "mapped",
      } : item;
    });
    await TikTokOrder.findOneAndUpdate({ shopId, orderId: normalized.orderId }, { $set: normalized }, { upsert: true, new: true });
    saved += 1;
  }
  await TikTokShop.updateOne({ shopId }, { $set: { lastOrderSyncAt: new Date(), lastError: "" } });
  return res.json({ success: true, fetched: rows.length, saved, nextPageToken: result.next_page_token || "", totalCount: result.total_count || 0 });
};

exports.getProducts = async (req, res) => {
  const shopId = String(req.query.shopId || "");
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const [products, total] = await Promise.all([
    TikTokProduct.find({ shopId }).sort({ title: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    TikTokProduct.countDocuments({ shopId }),
  ]);
  return res.json({ success: true, products, total, page, limit });
};

exports.syncProducts = async (req, res) => {
  const shopId = String(req.body.shopId || "");
  if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop TikTok." });
  const result = await service.searchProducts(shopId, { pageToken: req.body.pageToken, pageSize: req.body.pageSize || 100 });
  const rows = result.products || [];
  let saved = 0;
  for (const row of rows) {
    const normalized = normalizeProduct(shopId, row);
    if (!normalized.productId) continue;
    await TikTokProduct.findOneAndUpdate({ shopId, productId: normalized.productId }, { $set: normalized }, { upsert: true, new: true });
    saved += 1;
  }
  await TikTokShop.updateOne({ shopId }, { $set: { lastProductSyncAt: new Date(), lastError: "" } });
  return res.json({ success: true, fetched: rows.length, saved, nextPageToken: result.next_page_token || "", totalCount: result.total_count || 0 });
};

exports.getReturns = async (req, res) => {
  const shopId = String(req.query.shopId || "");
  const rows = await TikTokReturn.find({ shopId }).sort({ updatedAt: -1 }).limit(100).lean();
  return res.json({ success: true, returns: rows });
};

exports.syncReturns = async (req, res) => {
  const shopId = String(req.body.shopId || "");
  if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop TikTok." });
  const result = await service.searchReturns(shopId, { pageToken: req.body.pageToken, pageSize: req.body.pageSize || 100 });
  const rows = result.return_orders || [];
  let saved = 0;
  for (const row of rows) {
    const returnId = String(row.return_id || "");
    if (!returnId) continue;
    await TikTokReturn.findOneAndUpdate({ shopId, returnId }, { $set: {
      shopId, returnId, orderId: String(row.order_id || ""), returnType: row.return_type || "",
      returnStatus: row.return_status || "", refundAmount: money(row.refund_amount), currency: row.currency || "VND",
      rawData: row, lastSyncedAt: new Date(),
    } }, { upsert: true });
    saved += 1;
  }
  return res.json({ success: true, fetched: rows.length, saved, nextPageToken: result.next_page_token || "" });
};

exports.getInternalProducts = async (_req, res) => {
  const products = await Product.find({ isVisible: { $ne: false } })
    .select("title variants")
    .sort({ title: 1 })
    .limit(1000)
    .lean();
  return res.json({ success: true, products });
};

exports.getMappings = async (req, res) => {
  const mappings = await TikTokSkuMapping.find({ shopId: String(req.query.shopId || "") }).populate("internalProductId", "title variants").lean();
  return res.json({ success: true, mappings });
};

exports.saveMapping = async (req, res) => {
  const data = req.body || {};
  if (!data.shopId || !data.skuId || !data.internalProductId || !data.variantCode || !data.productId) {
    return res.status(400).json({ success: false, message: "Thiếu shop, sản phẩm TikTok, SKU hoặc biến thể kho." });
  }
  const mapping = await TikTokSkuMapping.findOneAndUpdate(
    { shopId: String(data.shopId), skuId: String(data.skuId) },
    { $set: {
      shopId: String(data.shopId), productId: String(data.productId), skuId: String(data.skuId),
      sellerSku: String(data.sellerSku || ""), internalProductId: data.internalProductId,
      variantCode: String(data.variantCode), quantityMultiplier: Math.max(1, Number(data.quantityMultiplier) || 1),
      allowStockSync: Boolean(data.allowStockSync), warehouseId: String(data.warehouseId || ""), isActive: data.isActive !== false,
    } },
    { upsert: true, new: true, runValidators: true },
  );
  return res.json({ success: true, mapping });
};

exports.syncStock = async (req, res) => {
  const shopId = String(req.body.shopId || "");
  const skuIds = Array.isArray(req.body.skuIds) ? req.body.skuIds.map(String) : [];
  if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop TikTok." });
  const filter = { shopId, isActive: true, allowStockSync: true };
  if (skuIds.length) filter.skuId = { $in: skuIds };
  const mappings = await TikTokSkuMapping.find(filter).populate("internalProductId", "variants").lean();
  const results = [];
  for (const mapping of mappings) {
    const variant = mapping.internalProductId?.variants?.find((item) => String(item.variantCode) === String(mapping.variantCode));
    if (!variant) {
      results.push({ skuId: mapping.skuId, success: false, message: "Không tìm thấy biến thể nội bộ." });
      continue;
    }
    if (!mapping.warehouseId) {
      results.push({ skuId: mapping.skuId, success: false, message: "Chưa cấu hình warehouse_id cho SKU." });
      continue;
    }
    const available = Math.max(0, Number(variant.qty || 0) - Number(variant.reservedQty || 0));
    try {
      await service.updateSkuInventory(shopId, mapping.productId, mapping.skuId, mapping.warehouseId, Math.floor(available / Math.max(1, mapping.quantityMultiplier)));
      results.push({ skuId: mapping.skuId, success: true, quantity: Math.floor(available / Math.max(1, mapping.quantityMultiplier)) });
    } catch (error) {
      results.push({ skuId: mapping.skuId, success: false, message: error.message });
    }
  }
  await TikTokShop.updateOne({ shopId }, { $set: { lastStockSyncAt: new Date() } });
  return res.json({ success: results.every((item) => item.success), results });
};

exports.getAnalytics = async (req, res) => {
  const shopId = String(req.query.shopId || "");
  const year = Number(req.query.year) || new Date().getFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year + 1, 0, 1));
  const [orders, returns] = await Promise.all([
    TikTokOrder.find({ shopId, createTime: { $gte: start, $lt: end } }).select("status totalAmount currency createTime").lean(),
    TikTokReturn.countDocuments({ shopId, updatedAt: { $gte: start, $lt: end } }),
  ]);
  const completed = orders.filter((order) => order.status === "COMPLETED");
  const cancelled = orders.filter((order) => order.status === "CANCELLED");
  const revenue = completed.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);
  const monthly = Array.from({ length: 12 }, (_, month) => {
    const monthOrders = completed.filter((order) => new Date(order.createTime).getUTCMonth() === month);
    return { month: month + 1, revenue: monthOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0), orders: monthOrders.length };
  });
  return res.json({ success: true, year, totalOrders: orders.length, completedOrders: completed.length, cancelledOrders: cancelled.length, returnCases: returns, revenue, monthly, source: "TikTok Shop synced order data" });
};

exports.webhook = async (req, res) => {
  try {
    const { appKey, appSecret } = service.config();
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(JSON.stringify(req.body || {}));
    const expected = crypto.createHmac("sha256", appSecret).update(appKey + rawBody).digest("hex");
    const supplied = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const valid = supplied.length === expected.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
    if (!valid) return res.status(401).send("Invalid signature");
    const event = req.body || {};
    const eventType = Number(event.type || event.event_type || 0);
    const shopId = String(event.shop_id || event.data?.shop_id || "");
    if (eventType === 71 && shopId) {
      // Inventory event snapshots are authoritative; stock reconciliation is handled by explicit sync.
      await TikTokShop.updateOne({ shopId }, { $set: { lastError: "" } });
    }
    return res.status(200).json({ code: 0, message: "success" });
  } catch (error) {
    console.error("[TikTok Shop webhook]", error.message);
    return res.status(500).send("Webhook processing failed");
  }
};
