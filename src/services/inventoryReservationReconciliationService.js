const mongoose = require("mongoose");
const crypto = require("crypto");
const Order = require("../models/orders");
const ShopeeOrder = require("../models/ShopeeOrder");
const { Product } = require("../models/products");
const InventoryBatch = require("../models/InventoryBatch");

const ACTIVE_WEBSITE_STATUSES = ["pending", "confirmed", "shipping"];

const numberOf = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const clean = (value) => String(value || "").trim();

const variantKey = (productId, code, name = "") => {
  const normalizedCode = clean(code).toUpperCase();
  if (normalizedCode) return `${productId}:CODE:${normalizedCode}`;

  const normalizedName = clean(name).toLowerCase();
  return normalizedName
    ? `${productId}:NAME:${normalizedName}`
    : `${productId}:DEFAULT`;
};

/**
 * Rebuild reservation counters from source orders.
 *
 * Website source of truth:
 *   orders.stockReserved === true AND active status.
 * Shopee source of truth:
 *   ShopeeOrder.items[].reservedQty (the service updates this on reserve,
 *   deduction and release).
 *
 * Physical stock and sales quantities are never changed here.
 */
async function reconcileInventoryReservationsUnlocked({ apply = false } = {}) {
  const [products, websiteOrders, shopeeOrders] = await Promise.all([
    Product.find({})
      .select("_id title qty reservedQty variants")
      .lean(),
    Order.find({
      status: { $in: ACTIVE_WEBSITE_STATUSES },
      stockReserved: true,
    })
      .select("_id code status stockReserved items")
      .lean(),
    ShopeeOrder.find({
      "items.reservedQty": { $gt: 0 },
    })
      .select("_id orderSn orderStatus items")
      .lean(),
  ]);

  const productMap = new Map(products.map((product) => [String(product._id), product]));
  const websiteProductTotals = new Map();
  const websiteVariantTotals = new Map();
  const shopeeVariantTotals = new Map();
  const batchReservationTotals = new Map();
  const unmatched = [];
  let websiteReservationLines = 0;
  let shopeeReservationLines = 0;
  let websiteReservationsWithoutBatchAllocation = 0;

  for (const order of websiteOrders) {
    for (const item of order.items || []) {
      const productId = String(item.productId || "");
      const qty = numberOf(item.qty);
      if (!productId || !qty) continue;

      websiteReservationLines += 1;
      websiteProductTotals.set(
        productId,
        (websiteProductTotals.get(productId) || 0) + qty,
      );

      const product = productMap.get(productId);
      const key = variantKey(productId, item.variantCode, item.variantName);
      if (product?.variants?.length) {
        websiteVariantTotals.set(key, (websiteVariantTotals.get(key) || 0) + qty);
      }

      const allocations = Array.isArray(item.reservedBatchAllocations)
        ? item.reservedBatchAllocations
        : [];
      const allocatedQty = allocations.reduce(
        (sum, allocation) => sum + numberOf(allocation.qty),
        0,
      );
      if (Math.abs(allocatedQty - qty) > 0.000001) {
        websiteReservationsWithoutBatchAllocation += 1;
      }
      for (const allocation of allocations) {
        const batchId = String(allocation.batchId || "");
        const allocationQty = numberOf(allocation.qty);
        if (!batchId || !allocationQty) continue;
        batchReservationTotals.set(
          batchId,
          (batchReservationTotals.get(batchId) || 0) + allocationQty,
        );
      }
    }
  }

  for (const order of shopeeOrders) {
    for (const item of order.items || []) {
      const qty = numberOf(item.reservedQty);
      if (!qty) continue;

      const productId = String(item.productId || "");
      const variantCode = clean(item.variantCode);
      if (!productId || !variantCode) {
        unmatched.push({
          source: "shopee",
          orderCode: order.orderSn,
          productId,
          variantCode,
          qty,
          reason: "Thiếu productId hoặc variantCode cho hàng đang giữ",
        });
        continue;
      }

      const status = clean(order.orderStatus).toUpperCase();
      if (status === "CANCELLED" || status === "COMPLETED") {
        unmatched.push({
          source: "shopee",
          orderCode: order.orderSn,
          productId,
          variantCode,
          qty,
          reason: `Đơn ${status} vẫn còn reservedQty; cần xử lý trạng thái kho của đơn trước khi đối soát.`,
        });
      }

      const key = variantKey(productId, variantCode, item.variantName);
      shopeeVariantTotals.set(key, (shopeeVariantTotals.get(key) || 0) + qty);
      shopeeReservationLines += 1;
    }
  }

  const shouldApply = apply && unmatched.length === 0;

  const changedProducts = [];
  let variantsChanged = 0;
  let productCountersChanged = 0;

  for (const sourceProduct of products) {
    const productId = String(sourceProduct._id);
    const nextVariants = (sourceProduct.variants || []).map((variant) => {
      const key = variantKey(productId, variant.variantCode, variant.name);
      const nextReserved =
        (websiteVariantTotals.get(key) || 0) +
        (shopeeVariantTotals.get(key) || 0);

      if (numberOf(variant.reservedQty) !== nextReserved) {
        variantsChanged += 1;
      }

      return {
        ...variant,
        reservedQty: nextReserved,
      };
    });

    // Product-level counter is an aggregate of all variant reservations.
    // For legacy products without variants, retain the product-level source.
    const nextProductReserved = nextVariants.length
      ? nextVariants.reduce((sum, variant) => sum + numberOf(variant.reservedQty), 0)
      : websiteProductTotals.get(productId) || 0;

    const productChanged =
      numberOf(sourceProduct.reservedQty) !== nextProductReserved;
    const variantsChangedForProduct = nextVariants.some((variant, index) =>
      numberOf(sourceProduct.variants?.[index]?.reservedQty) !== numberOf(variant.reservedQty),
    );

    if (productChanged) productCountersChanged += 1;
    if (productChanged || variantsChangedForProduct) {
      changedProducts.push({
        productId,
        title: sourceProduct.title || "",
        oldProductReservedQty: numberOf(sourceProduct.reservedQty),
        newProductReservedQty: nextProductReserved,
        variants: nextVariants
          .map((variant, index) => ({
            variantCode: clean(variant.variantCode),
            variantName: clean(variant.name),
            oldReservedQty: numberOf(sourceProduct.variants?.[index]?.reservedQty),
            newReservedQty: numberOf(variant.reservedQty),
          }))
          .filter((variant) => variant.oldReservedQty !== variant.newReservedQty),
      });

      if (shouldApply) {
        const updateSet = {
          reservedQty: nextProductReserved,
          updated_at: new Date(),
        };
        const arrayFilters = [];

        nextVariants.forEach((variant, index) => {
          const oldReserved = numberOf(sourceProduct.variants?.[index]?.reservedQty);
          const nextReserved = numberOf(variant.reservedQty);
          if (oldReserved === nextReserved) return;

          const identifier = `variant${index}`;
          updateSet[`variants.$[${identifier}].reservedQty`] = nextReserved;

          const code = clean(variant.variantCode);
          if (code) {
            arrayFilters.push({ [`${identifier}.variantCode`]: code });
          } else {
            arrayFilters.push({ [`${identifier}.name`]: clean(variant.name) });
          }
        });

        await Product.updateOne(
          { _id: sourceProduct._id },
          { $set: updateSet },
          arrayFilters.length ? { arrayFilters } : {},
        );
      }
    }
  }

  let batchesChanged = 0;
  let batchesSkipped = false;
  if (websiteReservationsWithoutBatchAllocation === 0) {
    const batches = await InventoryBatch.find({ isActive: true })
      .select("_id reservedQty")
      .lean();
    const operations = [];
    for (const batch of batches) {
      const nextReserved = batchReservationTotals.get(String(batch._id)) || 0;
      if (numberOf(batch.reservedQty) === nextReserved) continue;
      batchesChanged += 1;
      operations.push({
        updateOne: {
          filter: { _id: batch._id },
          update: { $set: { reservedQty: nextReserved } },
        },
      });
    }
    if (shouldApply && operations.length) {
      await InventoryBatch.bulkWrite(operations, { ordered: false });
    }
  } else {
    batchesSkipped = true;
  }

  return {
    success: true,
    applied: shouldApply,
    blocked: apply && unmatched.length > 0,
    summary: {
      productsScanned: products.length,
      productsChanged: changedProducts.length,
      productCountersChanged,
      variantsChanged,
      activeWebsiteOrders: websiteOrders.length,
      activeShopeeOrders: shopeeOrders.length,
      websiteReservationLines,
      shopeeReservationLines,
      batchesChanged,
      batchesSkipped,
      websiteReservationsWithoutBatchAllocation,
      unmatchedReservations: unmatched.length,
    },
    changes: changedProducts,
    unmatched,
  };
}

// Distributed lock: prevents two Backend instances (or the admin button
// and cron) from rebuilding counters at the same time.
async function reconcileInventoryReservations(options = {}) {
  if (options.apply !== true) {
    return reconcileInventoryReservationsUnlocked(options);
  }

  const collection = mongoose.connection.collection("inventory_reservation_locks");
  const lockId = "global";
  const owner = crypto.randomUUID();
  const now = new Date();
  const lockDocument = {
    _id: lockId,
    owner,
    expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
  };

  try {
    try {
      await collection.insertOne(lockDocument);
    } catch (error) {
      if (error?.code !== 11000) throw error;

      const expired = await collection.deleteOne({
        _id: lockId,
        expiresAt: { $lte: now },
      });

      if (!expired.deletedCount) {
        return {
          success: false,
          applied: false,
          blocked: true,
          locked: true,
          summary: {},
          changes: [],
          unmatched: [],
          message: "Một Backend khác đang thực hiện đối soát hàng giữ.",
        };
      }

      // Another process may win the insert after the expired lock is removed.
      await collection.insertOne(lockDocument);
    }

    return await reconcileInventoryReservationsUnlocked(options);
  } finally {
    await collection.deleteOne({ _id: lockId, owner }).catch(() => {});
  }
}

module.exports = {
  reconcileInventoryReservations,
};
