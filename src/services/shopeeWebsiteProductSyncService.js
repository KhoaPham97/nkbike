const { Product } = require("../models/products");
const ShopeeSkuMapping = require("../models/ShopeeSkuMapping");
const ShopeeShop = require("../models/ShopeeShop");
const { callShopeeShopApi } = require("./shopeeService");
const productService = require("./shopeeProductManagementService");
const { runShopeeStockSync } = require("./shopeeStockSyncService");

const DEFAULT_FIELDS = ["title", "description", "classifications", "stock"];
const ALLOWED_FIELDS = new Set([
  ...DEFAULT_FIELDS,
  "images",
  "brand",
  "attributes",
  "weight",
  "dimension",
]);

const text = (value) => String(value ?? "").trim();
const normalizeSku = (value) => text(value).toUpperCase();
const asNumber = (value) => Math.max(0, Math.floor(Number(value) || 0));

function getVariant(product, code) {
  const matches = (product.variants || []).filter(
    (variant) => text(variant.variantCode) === text(code),
  );
  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? `Mã biến thể ${code} bị trùng trong sản phẩm website.`
        : `Không tìm thấy biến thể ${code} trên website.`,
    );
  }
  return matches[0];
}

function buildClassificationPlan(detail, mappings, productsById) {
  if (!detail.hasModel || !Array.isArray(detail.tierVariation) || !detail.tierVariation.length) {
    return { status: "not_applicable", changes: [], tierVariation: null, modelList: null };
  }

  const tiers = detail.tierVariation;
  const modelById = new Map((detail.models || []).map((model) => [String(model.modelId), model]));
  const desiredByTier = tiers.map(() => new Map());
  const problems = [];

  for (const mapping of mappings) {
    const model = modelById.get(String(mapping.modelId));
    const product = productsById.get(String(mapping.productId));
    if (!model || !product) {
      problems.push(`Thiếu model hoặc sản phẩm cho modelId ${mapping.modelId}.`);
      continue;
    }
    const variant = getVariant(product, mapping.variantCode);
    const indexes = Array.isArray(model.tierIndex) ? model.tierIndex : [];
    const values = tiers.length === 1
      ? [text(variant.name)]
      : text(variant.name).split(",").map((part) => part.trim());

    if (indexes.length !== tiers.length || values.length !== tiers.length || values.some((value) => !value)) {
      problems.push(`Không thể tách tên phân loại "${variant.name}" thành ${tiers.length} tầng.`);
      continue;
    }

    indexes.forEach((optionIndex, tierIndex) => {
      const current = desiredByTier[tierIndex].get(Number(optionIndex));
      if (current && current !== values[tierIndex]) {
        problems.push(`Tên phân loại ánh xạ không thống nhất tại tầng ${tierIndex + 1}, lựa chọn ${optionIndex}.`);
      } else {
        desiredByTier[tierIndex].set(Number(optionIndex), values[tierIndex]);
      }
    });
  }

  const nextTiers = tiers.map((tier, tierIndex) => {
    const options = (tier.option_list || []).map((option, optionIndex) => {
      const nextName = desiredByTier[tierIndex].get(optionIndex);
      return {
        ...option,
        option: nextName || option.option,
      };
    });
    if (desiredByTier[tierIndex].size !== (tier.option_list || []).length) {
      problems.push(`Chưa có ánh xạ cho toàn bộ lựa chọn ở tầng ${tierIndex + 1}.`);
    }
    return { ...tier, option_list: options };
  });

  if (problems.length) {
    return { status: "manual_review", message: [...new Set(problems)].join(" "), changes: [], tierVariation: null, modelList: null };
  }

  const changes = [];
  nextTiers.forEach((tier, tierIndex) => {
    (tier.option_list || []).forEach((option, optionIndex) => {
      const before = tiers[tierIndex]?.option_list?.[optionIndex]?.option || "";
      if (before !== option.option) {
        changes.push({ tier: tier.name, from: before, to: option.option });
      }
    });
  });

  return {
    status: changes.length ? "ready" : "unchanged",
    changes,
    tierVariation: nextTiers.map((tier) => ({
      name: tier.name,
      option_list: (tier.option_list || []).map((option) => ({
        option: option.option,
        ...(option.image?.image_id ? { image: { image_id: option.image.image_id } } : {}),
      })),
    })),
    modelList: (detail.models || []).map((model) => ({
      model_id: Number(model.modelId),
      tier_index: model.tierIndex,
    })),
  };
}

async function buildPreview({ shopId, itemIds, fields = DEFAULT_FIELDS }) {
  const normalizedShopId = text(shopId);
  if (!/^\d+$/.test(normalizedShopId)) throw new Error("shopId không hợp lệ.");
  if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > 50) {
    throw new Error("Chọn từ 1 đến 50 sản phẩm Shopee.");
  }
  const selectedFields = [...new Set(fields)].filter((field) => ALLOWED_FIELDS.has(field));
  if (!selectedFields.length) throw new Error("Chưa chọn trường cần đồng bộ.");

  const shop = await ShopeeShop.findOne({ shopId: normalizedShopId, status: "connected" }).lean();
  if (!shop) throw new Error("Gian hàng Shopee chưa kết nối.");

  const ids = [...new Set(itemIds.map(String))];
  const mappings = await ShopeeSkuMapping.find({
    shopId: normalizedShopId,
    itemId: { $in: ids },
    isActive: true,
  }).lean();

  const grouped = new Map();
  mappings.forEach((mapping) => {
    const list = grouped.get(String(mapping.itemId)) || [];
    list.push(mapping);
    grouped.set(String(mapping.itemId), list);
  });

  const productIds = [...new Set(mappings.map((mapping) => String(mapping.productId)))];
  const products = await Product.find({ _id: { $in: productIds } })
    .select("title description detail images thumbnail brand category variants type")
    .lean();
  const productsById = new Map(products.map((product) => [String(product._id), product]));

  const results = [];
  for (const itemId of ids) {
    const itemMappings = grouped.get(itemId) || [];
    const row = { itemId, status: "blocked", fields: {}, mappingCount: itemMappings.length, warnings: [] };
    try {
      if (!itemMappings.length) throw new Error("Sản phẩm chưa có ánh xạ SKU đang hoạt động.");
      const productIdsForItem = [...new Set(itemMappings.map((mapping) => String(mapping.productId)))];
      if (productIdsForItem.length !== 1) throw new Error("Một sản phẩm Shopee đang ánh xạ tới nhiều sản phẩm website; cần kiểm tra thủ công.");
      const product = productsById.get(productIdsForItem[0]);
      if (!product) throw new Error("Không tìm thấy sản phẩm website đã ánh xạ.");

      for (const mapping of itemMappings) {
        const variant = getVariant(product, mapping.variantCode);
        const expectedSku = normalizeSku(mapping.variationSku || mapping.itemSku);
        const websiteSku = normalizeSku(variant.sku);
        if (!expectedSku || !websiteSku || expectedSku !== websiteSku) {
          throw new Error(`SKU không khớp ở ${mapping.variantCode}: Shopee=${expectedSku || "(trống)"}, website=${websiteSku || "(trống)"}.`);
        }
      }

      const detail = await productService.getShopeeProductDetail(normalizedShopId, itemId);
      row.productId = String(product._id);
      row.websiteTitle = text(product.title);
      if (selectedFields.includes("title") && !row.websiteTitle) {
        throw new Error("Sản phẩm website chưa có tên; không thể đồng bộ tiêu đề rỗng.");
      }
      row.shopeeTitle = text(detail.itemName);
      row.websiteDescription = text(product.description || product.detail);
      row.shopeeDescription = text(detail.description);
      row.status = "ready";

      if (selectedFields.includes("title")) row.fields.title = { from: row.shopeeTitle, to: row.websiteTitle, changed: row.shopeeTitle !== row.websiteTitle };
      if (selectedFields.includes("description")) {
        if (String(detail.descriptionType || "").toLowerCase() === "extended") {
          row.fields.description = { changed: false, skipped: true, reason: "Mô tả mở rộng được bảo vệ để tránh mất ảnh và bố cục." };
        } else {
          row.fields.description = { from: row.shopeeDescription, to: row.websiteDescription, changed: row.shopeeDescription !== row.websiteDescription };
        }
      }
      if (selectedFields.includes("classifications")) {
        const plan = buildClassificationPlan(detail, itemMappings, productsById);
        row.fields.classifications = { status: plan.status, changes: plan.changes, message: plan.message || "" };
        row.classificationPlan = plan;
      }
      if (selectedFields.includes("stock")) {
        row.fields.stock = itemMappings.map((mapping) => {
          const variant = getVariant(product, mapping.variantCode);
          const available = Math.max(0, asNumber(variant.qty) - asNumber(variant.reservedQty));
          return {
            modelId: String(mapping.modelId || "0"),
            variantCode: mapping.variantCode,
            availableEstimate: Math.floor(available / Math.max(1, Number(mapping.quantityMultiplier) || 1)),
            note: "Số tồn chính thức sẽ được tính lại và đối soát lô bởi quy trình đồng bộ tồn kho hiện có khi thực thi.",
          };
        });
      }

      const unsupported = selectedFields.filter((field) => ["images", "brand", "attributes", "weight", "dimension"].includes(field));
      if (unsupported.length) row.warnings.push(`Chưa triển khai ghi dữ liệu Shopee cho trường tùy chọn: ${unsupported.join(", ")}.`);
    } catch (error) {
      row.status = "blocked";
      row.error = error.message || "Không thể đối chiếu sản phẩm.";
    }
    results.push(row);
  }

  return {
    shopId: normalizedShopId,
    fields: selectedFields,
    total: results.length,
    ready: results.filter((row) => row.status === "ready").length,
    blocked: results.filter((row) => row.status === "blocked").length,
    results,
  };
}

async function applySync({ shopId, itemIds, fields = DEFAULT_FIELDS }) {
  const preview = await buildPreview({ shopId, itemIds, fields });
  const selectedFields = preview.fields;
  const itemResults = [];

  for (const row of preview.results) {
    if (row.status !== "ready") {
      itemResults.push({ itemId: row.itemId, status: "blocked", message: row.error });
      continue;
    }
    const result = { itemId: row.itemId, status: "success", updates: [] };
    try {
      if (selectedFields.includes("title") && row.fields.title?.changed) {
        await productService.updateShopeeProductInfo(shopId, row.itemId, { itemName: row.fields.title.to });
        result.updates.push("title");
      }
      if (selectedFields.includes("description") && row.fields.description?.changed && !row.fields.description?.skipped) {
        await productService.updateShopeeProductInfo(shopId, row.itemId, { description: row.fields.description.to });
        result.updates.push("description");
      }
      if (selectedFields.includes("classifications")) {
        const plan = row.classificationPlan;
        if (plan?.status === "ready") {
          const response = await callShopeeShopApi({
            shopId: String(shopId),
            path: "/api/v2/product/update_tier_variation",
            method: "POST",
            body: {
              item_id: Number(row.itemId),
              tier_variation: plan.tierVariation,
              model_list: plan.modelList,
            },
          });
          const payload = response?.response || response || {};
          if (payload.error) throw new Error(payload.message || payload.error || "Shopee từ chối cập nhật phân loại.");
          if (payload.failure_list?.length) throw new Error(payload.failure_list[0].failed_reason || "Shopee từ chối cập nhật phân loại.");
          result.updates.push("classifications");
        } else if (plan?.status === "manual_review") {
          result.warnings = [...(result.warnings || []), plan.message];
        }
      }
    } catch (error) {
      result.status = "partial";
      result.message = error.message || "Lỗi cập nhật thông tin.";
    }
    itemResults.push(result);
  }

  let stock = null;
  const eligibleItemIds = preview.results
    .filter((row) => row.status === "ready")
    .map((row) => String(row.itemId));
  if (selectedFields.includes("stock") && eligibleItemIds.length) {
    stock = await runShopeeStockSync({
      trigger: "manual_selected",
      shopId: String(shopId),
      itemIds: eligibleItemIds,
      onlyAllowedStockDeduction: true,
    });
  }

  return {
    success: itemResults.every((item) => item.status === "success") && (!stock || (stock.success && !stock.skipped && Number(stock.failedCount || 0) === 0)),
    itemResults,
    stock,
    unsupportedFields: selectedFields.filter((field) => ["images", "brand", "attributes", "weight", "dimension"].includes(field)),
  };
}

module.exports = { DEFAULT_FIELDS, buildPreview, applySync };
