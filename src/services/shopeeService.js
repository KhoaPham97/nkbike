const crypto = require("crypto");
const axios = require("axios");

const ShopeeShop = require("../models/ShopeeShop");

// =====================================================
// 1. CONFIG
// =====================================================

function getShopeeConfig() {
  const partnerId = process.env.SHOPEE_PARTNER_ID;
  const partnerKey = process.env.SHOPEE_PARTNER_KEY;

  if (!partnerId || !partnerKey) {
    throw new Error(
      "Thiếu SHOPEE_PARTNER_ID hoặc SHOPEE_PARTNER_KEY trong .env",
    );
  }

  const defaultBaseUrl = "https://partner.shopeemobile.com";

  return {
    partnerId: Number(partnerId),
    partnerKey: String(partnerKey),

    baseUrl: defaultBaseUrl.replace(
      /\/+$/,
      "",
    ),

    redirectUri: process.env.SHOPEE_REDIRECT_URI,

    timeout: 30000,
  };
}

// =====================================================
// 2. SIGNATURE
// =====================================================

function createSign(baseString, partnerKey) {
  return crypto
    .createHmac("sha256", partnerKey)
    .update(baseString)
    .digest("hex");
}

function createPublicSign(path, timestamp, config) {
  const baseString = String(config.partnerId) + path + String(timestamp);

  return createSign(baseString, config.partnerKey);
}

function createShopSign({ path, timestamp, accessToken, shopId, config }) {
  const baseString =
    String(config.partnerId) +
    path +
    String(timestamp) +
    String(accessToken) +
    String(shopId);

  return createSign(baseString, config.partnerKey);
}

// =====================================================
// 3. AXIOS CLIENT
// =====================================================

function getHttpClient() {
  const config = getShopeeConfig();

  return axios.create({
    baseURL: config.baseUrl,
    timeout: config.timeout,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

function extractShopeeResponse(response) {
  const data = response?.data;

  if (!response) {
    const error = new Error("Không nhận được HTTP response từ Shopee");
    error.httpStatus = null;
    throw error;
  }

  if (!data) {
    const error = new Error("Shopee không trả về dữ liệu");

    error.httpStatus = response.status;
    error.responseData = data;

    throw error;
  }

  if (data.error) {
    const error = new Error(
      data.message || data.msg || String(data.error) || "Shopee API trả về lỗi",
    );

    error.shopeeError = data.error;
    error.shopeeMessage = data.message || data.msg || "";
    error.shopeeRequestId = data.request_id || "";
    error.httpStatus = response.status;
    error.responseData = data;

    throw error;
  }

  return data;
}

// =====================================================
// 4. TẠO URL KẾT NỐI SHOP
//
// GET /api/v2/shop/auth_partner
// =====================================================

async function getShopeeAuthUrl() {
  const config = getShopeeConfig();

  if (!config.redirectUri) {
    throw new Error("Thiếu SHOPEE_REDIRECT_URI trong .env");
  }

  const path = "/api/v2/shop/auth_partner";
  const timestamp = Math.floor(Date.now() / 1000);

  const sign = createPublicSign(path, timestamp, config);

  const url = new URL(config.baseUrl + path);

  url.searchParams.set("partner_id", String(config.partnerId));

  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("sign", sign);
  url.searchParams.set("redirect", config.redirectUri);

  return url.toString();
}

// =====================================================
// 5. LẤY ACCESS TOKEN SAU CALLBACK
//
// POST /api/v2/auth/token/get
// =====================================================

async function exchangeAuthorizationCode({ code, shopId, mainAccountId }) {
  const config = getShopeeConfig();

  const path = "/api/v2/auth/token/get";
  const timestamp = Math.floor(Date.now() / 1000);
  const normalizedShopId = shopId ? String(shopId) : "";
  const normalizedMainAccountId = mainAccountId ? String(mainAccountId) : "";

  if (Boolean(normalizedShopId) === Boolean(normalizedMainAccountId)) {
    throw new Error("Cần cung cấp chính xác một trong shop_id hoặc main_account_id.");
  }

  // token/get là Public API: chữ ký chỉ gồm partner_id + path + timestamp.
  // Shop account gửi shop_id; Main Account gửi main_account_id.
  const sign = createPublicSign(path, timestamp, config);
  const client = getHttpClient();
  const identity = normalizedMainAccountId
    ? { main_account_id: Number(normalizedMainAccountId) }
    : { shop_id: Number(normalizedShopId) };

  // Shopee yêu cầu partner_id, timestamp và sign nằm trên QUERY STRING.
  // Body chỉ chứa code và định danh shop/Main Account.
  const response = await client.post(
    path,
    {
      ...identity,
      code: String(code),
    },
    {
      params: {
        partner_id: Number(config.partnerId),
        timestamp,
        sign,
      },
    },
  );

  return extractShopeeResponse(response);
}

// =====================================================
// 6. LƯU TOKEN SHOP
// =====================================================

async function saveShopTokens({
  shopId,
  accessToken,
  refreshToken,
  expireIn,
  rawData,
}) {
  const normalizedShopId = String(shopId);

  const expiresAt = new Date(Date.now() + Number(expireIn || 14400) * 1000);

  const update = {
    shopId: normalizedShopId,
    accessToken,
    refreshToken,
    accessTokenExpiresAt: expiresAt,
    lastTokenUpdatedAt: new Date(),
    lastConnectedAt: new Date(),
    status: "connected",
    ...(rawData?.mainAccountId
      ? { mainAccountId: String(rawData.mainAccountId), authorizationType: "main_account" }
      : {}),
  };

  // Không lưu token thô vào log.
  if (rawData) {
    update.tokenResponse = {
      shopId: normalizedShopId,
      expireIn: Number(expireIn || 14400),
    };
  }

  const shop = await ShopeeShop.findOneAndUpdate(
    { shopId: normalizedShopId },
    { $set: update },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
    },
  );

  return shop;
}

// =====================================================
// 7. CALLBACK SHOPEE
// =====================================================

async function handleShopeeCallback(query = {}) {
  const {
    code,
    shop_id: shopId,
    main_account_id: mainAccountId,
    error,
    message,
  } = query;

  if (error) {
    throw new Error(message || error || "Người dùng từ chối kết nối Shopee");
  }

  if (!code || (Boolean(shopId) === Boolean(mainAccountId))) {
    throw new Error("Callback Shopee cần code và chính xác một trong shop_id hoặc main_account_id.");
  }

  const tokenResponse = await exchangeAuthorizationCode({
    code,
    shopId,
    mainAccountId,
  });

  // Một số lớp proxy/SDK bọc payload trong response; chuẩn hóa trước
  // khi đọc token và danh sách gian hàng.
  const tokenData = tokenResponse?.response || tokenResponse;
  const accessToken = tokenData?.access_token;
  const refreshToken = tokenData?.refresh_token;

  if (!accessToken || !refreshToken) {
    throw new Error(
      "Shopee không trả về access_token hoặc refresh_token hợp lệ sau khi đổi authorization code.",
    );
  }

  // Main Account trả về shop_id_list (mảng ID số). Shop authorization
  // thông thường trả shop_id đơn. Luôn ưu tiên danh sách Shopee trả về,
  // sau đó mới fallback về shop_id của callback cho luồng shop thường.
  const normalizeShopId = (value) => {
    if (value && typeof value === "object") {
      value = value.shop_id ?? value.shopId ?? value.id;
    }
    const id = String(value ?? "").trim();
    return /^\d+$/.test(id) ? id : "";
  };

  const authorizedShopIds = Array.isArray(tokenData.shop_id_list)
    ? tokenData.shop_id_list.map(normalizeShopId).filter(Boolean)
    : [];

  const callbackShopId = normalizeShopId(shopId);
  const responseShopId = normalizeShopId(tokenData.shop_id);
  const shopIds = [...new Set(
    authorizedShopIds.length
      ? authorizedShopIds
      : [responseShopId || callbackShopId].filter(Boolean),
  )];

  // Không được nhầm main_account_id thành shop_id. Nếu Shopee không trả
  // shop_id_list cho Main Account thì báo lỗi rõ ràng để callback không
  // hiển thị thành công giả.
  if (!shopIds.length) {
    throw new Error(
      mainAccountId
        ? "Shopee xác thực Main Account nhưng không trả về shop_id_list. Không có gian hàng nào được lưu."
        : "Shopee không trả về shop_id hợp lệ; không có gian hàng nào được lưu.",
    );
  }

  const savedShops = [];
  for (const authorizedShopId of shopIds) {
    const savedShop = await saveShopTokens({
      shopId: authorizedShopId,
      accessToken,
      refreshToken,
      expireIn: tokenData.expire_in,
      rawData: mainAccountId ? { mainAccountId } : null,
    });
    if (!savedShop || String(savedShop.shopId) !== authorizedShopId) {
      throw new Error(`Không xác nhận được việc lưu gian hàng Shopee ${authorizedShopId} vào database.`);
    }
    savedShops.push(savedShop);
  }

  if (savedShops.length !== shopIds.length) {
    throw new Error("Số gian hàng lưu được không khớp số gian hàng Shopee đã cấp quyền.");
  }

  console.info("[SHOPEE OAUTH] Authorized shops persisted", {
    authorizationType: mainAccountId ? "main_account" : "shop",
    mainAccountId: mainAccountId ? String(mainAccountId) : null,
    callbackShopId: callbackShopId || null,
    authorizedShopIds: shopIds,
    savedShopIds: savedShops.map((shop) => String(shop.shopId)),
  });

  return {
    success: true,
    shopId: shopIds[0],
    shopIds,
    message: "Kết nối thành công " + shopIds.length + " gian hàng Shopee",
    shops: savedShops,
  };
}

// =====================================================
// 8. LẤY SHOP KÈM TOKEN
// =====================================================

async function getShopWithTokens(shopId) {
  const shop = await ShopeeShop.findOne({
    shopId: String(shopId),
  }).select("+accessToken +refreshToken");

  if (!shop) {
    throw new Error(`Không tìm thấy shop Shopee ${shopId}`);
  }

  if (!shop.refreshToken) {
    throw new Error("Shop chưa có refresh token. Hãy kết nối lại Shopee.");
  }

  return shop;
}

// =====================================================
// 9. REFRESH ACCESS TOKEN
//
// POST /api/v2/auth/access_token/get
//
// Refresh token Shopee có thể được thay mới sau mỗi lần
// refresh. Phải lưu refresh_token mới nhận được.
// =====================================================

async function refreshShopeeAccessToken(shopId) {
  const config = getShopeeConfig();

  const normalizedShopId = String(shopId);
  const shop = await getShopWithTokens(normalizedShopId);

  if (!shop.refreshToken) {
    throw new Error("Shop không có refresh token");
  }

  const path = "/api/v2/auth/access_token/get";
  const timestamp = Math.floor(Date.now() / 1000);

  // REFRESH TOKEN là Public API.
  // Chỉ ký partner_id + path + timestamp.
  const sign = createPublicSign(path, timestamp, config);

  const client = getHttpClient();

  const response = await client.post(
    path,
    {
      partner_id: Number(config.partnerId),
      shop_id: Number(normalizedShopId),
      refresh_token: shop.refreshToken,
      timestamp,
      sign,
    },
    {
      params: {
        partner_id: Number(config.partnerId),
        timestamp,
        sign,
      },
    },
  );
  const tokenData = extractShopeeResponse(response);

  if (!tokenData.access_token || !tokenData.refresh_token) {
    throw new Error("Shopee không trả về access_token hoặc refresh_token mới");
  }

  const expiresAt = new Date(
    Date.now() + Number(tokenData.expire_in || 14400) * 1000,
  );

  // Shopee cấp refresh_token mới sau mỗi lần refresh.
  shop.accessToken = tokenData.access_token;
  shop.refreshToken = tokenData.refresh_token;
  shop.accessTokenExpiresAt = expiresAt;
  shop.lastTokenUpdatedAt = new Date();

  await shop.save();

  return {
    success: true,
    shopId: normalizedShopId,
    accessTokenExpiresAt: expiresAt,
  };
}

// =====================================================
// 10. ĐẢM BẢO ACCESS TOKEN CÒN HẠN
// =====================================================

async function getValidShopToken(shopId) {
  let shop = await getShopWithTokens(shopId);

  const expiresAt = shop.accessTokenExpiresAt
    ? new Date(shop.accessTokenExpiresAt).getTime()
    : 0;

  const shouldRefresh =
    !shop.accessToken || !expiresAt || expiresAt <= Date.now() + 5 * 60 * 1000;

  if (shouldRefresh) {
    await refreshShopeeAccessToken(shopId);

    shop = await getShopWithTokens(shopId);
  }

  return shop;
}

// =====================================================
// 11. GỌI SHOP API CÓ KÝ
// =====================================================

async function callShopeeShopApi({
  shopId,
  path,
  method = "GET",
  params = {},
  body = {},
  responseType,
}) {
  const config = getShopeeConfig();

  if (
    !Number.isSafeInteger(Number(config.partnerId)) ||
    Number(config.partnerId) <= 0
  ) {
    throw new Error("SHOPEE_PARTNER_ID không hợp lệ");
  }

  if (!config.partnerKey) {
    throw new Error("Thiếu SHOPEE_PARTNER_KEY");
  }

  if (!shopId || !Number.isSafeInteger(Number(shopId))) {
    throw new Error("shopId không hợp lệ");
  }

  if (!path || !path.startsWith("/api/v2/")) {
    throw new Error("Shopee API path không hợp lệ");
  }

  const normalizedShopId = String(shopId);
  const client = getHttpClient();

  async function executeRequest(shop) {
    if (!shop?.accessToken) {
      throw new Error("Shop chưa có access token");
    }

    const timestamp = Math.floor(Date.now() / 1000);

    const sign = createShopSign({
      path,
      timestamp,
      accessToken: shop.accessToken,
      shopId: normalizedShopId,
      config,
    });

    const queryParams = {
      ...params,
      partner_id: Number(config.partnerId),
      timestamp,
      access_token: shop.accessToken,
      shop_id: Number(normalizedShopId),
      sign,
    };

    return client.request({
      url: path,
      method,
      params: queryParams,
      data: body,
      ...(responseType ? { responseType } : {}),
    });
  }

  function logShopeeError(error, retry = false) {
    const responseData =
      error?.response?.data ?? error?.responseData ?? error?.data ?? null;

    console.error("========== SHOPEE API ERROR ==========");
    console.error({
      path,
      method,
      shopId: normalizedShopId,
      retry,

      status: error?.response?.status ?? error?.httpStatus ?? null,

      error: responseData?.error ?? error?.shopeeError ?? error?.code ?? null,

      message:
        responseData?.message ??
        responseData?.msg ??
        error?.message ??
        String(error),

      requestId: responseData?.request_id ?? error?.shopeeRequestId ?? null,

      axiosCode: error?.code || null,
      axiosCause: error?.cause?.message || null,

      responseData,
    });
    console.error("======================================");
  }

  function isTokenError(error) {
    const responseData = error?.response?.data ?? error?.responseData ?? {};

    const errorText = [
      responseData.error,
      responseData.message,
      responseData.msg,
      error?.shopeeError,
      error?.message,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return (
      errorText.includes("access_token") ||
      errorText.includes("accesstoken") ||
      errorText.includes("token_expired") ||
      errorText.includes("invalid_token") ||
      errorText.includes("token expired") ||
      errorText.includes("invalid access token") ||
      errorText.includes("shop_auth")
    );
  }
  // Lấy token còn hạn.
  let shop = await getValidShopToken(normalizedShopId);

  try {
    const response = await executeRequest(shop);
    if (responseType) return { data: response.data, headers: response.headers, status: response.status };
    return extractShopeeResponse(response);
  } catch (error) {
    logShopeeError(error);

    // Không phải lỗi token: trả lỗi ngay.
    if (!isTokenError(error)) {
      throw error;
    }

    console.warn(
      `[SHOPEE] Token có thể hết hạn. Đang refresh shop ${normalizedShopId}...`,
    );

    try {
      // Refresh token và tải lại token mới từ database.
      await refreshShopeeAccessToken(normalizedShopId);

      shop = await getShopWithTokens(normalizedShopId);

      // Thử lại đúng một lần.
      const retryResponse = await executeRequest(shop);

      if (responseType) return { data: retryResponse.data, headers: retryResponse.headers, status: retryResponse.status };
      const result = extractShopeeResponse(retryResponse);

      console.log(
        `[SHOPEE] Retry thành công: ${path}, shop ${normalizedShopId}`,
      );

      return result;
    } catch (retryError) {
      logShopeeError(retryError, true);
      throw retryError;
    }
  }
}

async function getShopeeOrderDetails(shopId, orderSnList) {
  if (!Array.isArray(orderSnList) || orderSnList.length === 0) {
    return [];
  }

  const path = "/api/v2/order/get_order_detail";

  // Shopee giới hạn tối đa 50 đơn mỗi lần gọi.
  const chunks = [];

  for (let i = 0; i < orderSnList.length; i += 50) {
    chunks.push(orderSnList.slice(i, i + 50));
  }

  const allDetails = [];

  const responseOptionalFields = [
    "buyer_user_id",
    "buyer_username",
    "recipient_address",
    "item_list",
    "total_amount",
    "payment_method",
    "pay_time",
    "package_list",
    "shipping_carrier",
    "actual_shipping_fee",
    "estimated_shipping_fee",
    "buyer_payment_method",
    "dropshipper",
    "dropshipper_phone",
    "note",
    "note_update_time",
  ].join(",");

  for (const chunk of chunks) {
    const data = await callShopeeShopApi({
      shopId,
      path,
      method: "GET",
      params: {
        order_sn_list: chunk.join(","),
        response_optional_fields: responseOptionalFields,
      },
    });

    const result = data.response || data;

    const details = result.order_list || [];

    allDetails.push(...details);
  }

  return allDetails;
}

// =====================================================
// 12. LẤY DANH SÁCH ĐƠN HÀNG
//
// GET /api/v2/order/get_order_list
//
// Chỉ lấy danh sách order_sn và thông tin cơ bản.
// Không lưu MongoDB.
// Không trừ tồn kho.
// =====================================================


async function getShopeeTrackingNumber(shopId, orderSn, packageNumber = "") {
  const params = { order_sn: String(orderSn) };
  if (packageNumber) params.package_number = String(packageNumber);
  const data = await callShopeeShopApi({
    shopId: String(shopId),
    path: "/api/v2/logistics/get_tracking_number",
    method: "GET",
    params,
  });
  const response = data.response || data;
  return String(response.tracking_number || response.trackingNumber || "").trim();
}

async function getShopeeOrders({
  shopId,
  timeFrom,
  timeTo,
  pageSize = 50,
  cursor = "",
  timeRangeField = "create_time",
  orderStatus,
}) {
  if (!shopId) {
    throw new Error("Thiếu shopId");
  }

  const from = Number(timeFrom);
  const to = Number(timeTo);

  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from <= 0 ||
    to <= 0 ||
    from > to
  ) {
    throw new Error("Khoảng thời gian không hợp lệ");
  }

  if (!["create_time", "update_time"].includes(timeRangeField)) {
    throw new Error("timeRangeField chỉ được là create_time hoặc update_time");
  }

  const limit = Math.min(Math.max(Number(pageSize) || 50, 1), 100);

  const params = {
    time_range_field: timeRangeField,
    time_from: from,
    time_to: to,
    page_size: limit,
    cursor: String(cursor || ""),
  };

  if (orderStatus) {
    params.order_status = orderStatus;
  }

  // ==========================================
  // BƯỚC 1: LẤY DANH SÁCH ĐƠN
  // ==========================================

  const listData = await callShopeeShopApi({
    shopId,
    path: "/api/v2/order/get_order_list",
    method: "GET",
    params,
  });

  const listResult = listData.response || listData;

  const orderList = listResult.order_list || [];

  // ==========================================
  // BƯỚC 2: LẤY DANH SÁCH order_sn
  // ==========================================

  const orderSnList = orderList.map((order) => order.order_sn).filter(Boolean);

  // ==========================================
  // BƯỚC 3: LẤY CHI TIẾT ĐƠN HÀNG
  // ==========================================

  let detailList = [];

  if (orderSnList.length > 0) {
    detailList = await getShopeeOrderDetails(String(shopId), orderSnList);
  }

  // ==========================================
  // BƯỚC 4: GHÉP THÔNG TIN ĐƠN HÀNG
  // ==========================================

  const detailMap = new Map(
    detailList.map((detail) => [String(detail.order_sn), detail]),
  );

  const mergedOrders = orderList.map((order) => {
    const detail = detailMap.get(String(order.order_sn));

    if (!detail) {
      return order;
    }

    return {
      ...order,
      ...detail,
      // Giữ timestamp gốc từ API danh sách đơn.
      create_time: order.create_time ?? detail.create_time,

      // Ưu tiên thời gian cập nhật mới nhất từ API chi tiết.
      update_time: detail.update_time ?? order.update_time,
    };
  });

  // ==========================================
  // BƯỚC 5: TRẢ KẾT QUẢ
  // ==========================================

  return {
    requestId: listData.request_id || null,

    orderList: mergedOrders,

    detailCount: detailList.length,

    more: Boolean(listResult.more),

    nextCursor: listResult.next_cursor || "",

    raw: {
      orderList: listData,
      orderDetails: detailList,
    },
  };
}
// =====================================================
// 13. LẤY DANH SÁCH SẢN PHẨM SHOPEE
//
// GET /api/v2/product/get_item_list
// GET /api/v2/product/get_item_base_info
// GET /api/v2/product/get_model_list
//
// Không ghi dữ liệu vào MongoDB.
// Không thay đổi tồn kho.
// =====================================================

/**
 * Lấy danh sách item_id theo từng trang.
 */

async function getShopeeItemIds({
  shopId,
  itemStatuses = ["NORMAL"],
  pageSize = 100,
  maxPages = 1000,
}) {
  if (!shopId) {
    throw new Error("Thiếu shopId khi lấy sản phẩm Shopee");
  }

  const statuses = Array.isArray(itemStatuses) ? itemStatuses : [itemStatuses];

  const allItems = new Map();
  const limit = Math.min(Math.max(Number(pageSize) || 100, 1), 100);
  const max = Math.max(Number(maxPages) || 1000, 1);

  for (const status of statuses) {
    let offset = 0;
    let page = 0;

    while (true) {
      if (page >= max) {
        throw new Error(
          `Đã vượt quá giới hạn ${max} trang khi lấy sản phẩm Shopee`,
        );
      }

      const data = await callShopeeShopApi({
        shopId,
        path: "/api/v2/product/get_item_list",
        method: "GET",
        params: {
          offset,
          page_size: limit,
          item_status: status,
        },
      });

      const result = data.response || data;
      const items = result.item || result.item_list || [];

      for (const item of items) {
        if (!item.item_id) continue;

        allItems.set(String(item.item_id), {
          itemId: String(item.item_id),
          itemStatus: item.item_status || status,
          updateTime: item.update_time || null,
        });
      }

      page += 1;

      if (!result.has_next_page) {
        break;
      }

      const nextOffset = Number(result.next_offset);

      if (!Number.isFinite(nextOffset) || nextOffset === offset) {
        throw new Error(
          `Shopee phân trang sản phẩm không hợp lệ tại offset ${offset}`,
        );
      }

      offset = nextOffset;
    }
  }

  return Array.from(allItems.values());
}

/**
 * Lấy thông tin cơ bản của nhiều sản phẩm.
 * Shopee giới hạn tối đa 50 item_id mỗi lần gọi.
 */
async function getShopeeItemBaseInfo(shopId, itemIds) {
  if (!Array.isArray(itemIds) || itemIds.length === 0) {
    return [];
  }

  const chunks = [];

  for (let i = 0; i < itemIds.length; i += 50) {
    chunks.push(itemIds.slice(i, i + 50));
  }

  const allItems = [];

  for (const chunk of chunks) {
    const data = await callShopeeShopApi({
      shopId,
      path: "/api/v2/product/get_item_base_info",
      method: "GET",
      params: {
        item_id_list: chunk.join(","),
        response_optional_fields: [
          "item_sku",
          "model",
          "has_model",
          "description",
          "condition",
          "weight",
          "dimension",
          "image",
          "brand",
        ].join(","),
      },
    });

    const result = data.response || data;
    const items = result.item_list || [];

    allItems.push(...items);
  }

  return allItems;
}

/**
 * Lấy danh sách model/biến thể của một sản phẩm.
 */
async function getShopeeItemModels(shopId, itemId) {
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/product/get_model_list",
    method: "GET",
    params: {
      item_id: Number(itemId),
    },
  });

  const result = data.response || data;

  return {
    tierVariation: result.tier_variation || [],
    models: (result.model || []).map((model) => ({
      modelId: String(model.model_id || ""),
      modelName: model.model_name || "",
      modelSku: model.model_sku || "",
      modelStatus: model.model_status || "",
      tierIndex: model.tier_index || [],
    })),
  };
}

/**
 * Lấy toàn bộ sản phẩm và SKU biến thể của một shop.
 *
 * Kết quả chuẩn hóa:
 * {
 *   itemId,
 *   itemName,
 *   itemSku,
 *   itemStatus,
 *   hasModel,
 *   models: [
 *     {
 *       modelId,
 *       modelName,
 *       modelSku,
 *       modelStatus
 *     }
 *   ]
 * }
 */
async function getShopeeProducts({
  shopId,
  itemStatuses = ["NORMAL"],
  pageSize = 100,
  maxPages = 1000,
  includeModels = true,
}) {
  if (!shopId) {
    throw new Error("Vui lòng chọn shop Shopee.");
  }

  // Bước 1: Lấy toàn bộ ID sản phẩm.
  const itemIdList = await getShopeeItemIds({
    shopId,
    itemStatuses,
    pageSize,
    maxPages,
  });

  if (itemIdList.length === 0) {
    return {
      shopId: String(shopId),
      total: 0,
      products: [],
    };
  }

  // Bước 2: Lấy thông tin cơ bản.
  const baseItems = await getShopeeItemBaseInfo(
    shopId,
    itemIdList.map((item) => item.itemId),
  );

  const statusMap = new Map(
    itemIdList.map((item) => [item.itemId, item.itemStatus]),
  );

  // Bước 3: Lấy SKU model nếu sản phẩm có phân loại.
  const products = [];

  for (const item of baseItems) {
    const itemId = String(item.item_id || "");

    if (!itemId) continue;

    let models = [];
    let tierVariation = [];

    if (includeModels && item.has_model) {
      const modelData = await getShopeeItemModels(shopId, itemId);

      models = modelData.models;
      tierVariation = modelData.tierVariation;
    }

    products.push({
      itemId,
      itemName: item.item_name || "",
      itemSku: item.item_sku || "",
      itemStatus: item.item_status || statusMap.get(itemId) || "",
      hasModel: Boolean(item.has_model),
      models,
      tierVariation,
    });
  }

  return {
    shopId: String(shopId),
    total: products.length,
    products,
  };
}
// =====================================================
// 14. SHOPEE FINANCE / REVENUE
// =====================================================

// Tổng quan tiền chờ và tiền đã quyết toán.
// Đây là snapshot tại thời điểm gọi, không phải báo cáo lịch sử.
async function getShopeeIncomeOverview(shopId, incomeStatus) {
  const params = {};

  if (incomeStatus !== undefined && incomeStatus !== null) {
    params.income_status = Number(incomeStatus);
  }

  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/payment/get_income_overview",
    method: "GET",
    params,
  });

  return data.response || data;
}

// Chi tiết doanh thu theo trạng thái.
// Local shop: 1 = Released, 2 = Pending.
// Released yêu cầu date_from/date_to và tối đa 14 ngày.
async function getShopeeIncomeDetail(
  shopId,
  { incomeStatus, dateFrom, dateTo, pageSize = 100, cursor = "" } = {},
) {
  const status = Number(incomeStatus);

  if (![0, 1, 2].includes(status)) {
    throw new Error("incomeStatus phải là 0, 1 hoặc 2.");
  }

  const size = Math.min(Math.max(Number(pageSize) || 100, 1), 100);

  const params = {
    income_status: status,
    page_size: size,
    cursor: String(cursor || ""),
  };

  if (status === 1) {
    if (!dateFrom || !dateTo) {
      throw new Error("Released cần dateFrom và dateTo.");
    }

    const from = new Date(`${dateFrom}T00:00:00Z`);
    const to = new Date(`${dateTo}T00:00:00Z`);

    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from >= to
    ) {
      throw new Error("Khoảng ngày quyết toán không hợp lệ.");
    }

    const days = (to.getTime() - from.getTime()) / 86400000;

    if (days > 13) {
      throw new Error("Mỗi lần lấy Released chỉ được tối đa 14 ngày.");
    }

    params.date_from = dateFrom;
    params.date_to = dateTo;
  }

  // Pending: không truyền ngày, Shopee trả các khoản đang chờ hiện tại.
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/payment/get_income_detail",
    method: "GET",
    params,
  });

  return data.response || data;
}

// Chi tiết hạch toán của một đơn.
async function getShopeeEscrowDetail(shopId, orderSn) {
  if (!orderSn) {
    throw new Error("Thiếu orderSn khi lấy escrow detail.");
  }

  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/payment/get_escrow_detail",
    method: "GET",
    params: {
      order_sn: String(orderSn),
    },
  });

  return data.response || data;
}

// Tên hàm Batch để tương thích export hiện tại.
// Dùng endpoint chi tiết từng đơn; giới hạn đồng thời để tránh gọi dồn.
async function getShopeeEscrowDetailBatch(shopId, orderSnList = []) {
  const uniqueOrderSns = [
    ...new Set(
      orderSnList.map((value) => String(value || "").trim()).filter(Boolean),
    ),
  ];

  const results = [];
  const concurrency = 3;

  for (let i = 0; i < uniqueOrderSns.length; i += concurrency) {
    const chunk = uniqueOrderSns.slice(i, i + concurrency);

    const chunkResults = await Promise.all(
      chunk.map(async (orderSn) => {
        try {
          const detail = await getShopeeEscrowDetail(shopId, orderSn);

          return {
            orderSn,
            success: true,
            data: detail,
          };
        } catch (error) {
          return {
            orderSn,
            success: false,
            error: error.message || String(error),
          };
        }
      }),
    );

    results.push(...chunkResults);
  }

  return results;
}
// =====================================================
// 13. EXPORT
// =====================================================



// =====================================================
// SHOPEE CHAT API (manual customer service)
// =====================================================
async function getShopeeChatConversations(shopId, { direction = "latest", type = "all", pageSize = 40, nextTimestampNano } = {}) {
  const params = {
    direction,
    type,
    page_size: Math.min(Math.max(Number(pageSize) || 40, 1), 100),
  };
  if (nextTimestampNano) params.next_timestamp_nano = String(nextTimestampNano);
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/sellerchat/get_conversation_list",
    method: "GET",
    params,
  });
  return data.response || data;
}

async function getShopeeChatMessages(shopId, { conversationId, offset = "0", pageSize = 50 } = {}) {
  if (!conversationId) throw new Error("Thiếu conversationId.");
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/sellerchat/get_message_list",
    method: "GET",
    params: {
      conversation_id: String(conversationId),
      offset: String(offset || "0"),
      page_size: Math.min(Math.max(Number(pageSize) || 50, 1), 100),
    },
  });
  return data.response || data;
}

async function sendShopeeChatMessage(shopId, { toId, text } = {}) {
  const message = String(text || "").trim();
  if (!toId || !message) throw new Error("Thiếu người nhận hoặc nội dung tin nhắn.");
  if (message.length > 5000) throw new Error("Tin nhắn vượt quá 5.000 ký tự.");
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/sellerchat/send_message",
    method: "POST",
    body: {
      to_id: Number(toId),
      message_type: "text",
      content: { text: message },
    },
  });
  return data.response || data;
}

async function readShopeeChatConversation(shopId, { conversationId, lastReadMessageId } = {}) {
  if (!conversationId || !lastReadMessageId) {
    throw new Error("Thiếu conversationId hoặc lastReadMessageId.");
  }
  const data = await callShopeeShopApi({
    shopId,
    path: "/api/v2/sellerchat/read_conversation",
    method: "POST",
    body: {
      conversation_id: String(conversationId),
      last_read_message_id: String(lastReadMessageId),
    },
  });
  return data.response || data;
}

module.exports = {
  getShopeeAuthUrl,
  handleShopeeCallback,
  refreshShopeeAccessToken,
  getShopeeOrders,
  getShopeeTrackingNumber,

  // Sản phẩm và SKU Shopee
  getShopeeProducts,
  getShopeeItemIds,
  getShopeeItemBaseInfo,
  getShopeeItemModels,
  // Shopee Finance / Revenue
  getShopeeIncomeOverview,
  getShopeeIncomeDetail,
  getShopeeEscrowDetail,
  getShopeeEscrowDetailBatch,

  // Shopee Chat API (manual customer service)
  getShopeeChatConversations,
  getShopeeChatMessages,
  sendShopeeChatMessage,
  readShopeeChatConversation,

  // Gọi API Shopee khác
  callShopeeShopApi,
};
