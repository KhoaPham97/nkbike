const ShopeeOrder = require("../models/ShopeeOrder");
const ShopeeReturn = require("../models/ShopeeReturn");

const clean = (value) => String(value ?? "").trim();
const qty = (value) => Math.max(0, Number(value) || 0);
const rate = (n, d) => d ? Number((n / d * 100).toFixed(2)) : 0;

const isCancelled = (status = "") =>
  /CANCEL|HỦY|HUY/i.test(clean(status).toUpperCase());

const isDeliveredSuccessfully = (status = "") =>
  ["COMPLETED", "DELIVERED", "SUCCESS", "SUCCESSFUL"].includes(clean(status).toUpperCase());

const isActiveCustomerReturn = (record = {}) => {
  const terminalStatuses = ["CANCELLED", "CANCEL", "REJECTED", "REQUEST_CANCELLED", "CANCELLED_BY_BUYER"];
  const statuses = [record.status, record.shopeeReturnStatus, record.shopeeStatus]
    .map((value) => clean(value).toUpperCase())
    .filter(Boolean);
  return record.returnType === "CUSTOMER_RETURN" &&
    !statuses.some((status) => terminalStatuses.includes(status));
};

const getProvince = (order = {}) => {
  const raw = order.rawData || {};
  const recipient = raw.recipient_address || raw.recipientAddress || {};
  return clean(order.recipientProvince || recipient.state || recipient.province || recipient.province_name) || "Không xác định";
};

const getProductKey = (item = {}) =>
  clean(item.productId || item.itemId || item.variationSku || item.itemSku || item.itemName || "unknown") +
  "::" + clean(item.modelId || item.variationSku || item.itemSku || "");

const matchesReturnItem = (orderItem = {}, returnItem = {}) => {
  const itemIdMatches = clean(orderItem.itemId) && clean(orderItem.itemId) === clean(returnItem.itemId);
  const modelMatches = !clean(orderItem.modelId) || clean(orderItem.modelId) === clean(returnItem.modelId);
  const skuA = clean(orderItem.variationSku || orderItem.itemSku);
  const skuB = clean(returnItem.variationSku || returnItem.itemSku);
  return (itemIdMatches && modelMatches) || (skuA && skuA === skuB);
};

exports.getOrderOutcomeByProvince = async (req, res) => {
  try {
    const shopId = clean(req.query.shopId || req.query.shop_id);
    if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop Shopee." });

    const { fromDate, toDate } = req.query;
    const start = fromDate ? new Date(fromDate) : new Date(new Date().getFullYear(), 0, 1);
    const end = toDate ? new Date(new Date(toDate).setHours(23, 59, 59, 999)) : new Date();
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return res.status(400).json({ success: false, message: "Khoảng ngày không hợp lệ." });
    }

    const orders = await ShopeeOrder.find({
      shopId,
      createTime: { $gte: start, $lte: end },
    }).select("shopId orderSn orderStatus buyerUserId buyerUsername recipientProvince items createTime rawData").lean();

    const orderSns = orders.map((order) => clean(order.orderSn)).filter(Boolean);
    const allReturnRecords = orderSns.length
      ? await ShopeeReturn.find({
          shopId,
          orderSn: { $in: orderSns },
          returnType: { $in: ["CUSTOMER_RETURN", "DELIVERY_FAILED"] },
        }).select("shopId orderSn returnSn returnType status shopeeReturnStatus shopeeStatus warehouseStatus isInspected isReceived buyerUsername items requestedShopeeQty totalRequestedQty totalReceivedQty createTime updateTime").lean()
      : [];

    const returnRecords = allReturnRecords.filter((record) => record.returnType === "CUSTOMER_RETURN");
    const activeReturns = returnRecords.filter(isActiveCustomerReturn);
    const deliveryFailedRecords = allReturnRecords.filter((record) => record.returnType === "DELIVERY_FAILED");
    const deliveryFailedQty = deliveryFailedRecords.reduce((sum, record) =>
      sum + (record.items || []).reduce((itemSum, item) => itemSum + qty(item.requestedQty || item.requestedShopeeQty), 0), 0);
    const failedOrderSns = new Set(deliveryFailedRecords.map((record) => clean(record.orderSn)).filter(Boolean));
    const failedPackageSns = new Set(deliveryFailedRecords.map((record) => clean(record.returnSn)).filter(Boolean));
    const receivedPendingInspectionRecords = activeReturns.filter((record) =>
      (record.status === "RECEIVED" || record.warehouseStatus === "received" || record.isReceived === true) &&
      record.isInspected !== true &&
      (record.items || []).every((item) => qty(item.receivedQty) === 0)
    );
    const receivedPendingInspectionCases = receivedPendingInspectionRecords.length;
    const returnsByOrder = new Map();
    for (const record of activeReturns) {
      const key = clean(record.orderSn);
      if (!returnsByOrder.has(key)) returnsByOrder.set(key, []);
      returnsByOrder.get(key).push(record);
    }

    const byProvince = new Map();
    const byProduct = new Map();
    const byBuyer = new Map();
    let cancelledOrders = 0;
    let returnedOrders = 0;
    let successfulOrders = 0;
    let deliveredSuccessfullyQty = 0;
    let cancelledQty = 0;
    let orderedQty = 0;
    let returnedRequestedQty = 0;
    let returnedReceivedQty = 0;

    for (const order of orders) {
      const orderSn = clean(order.orderSn);
      const cancelled = isCancelled(order.orderStatus);
      const deliveredSuccessfully = !cancelled && isDeliveredSuccessfully(order.orderStatus);
      const orderReturns = returnsByOrder.get(orderSn) || [];
      const returned = orderReturns.length > 0;
      if (cancelled) cancelledOrders += 1;
      if (returned) returnedOrders += 1;
      if (deliveredSuccessfully) successfulOrders += 1;

      const province = getProvince(order);
      const provinceRow = byProvince.get(province) || { province, totalOrders: 0, cancelledOrders: 0, returnedOrders: 0, successfulOrders: 0, cancelledQty: 0, returnedRequestedQty: 0, returnedReceivedQty: 0, deliveredSuccessfullyQty: 0 };
      provinceRow.totalOrders += 1;
      if (cancelled) provinceRow.cancelledOrders += 1;
      if (returned) provinceRow.returnedOrders += 1;
      if (deliveredSuccessfully) provinceRow.successfulOrders += 1;

      const buyerKey = clean(order.buyerUserId || order.buyerUsername || order.rawData?.buyer_user_id || order.rawData?.buyer_username || "unknown");
      const buyerRow = byBuyer.get(buyerKey) || {
        key: buyerKey,
        buyerUserId: clean(order.buyerUserId || order.rawData?.buyer_user_id),
        buyerUsername: clean(order.buyerUsername || order.rawData?.buyer_username) || "Không xác định",
        totalOrders: 0, cancelledOrders: 0, returnedOrders: 0,
      };
      buyerRow.totalOrders += 1;
      if (cancelled) buyerRow.cancelledOrders += 1;
      if (returned) buyerRow.returnedOrders += 1;
      byBuyer.set(buyerKey, buyerRow);

      for (const item of order.items || []) {
        const ordered = qty(item.quantity);
        orderedQty += ordered;
        const key = getProductKey(item);
        const row = byProduct.get(key) || {
          key,
          productId: item.productId || null,
          itemId: clean(item.itemId),
          modelId: clean(item.modelId),
          itemSku: clean(item.variationSku || item.itemSku),
          productName: clean(item.itemName) || "Sản phẩm chưa có tên",
          modelName: clean(item.modelName),
          orderedQty: 0,
          cancelledQty: 0,
          successfulQty: 0,
          returnedRequestedQty: 0,
          returnedReceivedQty: 0,
          cancelledOrderCount: 0,
          returnedOrderCount: 0,
        };
        row.orderedQty += ordered;
        if (deliveredSuccessfully) {
          row.successfulQty += ordered;
          deliveredSuccessfullyQty += ordered;
          provinceRow.deliveredSuccessfullyQty += ordered;
        }
        if (cancelled) {
          row.cancelledQty += ordered;
          row.cancelledOrderCount += 1;
          cancelledQty += ordered;
        }

        let requestedForItem = 0;
        let receivedForItem = 0;
        for (const record of orderReturns) {
          for (const returnedItem of record.items || []) {
            if (!matchesReturnItem(item, returnedItem)) continue;
            requestedForItem += qty(returnedItem.requestedQty || returnedItem.requestedShopeeQty);
            receivedForItem += qty(returnedItem.receivedQty);
          }
        }
        // Legacy fallback: some old records only store returnedQty on ShopeeOrder.items.
        receivedForItem = Math.max(receivedForItem, qty(item.returnedQty));
        requestedForItem = Math.max(requestedForItem, receivedForItem);
        // Prevent duplicate/overlapping return records from exceeding the ordered quantity for this item.
        requestedForItem = Math.min(ordered, requestedForItem);
        receivedForItem = Math.min(requestedForItem, receivedForItem);
        if (requestedForItem > 0) {
          row.returnedRequestedQty += requestedForItem;
          row.returnedOrderCount += 1;
          returnedRequestedQty += requestedForItem;
        }
        row.returnedReceivedQty += receivedForItem;
        returnedReceivedQty += receivedForItem;
        byProduct.set(key, row);

        if (cancelled) provinceRow.cancelledQty += ordered;
        provinceRow.returnedRequestedQty += requestedForItem;
        provinceRow.returnedReceivedQty += receivedForItem;
      }
      byProvince.set(province, provinceRow);
    }

    // Phân bổ số liệu giao thất bại theo tỉnh và sản phẩm, tách biệt hủy/trả.
    const orderBySn = new Map(orders.map((order) => [clean(order.orderSn), order]));
    const provinceFailedOrders = new Map();
    for (const record of deliveryFailedRecords) {
      const order = orderBySn.get(clean(record.orderSn));
      const province = order ? getProvince(order) : "Không xác định";
      const provinceRow = byProvince.get(province) || {
        province, totalOrders: 0, cancelledOrders: 0, returnedOrders: 0,
        cancelledQty: 0, returnedRequestedQty: 0, returnedReceivedQty: 0,
      };
      provinceRow.deliveryFailedCases = (provinceRow.deliveryFailedCases || 0) + 1;
      provinceRow.deliveryFailedQty = (provinceRow.deliveryFailedQty || 0) +
        (record.items || []).reduce((sum, item) => sum + qty(item.requestedQty || item.requestedShopeeQty), 0);
      const provinceOrderSet = provinceFailedOrders.get(province) || new Set();
      if (clean(record.orderSn)) provinceOrderSet.add(clean(record.orderSn));
      provinceFailedOrders.set(province, provinceOrderSet);
      byProvince.set(province, provinceRow);

      for (const failedItem of record.items || []) {
        const productRow = [...byProduct.values()].find((candidate) =>
          clean(candidate.itemId) === clean(failedItem.itemId) &&
          (!clean(failedItem.modelId) || clean(candidate.modelId) === clean(failedItem.modelId)));
        if (productRow) {
          productRow.deliveryFailedQty = (productRow.deliveryFailedQty || 0) +
            qty(failedItem.requestedQty || failedItem.requestedShopeeQty);
        }
      }
    }

    const products = [...byProduct.values()].map((row) => ({
      ...row,
      successfulQty: qty(row.successfulQty),
      netSoldQty: Math.max(0, row.orderedQty - row.cancelledQty),
      returnRate: rate(row.returnedRequestedQty, Math.max(0, row.orderedQty - row.cancelledQty)),
      deliveryFailedQty: qty(row.deliveryFailedQty),
    })).sort((a, b) => b.cancelledQty + b.returnedRequestedQty - (a.cancelledQty + a.returnedRequestedQty));

    const provinces = [...byProvince.values()].map((row) => ({
      ...row,
      cancellationRate: rate(row.cancelledOrders, row.totalOrders),
      returnRate: rate(row.returnedOrders, row.totalOrders),
      deliveryFailedCases: qty(row.deliveryFailedCases),
      deliveryFailedOrders: qty(provinceFailedOrders.get(row.province)?.size),
      deliveryFailedQty: qty(row.deliveryFailedQty),
      successfulOrders: qty(row.successfulOrders),
      deliveredSuccessfullyQty: qty(row.deliveredSuccessfullyQty),
      outcomeRate: rate(row.cancelledOrders + row.returnedOrders, row.totalOrders),
    })).sort((a, b) => (b.cancelledOrders + b.returnedOrders) - (a.cancelledOrders + a.returnedOrders));

    const buyers = [...byBuyer.values()].map((row) => ({
      ...row,
      cancellationRate: rate(row.cancelledOrders, row.totalOrders),
      returnRate: rate(row.returnedOrders, row.totalOrders),
    })).sort((a, b) => (b.cancelledOrders + b.returnedOrders) - (a.cancelledOrders + a.returnedOrders));

    return res.json({
      success: true,
      data: {
        totals: {
          totalOrders: orders.length,
          cancelledOrders,
          returnedOrders,
          successfulOrders,
          orderedQty,
          cancelledQty,
          deliveredSuccessfullyQty,
          netSoldQty: Math.max(0, orderedQty - cancelledQty),
          returnedRequestedQty,
          returnedReceivedQty,
          returnCases: activeReturns.length,
          cancelledCases: cancelledOrders,
          deliveryFailedCases: deliveryFailedRecords.length,
          deliveryFailedOrders: failedOrderSns.size,
          deliveryFailedPackages: failedPackageSns.size,
          deliveryFailedQty,
          receivedPendingInspectionCases,
        },
        cancellationRate: rate(cancelledOrders, orders.length),
        returnRate: rate(returnedOrders, orders.length),
        provinceStats: provinces,
        buyerStats: buyers,
        productStats: products,
        receivedPendingInspectionDetails: receivedPendingInspectionRecords.map((record) => ({
          returnSn: record.returnSn,
          orderSn: record.orderSn,
          status: record.status,
          shopeeReturnStatus: record.shopeeReturnStatus,
          requestedQty: (record.items || []).reduce((sum, item) => sum + qty(item.requestedQty), 0),
        })),
        returnStatusAudit: activeReturns.reduce((acc, record) => {
          const status = clean(record.status || record.shopeeReturnStatus || record.shopeeStatus) || "UNKNOWN";
          acc[status] = (acc[status] || 0) + 1;
          return acc;
        }, {}),
        period: { fromDate: start, toDate: end },
        shopId,
      },
    });
  } catch (error) {
    console.error("ORDER OUTCOME ANALYTICS:", error);
    return res.status(500).json({ success: false, message: "Không thể tải thống kê hủy/trả hàng." });
  }
};


// =====================================================
// PRODUCT ORDER DETAILS
// GET /admin/order-outcomes/products/orders
// =====================================================
exports.getProductOrderDetails = async (req, res) => {
  try {
    const shopId = clean(req.query.shopId || req.query.shop_id);
    if (!shopId) return res.status(400).json({ success: false, message: "Vui lòng chọn shop Shopee." });

    const itemId = clean(req.query.itemId);
    const modelId = clean(req.query.modelId);
    const productId = clean(req.query.productId);
    const sku = clean(req.query.itemSku);
    if (!itemId && !productId && !sku) {
      return res.status(400).json({ success: false, message: "Thiếu định danh sản phẩm." });
    }

    const fromDate = req.query.fromDate ? new Date(req.query.fromDate) : new Date(new Date().getFullYear(), 0, 1);
    const toDate = req.query.toDate ? new Date(new Date(req.query.toDate).setHours(23, 59, 59, 999)) : new Date();
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
      return res.status(400).json({ success: false, message: "Khoảng ngày không hợp lệ." });
    }

    const itemMatch = {};
    if (itemId) itemMatch.itemId = itemId;
    if (modelId) itemMatch.modelId = modelId;
    if (productId) itemMatch.productId = productId;
    if (sku) itemMatch.$or = [{ variationSku: sku }, { itemSku: sku }];
    const orderQuery = {
      shopId,
      createTime: { $gte: fromDate, $lte: toDate },
      items: { $elemMatch: itemMatch },
    };
    const keyword = clean(req.query.keyword);
    if (keyword) orderQuery.orderSn = { $regex: escapeRegex(keyword), $options: "i" };

    const orders = await ShopeeOrder.find(orderQuery)
      .select("shopId orderSn orderStatus createTime items")
      .sort({ createTime: -1 })
      .lean();
    const orderSns = orders.map((order) => clean(order.orderSn)).filter(Boolean);
    const returnRecords = orderSns.length ? await ShopeeReturn.find({
      shopId,
      orderSn: { $in: orderSns },
      returnType: { $in: ["CUSTOMER_RETURN", "DELIVERY_FAILED"] },
    }).select("orderSn returnSn returnType status shopeeReturnStatus shopeeStatus refundAmount items").lean() : [];

    const recordsByOrder = new Map();
    for (const record of returnRecords) {
      const key = clean(record.orderSn);
      if (!recordsByOrder.has(key)) recordsByOrder.set(key, []);
      recordsByOrder.get(key).push(record);
    }

    const terminalStatuses = ["CANCELLED", "CANCEL", "REJECTED", "REQUEST_CANCELLED", "CANCELLED_BY_BUYER"];
    const rows = [];
    for (const order of orders) {
      const matchingItems = (order.items || []).filter((item) =>
        (!itemId || clean(item.itemId) === itemId) &&
        (!modelId || clean(item.modelId) === modelId) &&
        (!productId || clean(item.productId) === productId) &&
        (!sku || clean(item.variationSku || item.itemSku) === sku)
      );
      for (const item of matchingItems) {
        const records = recordsByOrder.get(clean(order.orderSn)) || [];
        const customerReturns = records.filter((record) => {
          if (record.returnType !== "CUSTOMER_RETURN") return false;
          const statuses = [record.status, record.shopeeReturnStatus, record.shopeeStatus].map((v) => clean(v).toUpperCase());
          return !statuses.some((status) => terminalStatuses.includes(status));
        });
        const deliveryFailures = records.filter((record) => record.returnType === "DELIVERY_FAILED");
        const matchingReturnItems = customerReturns.flatMap((record) =>
          (record.items || []).filter((returnedItem) => matchesReturnItem(item, returnedItem)).map((returnedItem) => ({ record, item: returnedItem }))
        );
        const matchingFailedItems = deliveryFailures.flatMap((record) =>
          (record.items || []).filter((failedItem) => matchesReturnItem(item, failedItem)).map((failedItem) => ({ record, item: failedItem }))
        );
        const orderedQty = qty(item.quantity);
        const returnedReceivedRaw = Math.max(qty(item.returnedQty), matchingReturnItems.reduce((sum, entry) => sum + qty(entry.item.receivedQty), 0));
        const returnedRequestedRaw = Math.max(returnedReceivedRaw, matchingReturnItems.reduce((sum, entry) => sum + qty(entry.item.requestedQty || entry.item.requestedShopeeQty), 0));
        const returnedRequestedQty = Math.min(orderedQty, returnedRequestedRaw);
        const returnedReceivedQty = Math.min(returnedRequestedQty, returnedReceivedRaw);
        const deliveryFailedQty = Math.min(orderedQty, matchingFailedItems.reduce((sum, entry) => sum + qty(entry.item.requestedQty || entry.item.requestedShopeeQty), 0));
        const refundAmount = customerReturns.reduce((sum, record) => sum + qty(record.refundAmount), 0);
        const cancelled = isCancelled(order.orderStatus);
        const status = cancelled ? "CANCELLED" : returnedRequestedQty > 0 ? (refundAmount > 0 ? "REFUNDED" : "RETURNED") : deliveryFailedQty > 0 ? "DELIVERY_FAILED" : clean(order.orderStatus).toUpperCase() || "UNKNOWN";
        const requestedRecords = [...new Map(matchingReturnItems.map((entry) => [entry.record.returnSn, entry.record])).values()];
        rows.push({
          orderSn: clean(order.orderSn),
          createTime: order.createTime,
          orderStatus: clean(order.orderStatus),
          productName: clean(item.itemName) || "Sản phẩm chưa có tên",
          modelName: clean(item.modelName),
          itemSku: clean(item.variationSku || item.itemSku),
          quantity: orderedQty,
          unitPrice: qty(item.unitPrice),
          totalPrice: qty(item.totalPrice || item.unitPrice * orderedQty),
          cancelledQty: cancelled ? orderedQty : 0,
          returnedRequestedQty,
          returnedReceivedQty,
          deliveryFailedQty,
          refundAmount,
          returnSns: requestedRecords.map((record) => record.returnSn).filter(Boolean),
          returnStatus: requestedRecords.map((record) => clean(record.shopeeReturnStatus || record.status)).filter(Boolean).join(", "),
          status,
        });
      }
    }

    const filterStatus = clean(req.query.status).toUpperCase();
    const filtered = rows.filter((row) => {
      if (filterStatus === "COMPLETED") return isDeliveredSuccessfully(row.orderStatus);
      if (filterStatus === "CANCELLED") return row.cancelledQty > 0;
      if (filterStatus === "RETURNED") return row.returnedRequestedQty > 0;
      if (filterStatus === "RETURN_RECEIVED") return row.returnedReceivedQty > 0;
      if (filterStatus === "REFUNDED") return row.returnedRequestedQty > 0 && row.refundAmount > 0;
      if (filterStatus === "DELIVERY_FAILED") return row.deliveryFailedQty > 0;
      return true;
    });
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const total = filtered.length;
    const pageRows = filtered.slice((page - 1) * limit, page * limit);

    return res.json({
      success: true,
      data: pageRows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      totals: {
        quantity: filtered.reduce((sum, row) => sum + row.quantity, 0),
        cancelledQty: filtered.reduce((sum, row) => sum + row.cancelledQty, 0),
        returnedRequestedQty: filtered.reduce((sum, row) => sum + row.returnedRequestedQty, 0),
        returnedReceivedQty: filtered.reduce((sum, row) => sum + row.returnedReceivedQty, 0),
        deliveryFailedQty: filtered.reduce((sum, row) => sum + row.deliveryFailedQty, 0),
        refundAmount: filtered.reduce((sum, row) => sum + row.refundAmount, 0),
      },
    });
  } catch (error) {
    console.error("PRODUCT ORDER DETAILS:", error);
    return res.status(500).json({ success: false, message: "Không thể tải chi tiết đơn hàng theo sản phẩm." });
  }
};
