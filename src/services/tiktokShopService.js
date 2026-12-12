const crypto = require("crypto");
const axios = require("axios");
const TikTokAuthorization = require("../models/TikTokAuthorization");
const TikTokShop = require("../models/TikTokShop");

const API_BASE = "https://open-api.tiktokglobalshop.com";
const AUTH_BASE = "https://auth.tiktok-shops.com";

function config() {
  const appKey = process.env.TIKTOK_APP_KEY;
  const appSecret = process.env.TIKTOK_APP_SECRET;
  const serviceId = process.env.TIKTOK_SERVICE_ID;
  const redirectUri = process.env.TIKTOK_REDIRECT_URI;
  if (!appKey || !appSecret || !serviceId || !redirectUri) {
    throw new Error("Thiếu TIKTOK_APP_KEY, TIKTOK_APP_SECRET, TIKTOK_SERVICE_ID hoặc TIKTOK_REDIRECT_URI trên backend.");
  }
  return { appKey, appSecret, serviceId, redirectUri };
}

function signature(path, params, bodyText = "") {
  const { appSecret } = config();
  const canonical = Object.keys(params)
    .filter((key) => key !== "sign" && key !== "access_token")
    .sort()
    .map((key) => key + String(params[key]))
    .join("");
  const source = appSecret + path + canonical + bodyText + appSecret;
  return crypto.createHmac("sha256", appSecret).update(source).digest("hex");
}

function parseTiktok(response) {
  const data = response?.data;
  if (!data || Number(data.code) !== 0) {
    const error = new Error(data?.message || data?.msg || "TikTok Shop API trả về lỗi.");
    error.tiktokCode = data?.code;
    error.requestId = data?.request_id;
    error.responseData = data;
    throw error;
  }
  return data.data || {};
}

async function tokenRequest(endpoint, params) {
  const { appKey, appSecret } = config();
  const response = await axios.get(`${AUTH_BASE}/api/v2/token/${endpoint}`, {
    params: { app_key: appKey, app_secret: appSecret, ...params },
    timeout: 30000,
  });
  return parseTiktok(response);
}

async function exchangeCode(code) {
  return tokenRequest("get", { auth_code: String(code), grant_type: "authorized_code" });
}

async function refreshAuthorization(authorization) {
  const auth = await TikTokAuthorization.findById(authorization._id).select("+accessToken +refreshToken");
  if (!auth?.refreshToken) throw new Error("Không tìm thấy refresh token TikTok Shop. Vui lòng kết nối lại.");
  const data = await tokenRequest("refresh", { refresh_token: auth.refreshToken, grant_type: "refresh_token" });
  const accessExpiresAt = data.access_token_expire_at
    ? new Date(Number(data.access_token_expire_at) * 1000)
    : new Date(Date.now() + Number(data.access_token_expire_in || 604800) * 1000);
  const refreshExpiresAt = data.refresh_token_expire_at
    ? new Date(Number(data.refresh_token_expire_at) * 1000)
    : data.refresh_token_expire_in
      ? new Date(Date.now() + Number(data.refresh_token_expire_in) * 1000)
      : auth.refreshTokenExpiresAt;
  auth.accessToken = data.access_token;
  auth.refreshToken = data.refresh_token || auth.refreshToken;
  auth.accessTokenExpiresAt = accessExpiresAt;
  auth.refreshTokenExpiresAt = refreshExpiresAt;
  auth.grantedScopes = Array.isArray(data.granted_scopes) ? data.granted_scopes : auth.grantedScopes;
  auth.lastRefreshedAt = new Date();
  await auth.save();
  return auth;
}

async function getAuthorization(shopId) {
  const shop = await TikTokShop.findOne({ shopId: String(shopId), status: "connected" });
  if (!shop) throw new Error("Không tìm thấy shop TikTok Shop đang kết nối.");
  const auth = await TikTokAuthorization.findById(shop.authorizationId).select("+accessToken +refreshToken");
  if (!auth || auth.status !== "connected") throw new Error("Ủy quyền TikTok Shop đã bị ngắt.");
  if (!auth.accessTokenExpiresAt || auth.accessTokenExpiresAt.getTime() < Date.now() + 5 * 60 * 1000) {
    await refreshAuthorization(auth);
    return { shop, auth: await TikTokAuthorization.findById(auth._id).select("+accessToken +refreshToken") };
  }
  return { shop, auth };
}

async function apiRequest({ path, method = "GET", shopId, query = {}, body = null }) {
  const { appKey } = config();
  let auth;
  if (shopId) ({ auth } = await getAuthorization(shopId));
  else throw new Error("Thiếu shopId cho yêu cầu TikTok Shop.");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { ...query, app_key: appKey, timestamp };
  if (shopId) {
    const shop = await TikTokShop.findOne({ shopId: String(shopId) }).lean();
    if (!shop?.shopCipher) throw new Error("Shop TikTok chưa có shop_cipher.");
    params.shop_cipher = shop.shopCipher;
  }
  const bodyText = body == null ? "" : JSON.stringify(body);
  const sign = signature(path, params, bodyText);
  const response = await axios({
    baseURL: API_BASE,
    url: path,
    method,
    params: { ...params, sign },
    headers: {
      "Content-Type": "application/json",
      "x-tts-access-token": auth.accessToken,
    },
    data: bodyText || undefined,
    timeout: 45000,
  });
  return parseTiktok(response);
}

async function getAuthorizedShops(accessToken) {
  const path = "/authorization/202309/shops";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { app_key: config().appKey, timestamp };
  const sign = signature(path, params, "");
  const response = await axios.get(API_BASE + path, {
    params: { ...params, sign },
    headers: { "x-tts-access-token": accessToken, "Content-Type": "application/json" },
    timeout: 30000,
  });
  return parseTiktok(response);
}

function buildAuthorizationUrl(state) {
  const { serviceId, redirectUri } = config();
  const url = new URL("https://services.tiktokshop.com/open/authorize");
  url.searchParams.set("service_id", serviceId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return url.toString();
}

async function searchOrders(shopId, { pageToken, startTime, endTime, pageSize = 100 } = {}) {
  const query = { page_size: Math.min(100, Math.max(1, Number(pageSize) || 100)), sort_field: "create_time", sort_order: "DESC" };
  if (pageToken) query.page_token = pageToken;
  const now = Math.floor(Date.now() / 1000);
  const body = {};
  if (startTime) body.create_time_ge = Number(startTime);
  if (endTime) body.create_time_lt = Number(endTime);
  if (!startTime && !endTime) {
    body.update_time_ge = now - 7 * 24 * 60 * 60;
    body.update_time_lt = now;
  }
  return apiRequest({ path: "/order/202309/orders/search", method: "POST", shopId, query, body });
}

async function getOrderDetail(shopId, orderId) {
  return apiRequest({ path: `/order/202309/orders/${encodeURIComponent(String(orderId))}`, method: "GET", shopId });
}

async function searchProducts(shopId, { pageToken, pageSize = 100 } = {}) {
  const query = { page_size: Math.min(100, Math.max(1, Number(pageSize) || 100)) };
  if (pageToken) query.page_token = pageToken;
  return apiRequest({ path: "/product/202502/products/search", method: "POST", shopId, query, body: { status: "ALL", locale: "vi-VN" } });
}

async function searchReturns(shopId, { pageToken, pageSize = 100 } = {}) {
  const query = { page_size: Math.min(100, Math.max(1, Number(pageSize) || 100)), sort_field: "create_time", sort_order: "DESC" };
  if (pageToken) query.page_token = pageToken;
  return apiRequest({ path: "/return_refund/202602/returns/search", method: "POST", shopId, query, body: {} });
}

async function updateSkuInventory(shopId, productId, skuId, warehouseId, quantity) {
  return apiRequest({
    path: `/product/202309/products/${encodeURIComponent(String(productId))}/inventory/update`,
    method: "POST",
    shopId,
    body: {
      skus: [{ id: String(skuId), inventory: [{ warehouse_id: String(warehouseId), quantity: Math.max(0, Math.floor(Number(quantity) || 0)) }] }],
      sku_warehouse_stock_update_mode: "INCREMENTAL",
    },
  });
}

module.exports = {
  config, signature, parseTiktok, exchangeCode, refreshAuthorization,
  getAuthorization, apiRequest, getAuthorizedShops, buildAuthorizationUrl,
  searchOrders, getOrderDetail, searchProducts, searchReturns, updateSkuInventory,
};
