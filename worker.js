import { MongoClient, ObjectId } from "mongodb";
import bcrypt from "bcryptjs";

const ALLOWED_ORIGINS = new Set([
  "https://nk-admin.pages.dev",
  "https://zalo-app.pages.dev",
  "https://nk-admin.phamdangkhoa0403.workers.dev",
  "https://nk-admin.onrender.com",
  "https://zalo-app.onrender.com",
  "http://localhost:2999",
  "http://localhost:3000",
  "http://localhost:5173",
]);

const DEFAULT_SETTINGS = {
  storeName: "NHẬT KHANG BIKE",
  phone: "",
  email: "",
  address: "",
  website: "",
  logo: "",
  order: {
    allowOrder: true,
    autoConfirm: false,
    autoComplete: false,
    holdMinutes: 30,
    allowCancel: true,
    syncPriceBeforeComplete: true,
  },
  payment: {
    cash: true,
    bankTransfer: true,
    cod: true,
    qrCode: true,
    bankName: "",
    bankAccountNumber: "",
    bankAccountName: "",
  },
  shipping: {
    enabled: true,
    defaultFee: 0,
    freeShippingFrom: 0,
    note: "",
  },
  pricing: {
    currency: "VND",
    syncPriceForUncompletedOrders: true,
    setPaidWhenCompleted: true,
    useCurrentSellingPriceWhenComplete: true,
  },
  websiteSettings: {
    siteName: "Nhật Khang Bike",
    slogan: "Đã chạy phải chất",
    maintenanceMode: false,
    showPhone: true,
    showAddress: true,
    showPrice: false,
    announcement: "",
  },
};

function corsHeaders(request) {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, Origin, X-Requested-With, X-ZEvent-Signature",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  });
  const origin = request.headers.get("Origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return headers;
}

function json(data, status, headers) {
  const outputHeaders = new Headers(headers);
  outputHeaders.set("Content-Type", "application/json; charset=utf-8");
  outputHeaders.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: outputHeaders });
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function signJwt(payload, secret) {
  const header = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function verifyJwt(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (header.alg !== "HS256" || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlToBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    return valid ? payload : null;
  } catch {
    return null;
  }
}

async function requireAdmin(request, env, users) {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return { error: json({ success: false, message: "Missing Authorization Bearer token" }, 401, corsHeaders(request)) };
  }
  if (!env.JWT_SECRET) {
    return { error: json({ success: false, message: "Worker chưa cấu hình JWT_SECRET" }, 503, corsHeaders(request)) };
  }
  const token = authorization.slice(7).trim();
  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload?.id || !ObjectId.isValid(payload.id)) {
    return { error: json({ success: false, message: "Unauthorized" }, 401, corsHeaders(request)) };
  }
  const user = await users.findOne({
    _id: new ObjectId(payload.id),
    "tokens.token": token,
  });
  if (!user) {
    return { error: json({ success: false, message: "User not logged in" }, 401, corsHeaders(request)) };
  }
  const role = String(user.role || payload.role || "").toLowerCase();
  if (role !== "admin" && String(user.memberShip || "").toLowerCase() !== "admin") {
    return { error: json({ success: false, message: "Admin permission required" }, 403, corsHeaders(request)) };
  }
  return { user, token };
}

async function handleSignIn(request, env, db, headers) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, auth: false, message: "Dữ liệu đăng nhập không hợp lệ" }, 400, headers);
  }
  const username = String(body?.username || "").trim();
  const password = String(body?.password || "");
  if (!username || !password) {
    return json({ success: false, auth: false, message: "Vui lòng nhập tài khoản và mật khẩu" }, 400, headers);
  }
  const users = db.collection("users");
  const user = await users.findOne({ username });
  if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
    return json({ success: false, auth: false, message: "Tài khoản hoặc mật khẩu không đúng" }, 401, headers);
  }
  const isAdmin = user.role === "admin" || user.memberShip === "admin";
  if (!isAdmin) {
    return json({ success: false, auth: false, message: "Tài khoản không có quyền quản trị" }, 403, headers);
  }
  if (!env.JWT_SECRET) {
    return json({ success: false, auth: false, message: "Worker chưa cấu hình JWT_SECRET" }, 503, headers);
  }
  const now = Math.floor(Date.now() / 1000);
  const token = await signJwt({
    id: user._id.toString(),
    username: user.username,
    role: user.role,
    memberShip: user.memberShip,
    iat: now,
    exp: now + 24 * 60 * 60,
  }, env.JWT_SECRET);
  const tokens = Array.isArray(user.tokens) ? user.tokens.filter((item) => item?.token) : [];
  tokens.push({ token });
  await users.updateOne({ _id: user._id }, { $set: { tokens } });
  const safeUser = { ...user };
  delete safeUser.password;
  delete safeUser.tokens;
  return json({
    success: true,
    auth: true,
    message: "Đăng nhập thành công",
    token,
    user: safeUser,
  }, 200, headers);
}


async function handleSignUp(request, db, headers) {
  let body;
  try { body = await request.json(); }
  catch { return json({ success: false, message: "Dữ liệu đăng ký không hợp lệ" }, 400, headers); }
  const username = String(body?.username || "").trim();
  const password = String(body?.password || "");
  if (!username) return json({ success: false, message: "Vui lòng nhập username" }, 400, headers);
  if (username.length < 4 || username.length > 20) return json({ success: false, message: "Username phải từ 4 đến 20 ký tự" }, 400, headers);
  if (!password) return json({ success: false, message: "Vui lòng nhập password" }, 400, headers);
  const users = db.collection("users");
  if (await users.findOne({ username })) return json({ success: false, message: `Username ${username} đã tồn tại` }, 409, headers);
  const hashedPassword = await bcrypt.hash(password, 8);
  const user = { username, password: hashedPassword, email: "", role: "user", memberShip: "member", language: "en", tokens: [], createdAt: new Date() };
  try {
    const inserted = await users.insertOne(user);
    return json({ success: true, message: "Tạo tài khoản thành công", user: { _id: inserted.insertedId, username } }, 201, headers);
  } catch (error) {
    if (error?.code === 11000) return json({ success: false, message: "Username hoặc email đã tồn tại" }, 409, headers);
    throw error;
  }
}

async function handleSignOut(request, env, db, headers) {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return json({ success: false, message: "Missing Authorization Bearer token" }, 401, headers);
  if (!env.JWT_SECRET) return json({ success: false, message: "Server chưa cấu hình JWT_SECRET" }, 503, headers);
  const token = authorization.slice(7).trim();
  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload?.id || !ObjectId.isValid(payload.id)) return json({ success: false, message: "Unauthorized" }, 401, headers);
  const body = await request.json().catch(() => ({}));
  const userId = String(body?.userId || "");
  if (!body?.token || !userId) return json({ success: false, message: "Thiếu token hoặc userId" }, 400, headers);
  if (body.token !== token || userId !== payload.id) return json({ success: false, message: "Thông tin đăng xuất không khớp phiên đăng nhập" }, 403, headers);
  const users = db.collection("users");
  const user = await users.findOne({ _id: new ObjectId(userId), "tokens.token": token });
  if (!user) return json({ success: false, message: "Không tìm thấy user" }, 404, headers);
  await users.updateOne({ _id: user._id }, { $pull: { tokens: { token } } });
  return json({ success: true, message: "Đăng xuất thành công", logout: true }, 200, headers);
}

function mergeSettings(current, patch) {
  const allowedRoot = ["storeName", "phone", "email", "address", "website", "logo"];
  const result = { ...DEFAULT_SETTINGS, ...(current || {}) };
  for (const key of allowedRoot) {
    if (patch[key] !== undefined) result[key] = String(patch[key] ?? "").trim();
  }
  for (const key of ["order", "payment", "shipping", "pricing", "websiteSettings"]) {
    if (patch[key] && typeof patch[key] === "object" && !Array.isArray(patch[key])) {
      result[key] = { ...DEFAULT_SETTINGS[key], ...(current?.[key] || {}), ...patch[key] };
    } else {
      result[key] = { ...DEFAULT_SETTINGS[key], ...(current?.[key] || {}) };
    }
  }
  if (patch.order?.holdMinutes !== undefined) {
    result.order.holdMinutes = Math.max(Number(patch.order.holdMinutes) || 0, 0);
  }
  for (const key of ["defaultFee", "freeShippingFrom"]) {
    if (patch.shipping?.[key] !== undefined) {
      result.shipping[key] = Math.max(Number(patch.shipping[key]) || 0, 0);
    }
  }
  if (patch.websiteSettings?.showPrice !== undefined) {
    result.websiteSettings.showPrice = Boolean(patch.websiteSettings.showPrice);
  }
  return result;
}

async function handleSettings(request, env, db, headers, url) {
  const collection = db.collection("settings");
  const method = request.method;
  let settings = await collection.findOne({});

  if (method === "GET") {
    if (!settings) {
      const now = new Date();
      const created = { ...DEFAULT_SETTINGS, createdAt: now, updatedAt: now };
      const inserted = await collection.insertOne(created);
      settings = { ...created, _id: inserted.insertedId };
    }
    return json({ success: true, data: mergeSettings(settings, {}) }, 200, headers);
  }

  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;

  if (method === "PUT") {
    let patch;
    try {
      patch = await request.json();
    } catch {
      return json({ success: false, message: "Dữ liệu cấu hình không hợp lệ" }, 400, headers);
    }
    if (!settings) {
      const now = new Date();
      settings = { ...DEFAULT_SETTINGS, createdAt: now };
    }
    const next = mergeSettings(settings, patch || {});
    next.updatedAt = new Date();
    next.updatedBy = auth.user._id;
    if (settings._id) {
      await collection.replaceOne({ _id: settings._id }, next);
      next._id = settings._id;
    } else {
      const inserted = await collection.insertOne(next);
      next._id = inserted.insertedId;
    }
    return json({ success: true, message: "Lưu cấu hình thành công", data: next }, 200, headers);
  }

  if (method === "POST" && url.pathname.replace(/\/+$/, "").endsWith("/reset")) {
    const now = new Date();
    const next = {
      ...DEFAULT_SETTINGS,
      createdAt: settings?.createdAt || now,
      updatedAt: now,
      updatedBy: auth.user._id,
    };
    if (settings?._id) {
      await collection.replaceOne({ _id: settings._id }, next);
      next._id = settings._id;
    } else {
      const inserted = await collection.insertOne(next);
      next._id = inserted.insertedId;
    }
    return json({ success: true, message: "Đã khôi phục cấu hình mặc định", data: next }, 200, headers);
  }

  return json({ success: false, message: "Method not allowed" }, 405, headers);
}


async function handleCategories(request, env, db, headers, url) {
  const collection = db.collection("categories");
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "GET" && path === "/api/categorys") {
    const categorys = await collection.find({}).sort({ name: 1 }).toArray();
    return json({ success: true, categorys, total: categorys.length }, 200, headers);
  }

  const match = path.match(/^\/api\/categorys\/([^/]+)$/);
  if (request.method === "GET" && match) {
    if (!ObjectId.isValid(match[1])) {
      return json({ success: false, message: "ID danh mục không hợp lệ" }, 400, headers);
    }
    const category = await collection.findOne({ _id: new ObjectId(match[1]) });
    if (!category) return json({ success: false, message: "Không tìm thấy danh mục" }, 404, headers);
    return json({ success: true, category }, 200, headers);
  }

  // Category mutations are admin-only on the standalone Worker.
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;

  if (request.method === "POST" && path === "/api/categorys") {
    const body = await request.json().catch(() => null);
    if (!body) return json({ success: false, message: "Dữ liệu danh mục không hợp lệ" }, 400, headers);
    if (!String(body.name || "").trim()) {
      return json({ success: false, message: "Tên danh mục không được để trống" }, 400, headers);
    }
    const now = new Date();
    const category = {
      name: String(body.name).trim(),
      type: body.type !== undefined && body.type !== null ? String(body.type) : "",
      description: body.description || "",
      image: body.image || "",
      created_at: now,
      updated_at: now,
    };
    const inserted = await collection.insertOne(category);
    return json({
      success: true,
      message: "Thêm danh mục thành công",
      category: { ...category, _id: inserted.insertedId },
    }, 201, headers);
  }

  if (match && request.method === "PATCH") {
    if (!ObjectId.isValid(match[1])) return json({ success: false, message: "ID danh mục không hợp lệ" }, 400, headers);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ success: false, message: "Dữ liệu cập nhật không hợp lệ" }, 400, headers);
    }
    const update = { updated_at: new Date() };
    if (body.name !== undefined) {
      if (!String(body.name).trim()) return json({ success: false, message: "Tên danh mục không được để trống" }, 400, headers);
      update.name = String(body.name).trim();
    }
    if (body.type !== undefined) update.type = String(body.type);
    if (body.description !== undefined) update.description = body.description;
    if (body.image !== undefined) update.image = body.image;
    const result = await collection.findOneAndUpdate(
      { _id: new ObjectId(match[1]) },
      { $set: update },
      { returnDocument: "after" },
    );
    if (!result) return json({ success: false, message: "Không tìm thấy danh mục" }, 404, headers);
    return json({ success: true, message: "Cập nhật danh mục thành công", category: result }, 200, headers);
  }

  if (match && request.method === "DELETE") {
    if (!ObjectId.isValid(match[1])) return json({ success: false, message: "ID danh mục không hợp lệ" }, 400, headers);
    const result = await collection.findOneAndDelete({ _id: new ObjectId(match[1]) });
    if (!result) return json({ success: false, message: "Không tìm thấy danh mục" }, 404, headers);
    return json({ success: true, message: "Xóa danh mục thành công" }, 200, headers);
  }

  return json({ success: false, message: "Method not allowed" }, 405, headers);
}


async function authenticateUser(request, env, db, headers) {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return { error: json({ success: false, message: "Missing Authorization Bearer token" }, 401, headers) };
  if (!env.JWT_SECRET) return { error: json({ success: false, message: "Worker chưa cấu hình JWT_SECRET" }, 503, headers) };
  const token = authorization.slice(7).trim();
  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload?.id || !ObjectId.isValid(payload.id)) return { error: json({ success: false, message: "Unauthorized" }, 401, headers) };
  const user = await db.collection("users").findOne({ _id: new ObjectId(payload.id), "tokens.token": token });
  if (!user) return { error: json({ success: false, message: "User not logged in" }, 401, headers) };
  return { user, token, payload };
}

function escapeRegex(value) {
  const special = ".*+?^$()|[]{}" + String.fromCharCode(92);
  return Array.from(String(value), (char) =>
    special.includes(char) ? String.fromCharCode(92) + char : char
  ).join("");
}

async function handleUsers(request, env, db, headers, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const auth = await authenticateUser(request, env, db, headers);
  if (auth.error) return auth.error;
  const users = db.collection("users");
  if (path === "/api/users" && request.method === "GET") {
    if (String(auth.user.role || "") !== "admin") return json({ error: "admin access only" }, 401, headers);
    const page = Math.max(1, Number(url.searchParams.get("pageNumber")) || 1);
    const keyword = String(url.searchParams.get("keyword") || "").trim().slice(0, 100);
    const filter = keyword ? { $or: ["username", "memberShip", "role"].map((field) => ({ [field]: { $regex: escapeRegex(keyword), $options: "i" } })) } : {};
    const pageSize = 4;
    const [count, rows] = await Promise.all([
      users.countDocuments(filter),
      users.find(filter, { projection: { password: 0, tokens: 0 } }).sort({ createdAt: -1 }).skip(pageSize * (page - 1)).limit(pageSize).toArray(),
    ]);
    return json({ users: rows, page, pages: Math.ceil(count / pageSize) }, 200, headers);
  }
  const match = path.match(/^\/api\/user\/([^/]+)(?:\/(orders|admin))?$/);
  if (!match || !ObjectId.isValid(match[1])) return json({ message: "Không tìm thấy user" }, 404, headers);
  const userId = match[1], sub = match[2] || "";
  const isAdmin = String(auth.user.role || "") === "admin";
  if (sub === "admin" && !isAdmin) return json({ error: "admin access only" }, 401, headers);
  if (String(auth.user._id) !== userId && !isAdmin) return json({ success: false, message: "Forbidden" }, 403, headers);
  if (sub === "orders" && request.method === "GET") {
    const orders = await db.collection("orders").find({ "user.userId": userId }).sort({ createdAt: -1 }).limit(10).toArray();
    return json(orders, 200, headers);
  }
  if (request.method !== "GET") return json({ success: false, message: "Method not allowed" }, 405, headers);
  const user = await users.findOne({ _id: new ObjectId(userId) });
  if (!user) return json({ message: "Could not find user" }, 404, headers);
  const safe = { ...user }; delete safe.password; delete safe.tokens; delete safe.location;
  if (sub === "admin") return json(safe, 200, headers);
  return json({
    _id: user._id, name: user.name, surname: user.surname, username: user.username,
    email: user.email, address1: user.address1, address2: user.address2,
    country: user.country, city: user.city, role: user.role, memberShip: user.memberShip,
    language: user.language, orderHistory: user.orderHistory, contactNum: user.contactNum, token: auth.token,
  }, 200, headers);
}

async function handleProductList(request, env, db, headers, url) {
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 40));
  const type = String(url.searchParams.get("type") || "");
  const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
  const vehicle = String(url.searchParams.get("compatibleVehicle") || "").trim().slice(0, 100);
  const authorization = request.headers.get("Authorization") || "";
  let payload = null;
  if (authorization.startsWith("Bearer ") && env.JWT_SECRET) payload = await verifyJwt(authorization.slice(7).trim(), env.JWT_SECRET);
  const filter = {};
  if (type && type !== "all") filter.type = type;
  if (payload?.role !== "admin") filter.isVisible = { $ne: false };
  if (search) {
    const regex = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ title: regex }, { brand: regex }, { code: regex }];
  }
  if (vehicle) filter.compatibleVehicles = { $regex: "^" + escapeRegex(vehicle) + "$", $options: "i" };
  const products = db.collection("products");
  const [total, rows] = await Promise.all([
    products.countDocuments(filter),
    products.aggregate([
      { $match: filter },
      { $addFields: { _workerQty: { $convert: { input: "$qty", to: "double", onError: 0, onNull: 0 } } } },
      { $addFields: { _workerInStock: { $cond: [{ $gt: ["$_workerQty", 0] }, 1, 0] } } },
      { $sort: { _workerInStock: -1, title: 1 } },
      { $skip: (page - 1) * limit }, { $limit: limit },
      { $project: { _workerQty: 0, _workerInStock: 0 } },
    ]).toArray(),
  ]);
  const ids = rows.map((p) => p._id);
  const [shopeeOrders, websiteOrders, batches] = ids.length ? await Promise.all([
    db.collection("shopeeorders").find({ "items.productId": { $in: ids }, "items.reservedQty": { $gt: 0 } }, { projection: { items: 1 } }).toArray(),
    db.collection("orders").find({ "items.productId": { $in: ids }, status: { $in: ["pending", "confirmed", "shipping"] }, stockReserved: true }, { projection: { "items.productId": 1, "items.variantCode": 1, "items.variantName": 1, "items.qty": 1, "items.reservedBatchAllocations": 1 } }).toArray(),
    db.collection("inventorybatches").find({ productId: { $in: ids }, isActive: { $ne: false } }, { projection: { productId: 1, variantCode: 1, variantName: 1, remainingQty: 1, reservedQty: 1 } }).toArray(),
  ]) : [[], [], []];
  const batchCode = new Map(), batchName = new Map(), batchProduct = new Map();
  for (const b of batches) {
    const pid = String(b.productId), code = String(b.variantCode || "").trim(), name = String(b.variantName || "").trim().toLowerCase();
    const map = code ? batchCode : name ? batchName : batchProduct, key = code ? pid + ":" + code : name ? pid + ":" + name : pid;
    const v = map.get(key) || { physicalQty: 0 }; v.physicalQty += Math.max(0, (Number(b.remainingQty) || 0) - (Number(b.reservedQty) || 0)); map.set(key, v);
  }
  const heldWebsiteCode = new Map(), heldWebsiteName = new Map(), heldWebsiteProduct = new Map();
  for (const order of websiteOrders) for (const item of order.items || []) {
    if (!item.productId || (Array.isArray(item.reservedBatchAllocations) && item.reservedBatchAllocations.length > 0)) continue;
    const pid = String(item.productId), code = String(item.variantCode || "").trim(), name = String(item.variantName || "").trim().toLowerCase();
    const map = code ? heldWebsiteCode : name ? heldWebsiteName : heldWebsiteProduct, key = code ? pid + ":" + code : name ? pid + ":" + name : pid;
    map.set(key, (map.get(key) || 0) + Math.max(0, Number(item.qty) || 0));
  }
  const heldShopeeCode = new Map(), heldShopeeProduct = new Map();
  for (const order of shopeeOrders) for (const item of order.items || []) {
    if (!item.productId) continue;
    const pid = String(item.productId), code = String(item.variantCode || "").trim();
    const map = code ? heldShopeeCode : heldShopeeProduct, key = code ? pid + ":" + code : pid;
    map.set(key, (map.get(key) || 0) + Math.max(0, Number(item.reservedQty) || 0));
  }
  const result = rows.map((p) => {
    const pid = String(p._id), variants = Array.isArray(p.variants) ? p.variants : [];
    if (variants.length) {
      const next = variants.map((v) => {
        const code = String(v.variantCode || "").trim(), name = String(v.name || "").trim().toLowerCase();
        const coded = code ? batchCode.get(pid + ":" + code) : null, legacy = name ? batchName.get(pid + ":" + name) : null;
        const physical = coded || legacy ? (coded?.physicalQty || 0) + (legacy?.physicalQty || 0) : Math.max(0, Number(v.qty) || 0);
        const websiteHeld = code ? heldWebsiteCode.get(pid + ":" + code) || 0 : heldWebsiteName.get(pid + ":" + name) || 0;
        const shopeeHeld = code ? heldShopeeCode.get(pid + ":" + code) || 0 : heldShopeeProduct.get(pid) || 0;
        return { ...v, availableQty: Math.max(0, physical - websiteHeld - shopeeHeld) };
      });
      return { ...p, variants: next, availableQty: next.reduce((sum, v) => sum + v.availableQty, 0) };
    }
    const batch = batchProduct.get(pid), physical = batch ? batch.physicalQty : Math.max(0, Number(p.qty) || 0);
    return { ...p, availableQty: Math.max(0, physical - (heldWebsiteProduct.get(pid) || 0) - (heldShopeeProduct.get(pid) || 0)) };
  });
  const totalPages = Math.ceil(total / limit);
  return json({ products: result, pagination: { page, limit, total, totalPages, hasMore: page < totalPages } }, 200, headers);
}

async function handleProducts(request, env, db, headers, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/api/products" && request.method === "GET") return handleProductList(request, env, db, headers, url);
  if (path === "/api/products/search" && request.method === "GET") {
    const search = String(url.searchParams.get("q") || "").trim().slice(0, 120);
    const authorization = request.headers.get("Authorization") || "";
    let payload = null;
    if (authorization.startsWith("Bearer ") && env.JWT_SECRET) payload = await verifyJwt(authorization.slice(7).trim(), env.JWT_SECRET);
    const filter = { title: { $regex: escapeRegex(search), $options: "i" } };
    if (payload?.role !== "admin") filter.isVisible = { $ne: false };
    const products = await db.collection("products").find(filter).toArray();
    return json({ products }, 200, headers);
  }
  if (path === "/api/products/top-selling" && request.method === "GET") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
    const rows = await db.collection("products").find({ soldQty: { $gt: 0 } }).sort({ soldQty: -1, updated_at: -1 }).limit(limit).toArray();
    const products = rows.map((p) => { const soldQty = Number(p.soldQty || 0); return { ...p, soldQty, soldCount: soldQty, revenue: soldQty * Number(p.price || 0) }; });
    return json({ success: true, total: products.length, products }, 200, headers);
  }
  const categoryMatch = path.match(/^\/api\/products\/category\/([^/]+)$/);
  if (categoryMatch && request.method === "GET") {
    if (!ObjectId.isValid(categoryMatch[1])) return json({ products: [] }, 200, headers);
    const rows = await db.collection("products").find({ categoryId: new ObjectId(categoryMatch[1]) }).toArray();
    return json({ products: rows }, 200, headers);
  }
  const idMatch = path.match(/^\/api\/product\/([^/]+)$/);
  if (idMatch && request.method === "GET") {
    if (!ObjectId.isValid(idMatch[1])) return json({ message: "Không tìm thấy sản phẩm" }, 404, headers);
    const product = await db.collection("products").findOne({ _id: new ObjectId(idMatch[1]) });
    return product ? json(product, 200, headers) : json({ message: "Không tìm thấy sản phẩm" }, 404, headers);
  }
  return json({ success: false, error: "API_NOT_MIGRATED", message: "Product write, search and review routes are not yet migrated.", path }, 501, headers);
}

async function handleProductReviews(request, db, headers, url, productId) {
  if (!ObjectId.isValid(productId)) return json({ success: false, message: "Không tìm thấy sản phẩm." }, 404, headers);
  const product = await db.collection("products").findOne({ _id: new ObjectId(productId) }, { projection: { _id: 1, title: 1, shopeeItemId: 1, shopeeShopId: 1 } });
  if (!product) return json({ success: false, message: "Không tìm thấy sản phẩm." }, 404, headers);
  const legacy = product.shopeeItemId ? [{ itemId: String(product.shopeeItemId), $or: [{ productId: "" }, { productId: { $exists: false } }] }] : [];
  const filter = { hidden: { $ne: true }, ...(product.shopeeShopId ? { shopId: String(product.shopeeShopId) } : {}), $or: [{ productId: String(product._id) }, ...legacy] };
  const rating = Number(url.searchParams.get("rating") || 0), page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 10));
  const pageFilter = { ...filter, ...(Number.isInteger(rating) && rating >= 1 && rating <= 5 ? { rating } : {}) };
  const reviews = db.collection("shopeereviews");
  const [total, data, summaryRows] = await Promise.all([
    reviews.countDocuments(pageFilter),
    reviews.find(pageFilter, { projection: { commentId: 1, customerName: 1, rating: 1, content: 1, images: 1, videos: 1, reviewCreatedAt: 1, shopeeReply: 1, shopeeRepliedAt: 1, variantCode: 1, variantName: 1, variationSku: 1 } }).sort({ reviewCreatedAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    reviews.aggregate([{ $match: filter }, { $group: { _id: null, count: { $sum: 1 }, averageRating: { $avg: "$rating" }, five: { $sum: { $cond: [{ $eq: ["$rating", 5] }, 1, 0] } }, four: { $sum: { $cond: [{ $eq: ["$rating", 4] }, 1, 0] } }, three: { $sum: { $cond: [{ $eq: ["$rating", 3] }, 1, 0] } }, two: { $sum: { $cond: [{ $eq: ["$rating", 2] }, 1, 0] } }, one: { $sum: { $cond: [{ $eq: ["$rating", 1] }, 1, 0] } } } }]).toArray(),
  ]);
  const stats = summaryRows[0] || { count: 0, averageRating: 0, five: 0, four: 0, three: 0, two: 0, one: 0 };
  return json({ success: true, productId: String(product._id), summary: { total: stats.count, averageRating: Number((stats.averageRating || 0).toFixed(1)), breakdown: { 5: stats.five, 4: stats.four, 3: stats.three, 2: stats.two, 1: stats.one } }, pagination: { page, limit, total, totalPages: Math.ceil(total / limit), hasMore: (page - 1) * limit + data.length < total }, data }, 200, headers);
}



function workerEscapeRegex(value) {
  const special = ".*+?^$()|[]{}" + String.fromCharCode(92);
  return Array.from(String(value), (char) => special.includes(char) ? String.fromCharCode(92) + char : char).join("");
}

async function handleCustomerRead(request, env, db, headers, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const customers = db.collection("customers");
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const fields = { password: 0, zaloMiniAppUserId: 0 };
  if (path === "/api/customers" && request.method === "GET") {
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 20));
    const filter = search ? { $or: ["name", "phone", "email", "username"].map((key) => ({ [key]: { $regex: workerEscapeRegex(search), $options: "i" } })) } : {};
    const [rows, total] = await Promise.all([
      customers.find(filter, { projection: fields }).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      customers.countDocuments(filter),
    ]);
    return json({ success: true, customers: rows, total, page, limit, totalPages: Math.ceil(total / limit), hasMore: page * limit < total }, 200, headers);
  }
  const ordersMatch = path.match(/^\/api\/customers\/([^/]+)\/orders$/);
  if (ordersMatch && request.method === "GET") {
    const id = ordersMatch[1];
    if (!ObjectId.isValid(id)) return json({ success: false, message: "ID khách hàng không hợp lệ" }, 400, headers);
    const customer = await customers.findOne({ _id: new ObjectId(id) }, { projection: { _id: 1, name: 1, phone: 1, address: 1, email: 1 } });
    if (!customer) return json({ success: false, message: "Không tìm thấy khách hàng" }, 404, headers);
    const orders = await db.collection("orders").find({ customerId: new ObjectId(id), status: { $ne: "cancelled" } }).sort({ created_at: -1 }).toArray();
    const formattedOrders = orders.map((order) => {
      const items = Array.isArray(order.items) ? order.items.map((item) => ({
        productId: item.productId, productTitle: item.productTitle || "", productCode: item.productCode || "",
        variantName: item.variantName || "", price: Number(item.price) || 0, qty: Number(item.qty) || 0,
        total: Number(item.total) || 0, thumbnail: item.thumbnail || "",
      })) : [];
      return {
        _id: order._id, code: order.code, customerId: order.customerId, customerName: order.customerName,
        customerPhone: order.customerPhone, customerAddress: order.customerAddress, items,
        subtotal: Number(order.subtotal) || 0, discount: Number(order.discount) || 0,
        shippingFee: Number(order.shippingFee) || 0, totalAmount: Number(order.totalAmount) || 0,
        paidAmount: Number(order.paidAmount) || 0, debt: Number(order.debt) || 0,
        paymentMethod: order.paymentMethod || "cash", status: order.status || "pending", note: order.note || "",
        created_at: order.created_at, updated_at: order.updated_at, stockDeducted: Boolean(order.stockDeducted),
      };
    });
    const statistics = formattedOrders.reduce((sum, order) => ({
      totalOrders: sum.totalOrders + 1, totalPurchased: sum.totalPurchased + order.totalAmount,
      totalPaid: sum.totalPaid + order.paidAmount, totalDebt: sum.totalDebt + order.debt,
    }), { totalOrders: 0, totalPurchased: 0, totalPaid: 0, totalDebt: 0 });
    return json({ success: true, customer, orders: formattedOrders, total: formattedOrders.length, statistics }, 200, headers);
  }
  const detailMatch = path.match(/^\/api\/customers\/([^/]+)$/);
  if (detailMatch && request.method === "GET") {
    if (!ObjectId.isValid(detailMatch[1])) return json({ success: false, message: "ID khách hàng không hợp lệ" }, 400, headers);
    const customer = await customers.findOne({ _id: new ObjectId(detailMatch[1]) }, { projection: fields });
    if (!customer) return json({ success: false, message: "Không tìm thấy khách hàng" }, 404, headers);
    return json({ success: true, customer }, 200, headers);
  }
  return json({ success: false, error: "API_NOT_MIGRATED", path }, 501, headers);
}



async function handleTax(request, env, db, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const path = url.pathname;
  const profiles = db.collection("taxprofiles");
  const entries = db.collection("taxentries");
  const amount = value => Math.max(0, Number(value) || 0);
  const ensureProfiles = async () => {
    await profiles.updateOne({profileType:"individual"},{$setOnInsert:{profileType:"individual",displayName:"Hồ sơ cá nhân"}},{upsert:true});
    await profiles.updateOne({profileType:"company"},{$setOnInsert:{profileType:"company",displayName:"Công ty NHẬT KHANG BIKE"}},{upsert:true});
  };
  if (path === "/api/tax/overview" && request.method === "GET") {
    await ensureProfiles();
    const parseDate = (value,end=false) => {
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) throw new Error("Ngày lọc không hợp lệ.");
      if (end) d.setHours(23,59,59,999); else d.setHours(0,0,0,0);
      return d;
    };
    const from = url.searchParams.get("from") ? parseDate(url.searchParams.get("from")) : new Date(new Date().getFullYear(),new Date().getMonth(),1);
    const to = url.searchParams.get("to") ? parseDate(url.searchParams.get("to"),true) : new Date();
    if (from > to) return json({success:false,message:"Khoảng ngày không hợp lệ."},400,headers);
    const [profileRows,rows] = await Promise.all([
      profiles.find({}).sort({profileType:1}).toArray(),
      entries.find({occurredAt:{$gte:from,$lte:to},status:{$ne:"excluded"}}).sort({occurredAt:-1}).limit(5000).toArray()
    ]);
    const summarize = type => {
      const own = rows.filter(row=>row.profileType===type);
      const sum = key => own.reduce((total,row)=>total+amount(row[key]),0);
      return {transactionCount:own.length,grossRevenue:sum("grossRevenue"),refundAmount:sum("refundAmount"),netRevenue:Math.max(0,sum("grossRevenue")-sum("refundAmount")),withheldVat:sum("platformWithheldVat"),withheldPit:sum("platformWithheldPit"),platformFees:sum("platformFees"),otherExpenses:sum("otherExpenses"),needsReview:own.filter(row=>row.status==="needs_review").length,unassignedCount:rows.filter(row=>row.profileType==="unassigned").length};
    };
    return json({success:true,period:{from,to},profiles:profileRows.map(profile=>({...profile,summary:summarize(profile.profileType)})),unassigned:rows.filter(row=>row.profileType==="unassigned").length,entries:rows,notice:"Số liệu là dữ liệu quản trị sơ bộ. Chỉ tính thuế sau khi đối soát chủ thể, doanh thu, hoàn/huỷ và cấu hình phương pháp thuế theo hồ sơ pháp lý."},200,headers);
  }
  if (path === "/api/tax/sync" && request.method === "POST") {
    await ensureProfiles();
    const ops = []; let scanned=0;
    const push = row => { scanned++; ops.push({updateOne:{filter:{source:row.source,sourceId:row.sourceId},update:{$setOnInsert:row,$set:{syncedAt:new Date()}},upsert:true}}); };
    const website = await db.collection("orders").find({status:"completed"},{projection:{code:1,totalAmount:1,created_at:1,customerName:1,status:1}}).toArray();
    for (const order of website) push({source:"website",sourceId:String(order._id),orderCode:order.code||"",occurredAt:order.created_at||new Date(),customerLabel:order.customerName||"",grossRevenue:amount(order.totalAmount),currency:"VND",profileType:"unassigned",status:"needs_review",sourceSnapshot:{orderId:String(order._id),status:order.status}});
    const shopee = await db.collection("shopeeorders").find({orderStatus:{$in:["COMPLETED","completed"]}},{projection:{shopId:1,orderSn:1,totalAmount:1,createTime:1,buyerUsername:1,orderStatus:1}}).toArray();
    const snaps = await db.collection("shopeerevenuesnapshots").find({},{projection:{shopId:1,orderSn:1,totalOrderAmount:1,feeBreakdown:1,rawIncome:1}}).toArray();
    const snapMap = new Map(snaps.map(item=>[String(item.shopId)+":"+item.orderSn,item]));
    for (const order of shopee) {
      const snap=snapMap.get(String(order.shopId)+":"+order.orderSn), raw=snap?.rawIncome||{};
      push({source:"shopee",sourceId:String(order.shopId)+":"+order.orderSn,orderCode:order.orderSn,occurredAt:order.createTime||new Date(),customerLabel:order.buyerUsername||"",grossRevenue:amount(snap?.totalOrderAmount||order.totalAmount),platformWithheldVat:amount(raw.vat_amount||raw.vat),platformWithheldPit:amount(raw.income_tax_amount||raw.tax_amount),currency:"VND",profileType:"unassigned",status:"needs_review",sourceSnapshot:{shopId:order.shopId,orderStatus:order.orderStatus,hasRevenueSnapshot:Boolean(snap)}});
    }
    const tiktok = await db.collection("tiktokorders").find({status:{$in:["COMPLETED","completed"]}},{projection:{shopId:1,orderId:1,totalAmount:1,createTime:1,recipientName:1,status:1,currency:1}}).toArray();
    for (const order of tiktok) push({source:"tiktok",sourceId:String(order.shopId)+":"+order.orderId,orderCode:order.orderId,occurredAt:order.createTime||new Date(),customerLabel:order.recipientName||"",grossRevenue:amount(order.totalAmount),currency:order.currency||"VND",profileType:"unassigned",status:"needs_review",sourceSnapshot:{shopId:order.shopId,orderStatus:order.status}});
    if (ops.length) await entries.bulkWrite(ops,{ordered:false});
    return json({success:true,scanned,message:"Đã quét nguồn đơn hoàn tất. Giao dịch mới được đưa vào danh sách chờ phân loại; dữ liệu đã phân loại không bị ghi đè."},200,headers);
  }
  const entryMatch=path.match(/^\/api\/tax\/entries\/([^/]+)$/);
  if (entryMatch && request.method==="PATCH") {
    if (!ObjectId.isValid(entryMatch[1])) return json({success:false,message:"ID giao dịch không hợp lệ."},400,headers);
    const body=await request.json().catch(()=>null);
    if (!body) return json({success:false,message:"Dữ liệu cập nhật không hợp lệ."},400,headers);
    const profileType=String(body.profileType||""), status=String(body.status||"needs_review");
    if (!["individual","company","unassigned"].includes(profileType)) return json({success:false,message:"Hồ sơ phân loại không hợp lệ."},400,headers);
    if (!["needs_review","reconciled","excluded"].includes(status)) return json({success:false,message:"Trạng thái đối soát không hợp lệ."},400,headers);
    const entry=await entries.findOneAndUpdate({_id:new ObjectId(entryMatch[1])},{$set:{profileType,status,refundAmount:amount(body.refundAmount),platformWithheldVat:amount(body.platformWithheldVat),platformWithheldPit:amount(body.platformWithheldPit),platformFees:amount(body.platformFees),otherExpenses:amount(body.otherExpenses),notes:String(body.notes||"").slice(0,2000)}},{returnDocument:"after"});
    if (!entry) return json({success:false,message:"Không tìm thấy giao dịch thuế."},404,headers);
    return json({success:true,entry},200,headers);
  }
  const profileMatch=path.match(/^\/api\/tax\/profiles\/([^/]+)$/);
  if (profileMatch && request.method==="PUT") {
    if (!["individual","company"].includes(profileMatch[1])) return json({success:false,message:"Loại hồ sơ không hợp lệ."},400,headers);
    const body=await request.json().catch(()=>null);
    if (!body || typeof body!=="object" || Array.isArray(body)) return json({success:false,message:"Dữ liệu hồ sơ không hợp lệ."},400,headers);
    const fields=["displayName","taxCode","legalName","address","taxMethod","vatRatePercent","pitRatePercent","citRatePercent","annualThreshold","isConfigured"], update={};
    for (const key of fields) if (body[key]!==undefined) update[key]=body[key];
    const profile=await profiles.findOneAndUpdate({profileType:profileMatch[1]},{$set:update,$setOnInsert:{profileType:profileMatch[1],displayName:profileMatch[1]==="company"?"Công ty NHẬT KHANG BIKE":"Hồ sơ cá nhân"}},{upsert:true,returnDocument:"after"});
    return json({success:true,profile},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}

async function handleStockAlerts(request, env, db, headers, url) {
  const auth=await requireAdmin(request,env,db.collection("users"));
  if(auth.error) return auth.error;
  const configs=db.collection("stockalertconfigs"), events=db.collection("stockalertevents");
  const path=url.pathname;
  if(path==="/api/stock-alerts" && request.method==="GET") {
    const [configRows,eventRows,productCount,pendingCount]=await Promise.all([
      configs.find({}).sort({updatedAt:-1}).toArray(),events.find({}).sort({createdAt:-1}).limit(100).toArray(),
      db.collection("products").countDocuments(),events.countDocuments({deliveryStatus:"pending_setup"})
    ]);
    const configured=Boolean(env.ZALO_OA_ACCESS_TOKEN&&env.ZALO_GROUP_ID);
    return json({success:true,data:{configs:configRows,events:eventRows,productCount,pendingCount,zalo:{configured,channel:"user",status:configured?"configured":"not_configured",reason:configured?"":"Cần Zalo OA, nhóm chat GMF và quyền gửi tin nhóm."}}},200,headers);
  }
  if(path==="/api/stock-alerts/config" && request.method==="PUT") {
    const body=await request.json().catch(()=>null);
    const productId=String(body?.productId||""), variantCode=String(body?.variantCode||"PRODUCT");
    const threshold=Number(body?.threshold);
    if(!ObjectId.isValid(productId)||!Number.isInteger(threshold)||threshold<0) return json({success:false,message:"Thiếu productId hoặc ngưỡng phải là số nguyên không âm."},400,headers);
    const product=await db.collection("products").findOne({_id:new ObjectId(productId)},{projection:{_id:1}});
    if(!product) return json({success:false,message:"Không tìm thấy sản phẩm."},404,headers);
    const config=await configs.findOneAndUpdate({productId:new ObjectId(productId),variantCode},{$set:{threshold,enabled:body.enabled!==false}},{upsert:true,returnDocument:"after"});
    return json({success:true,data:config},200,headers);
  }
  if(path.startsWith("/api/stock-alerts/config/") && request.method==="DELETE") {
    const id=path.split("/").pop();
    if(!ObjectId.isValid(id)) return json({success:false,message:"ID cấu hình không hợp lệ."},400,headers);
    await configs.deleteOne({_id:new ObjectId(id)});
    return json({success:true},200,headers);
  }
  if(path==="/api/stock-alerts/preview" && request.method==="GET") {
    const [products,enabledConfigs]=await Promise.all([
      db.collection("products").find({},{projection:{title:1,code:1,type:1,qty:1,reservedQty:1,variants:1}}).toArray(),
      configs.find({enabled:true}).toArray()
    ]);
    const map=new Map(enabledConfigs.map(row=>[String(row.productId)+"::"+row.variantCode,row]));
    const rows=[];
    for(const product of products) {
      const variants=Array.isArray(product.variants)&&product.variants.length?product.variants:[null];
      for(const variant of variants) {
        const key=variant?String(variant.variantCode||variant.sku||variant._id||variant.name):"PRODUCT";
        const config=map.get(String(product._id)+"::"+key);
        if(!config) continue;
        const qty=Number(variant?variant.qty:product.qty)||0, reserved=Number(variant?variant.reservedQty:product.reservedQty)||0, availableQty=Math.max(0,qty-reserved);
        rows.push({productId:product._id,title:product.title,code:product.code,type:product.type,variantCode:key,variantName:variant?.name||"",availableQty,threshold:config.threshold,status:availableQty<=config.threshold?"low":"normal"});
      }
    }
    return json({success:true,data:rows},200,headers);
  }
  if(path==="/api/stock-alerts/test-zalo" && request.method==="POST") return json({success:false,error:"EXTERNAL_INTEGRATION_NOT_MIGRATED",message:"Gửi thử Zalo vẫn chạy trên backend tích hợp hiện tại; chưa chuyển endpoint này sang Worker."},501,headers);
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}


async function handleVehicleRead(request, env, db, headers, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const vehicles = db.collection("vehicles");
  const type = String(url.searchParams.get("type") || "");
  const typeFilter = ["1", "2", "3"].includes(type) ? { type } : {};
  if (path === "/api/vehicles" && request.method === "GET") {
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
    const filter = { ...typeFilter };
    const brand = String(url.searchParams.get("brand") || "").trim();
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
    if (brand) filter.brand = brand;
    if (search) filter.$or = ["name", "brand"].map((key) => ({ [key]: { $regex: workerEscapeRegex(search), $options: "i" } }));
    if (url.searchParams.has("isVisible")) filter.isVisible = url.searchParams.get("isVisible") === "true";
    const [rows, total] = await Promise.all([
      vehicles.find(filter).sort({ brand: 1, name: 1 }).skip((page - 1) * limit).limit(limit).toArray(),
      vehicles.countDocuments(filter),
    ]);
    return json({ success: true, vehicles: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } }, 200, headers);
  }
  if (path === "/api/vehicles/brands" && request.method === "GET") {
    const brands = await vehicles.distinct("brand", { ...typeFilter, isVisible: true });
    const result = brands.map((v) => String(v || "").trim()).filter(Boolean).sort((a,b) => a.localeCompare(b, "vi", { sensitivity: "base" }));
    return json({ success: true, brands: result }, 200, headers);
  }
  if (path === "/api/vehicles/by-brand" && request.method === "GET") {
    const brand = String(url.searchParams.get("brand") || "").trim();
    if (!brand) return json({ success: false, message: "Vui lòng cung cấp hãng xe" }, 400, headers);
    const rows = await vehicles.find({ brand: { $regex: "^" + workerEscapeRegex(brand) + "$", $options: "i" }, isVisible: true, ...typeFilter }).sort({ name: 1 }).toArray();
    return json({ success: true, vehicles: rows }, 200, headers);
  }
  const productsMatch = path.match(/^\/api\/vehicles\/([^/]+)\/products$/);
  if (productsMatch && request.method === "GET") {
    const id = productsMatch[1];
    if (!ObjectId.isValid(id)) return json({ success: false, message: "ID xe không hợp lệ" }, 400, headers);
    const vehicle = await vehicles.findOne({ _id: new ObjectId(id), isVisible: true });
    if (!vehicle) return json({ success: false, message: "Không tìm thấy xe" }, 404, headers);
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 40));
    const filter = { compatibleVehicles: id, isVisible: { $ne: false } };
    const categoryId = String(url.searchParams.get("categoryId") || "");
    if (ObjectId.isValid(categoryId)) filter.categoryId = new ObjectId(categoryId);
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
    if (search) filter.$or = ["title", "brand", "category"].map((key) => ({ [key]: { $regex: workerEscapeRegex(search), $options: "i" } }));
    const [rows, total] = await Promise.all([
      db.collection("products").find(filter).sort({ title: 1 }).skip((page - 1) * limit).limit(limit).toArray(),
      db.collection("products").countDocuments(filter),
    ]);
    const categoryIds = [...new Set(rows.map((p) => p.categoryId).filter((v) => v && ObjectId.isValid(String(v))).map((v) => String(v)))];
    const categories = categoryIds.length ? await db.collection("categories").find({ _id: { $in: categoryIds.map((v) => new ObjectId(v)) } }).toArray() : [];
    const categoryMap = new Map(categories.map((c) => [String(c._id), c]));
    const products = rows.map((p) => ({ ...p, categoryId: p.categoryId ? categoryMap.get(String(p.categoryId)) || p.categoryId : p.categoryId }));
    return json({ success: true, vehicle, products, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } }, 200, headers);
  }
  if (["POST","PUT","DELETE"].includes(request.method)) {
    const auth = await requireAdmin(request, env, db.collection("users"));
    if (auth.error) return auth.error;
  }
  if (request.method === "POST" && path === "/api/vehicles") {
    const body = await request.json().catch(()=>null);
    if (!body || !String(body.name||"").trim()) return json({success:false,message:"Tên xe là bắt buộc"},400,headers);
    if (!["1","2","3"].includes(String(body.type))) return json({success:false,message:"Loại xe không hợp lệ"},400,headers);
    const now=new Date(), vehicle={name:String(body.name).trim(),brand:String(body.brand||"").trim(),type:String(body.type),image:String(body.image||""),description:String(body.description||""),isVisible:body.isVisible!==false,created_at:now,updated_at:now};
    const inserted=await vehicles.insertOne(vehicle);
    return json({success:true,vehicle:{...vehicle,_id:inserted.insertedId}},201,headers);
  }
  const detailMatch = path.match(/^\/api\/vehicles\/([^/]+)$/);
  if (detailMatch && request.method === "PUT") {
    if (!ObjectId.isValid(detailMatch[1])) return json({success:false,message:"ID xe không hợp lệ"},400,headers);
    const body=await request.json().catch(()=>null);
    if (!body || typeof body!=="object" || Array.isArray(body)) return json({success:false,message:"Dữ liệu xe không hợp lệ"},400,headers);
    const update={updated_at:new Date()};
    for(const key of ["name","brand","image","description"]) if(body[key]!==undefined) update[key]=String(body[key]||"").trim();
    if(body.type!==undefined) { if(!["1","2","3"].includes(String(body.type))) return json({success:false,message:"Loại xe không hợp lệ"},400,headers); update.type=String(body.type); }
    if(body.isVisible!==undefined) update.isVisible=Boolean(body.isVisible);
    const vehicle=await vehicles.findOneAndUpdate({_id:new ObjectId(detailMatch[1])},{$set:update},{returnDocument:"after"});
    if(!vehicle) return json({success:false,message:"Không tìm thấy xe"},404,headers);
    return json({success:true,vehicle},200,headers);
  }
  if (detailMatch && request.method === "DELETE") {
    if (!ObjectId.isValid(detailMatch[1])) return json({success:false,message:"ID xe không hợp lệ"},400,headers);
    const result=await vehicles.deleteOne({_id:new ObjectId(detailMatch[1])});
    if(!result.deletedCount) return json({success:false,message:"Không tìm thấy xe"},404,headers);
    return json({success:true,message:"Xóa xe thành công"},200,headers);
  }
  if (detailMatch && request.method === "GET") {
    if (!ObjectId.isValid(detailMatch[1])) return json({ success: false, message: "ID xe không hợp lệ" }, 400, headers);
    const vehicle = await vehicles.findOne({ _id: new ObjectId(detailMatch[1]) });
    if (!vehicle) return json({ success: false, message: "Không tìm thấy xe" }, 404, headers);
    return json({ success: true, vehicle }, 200, headers);
  }
  return json({ success: false, error: "API_NOT_MIGRATED", path }, 501, headers);
}




async function handleInventoryReservations(request, env, db, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/api/inventory/reservations/reconcile" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const result = await reconcileWorkerInventoryReservations(db, { apply: body.apply === true });
    return json({ ...result, message: result.locked
      ? "Một tiến trình khác đang đối soát hàng giữ."
      : result.blocked
        ? "Tạm dừng cập nhật vì còn hàng giữ chưa xác định được sản phẩm hoặc biến thể."
        : result.applied
          ? "Đã đối soát và cập nhật bộ đếm hàng giữ."
          : "Đây là bản xem trước. Gửi apply=true để cập nhật dữ liệu." }, 200, headers);
  }
  const source = String(url.searchParams.get("source") || "all").toLowerCase();
  const type = String(url.searchParams.get("type") || "all");
  const search = String(url.searchParams.get("search") || "").trim().toLowerCase().slice(0,100);
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
  const productMatch = path.match(/^\/api\/inventory\/reservations\/([a-f0-9]{24})$/i);
  const orderMatch = path.match(/^\/api\/inventory\/reservations\/order\/(website|shopee)\/([a-f0-9]{24})$/i);
  if (path !== "/api/inventory/reservations" && !productMatch && !orderMatch) {
    return json({ success:false, error:"API_NOT_FOUND", path },404,headers);
  }
  if (orderMatch) {
    const collection = orderMatch[1].toLowerCase() === "shopee" ? "shopeeorders" : "orders";
    const order = await db.collection(collection).findOne({ _id:new ObjectId(orderMatch[2]) });
    if (!order) return json({success:false,message:"Không tìm thấy đơn hàng"},404,headers);
    return json({success:true,data:{source:orderMatch[1].toLowerCase(),sourceLabel:collection==="shopeeorders"?"Shopee":"Website",order}},200,headers);
  }
  const [products, websiteOrders, shopeeOrders, batches] = await Promise.all([
    db.collection("products").find(productMatch ? {_id:new ObjectId(productMatch[1])} : {}, {projection:{title:1,code:1,brand:1,type:1,qty:1,reservedQty:1,thumbnail:1,variants:1,isVisible:1}}).toArray(),
    source === "shopee" ? [] : db.collection("orders").find({status:{$in:["pending","confirmed","shipping"]},stockReserved:true}, {projection:{_id:1,code:1,status:1,customerName:1,customerPhone:1,items:1,created_at:1,updated_at:1,stockReserved:1,stockDeducted:1}}).toArray(),
    source === "website" ? [] : db.collection("shopeeorders").find({"items.reservedQty":{$gt:0}}, {projection:{_id:1,shopId:1,orderSn:1,orderStatus:1,recipientName:1,recipientPhone:1,buyerUsername:1,items:1,createTime:1,updateTime:1,createdAt:1,updatedAt:1,stockStatus:1,stockDeducted:1}}).toArray(),
    db.collection("inventorybatches").find({isActive:{$ne:false},...(productMatch?{productId:new ObjectId(productMatch[1])}:{})},{projection:{productId:1,variantCode:1,variantName:1,remainingQty:1}}).toArray()
  ]);
  if (productMatch && !products.length) return json({success:false,message:"Không tìm thấy sản phẩm"},404,headers);
  const productMap = new Map(products.map(p=>[String(p._id),p]));
  const physical = new Map();
  for (const b of batches) {
    const pid=String(b.productId), code=String(b.variantCode||"").trim().toUpperCase(), name=String(b.variantName||"").trim().toLowerCase();
    const key=pid+":"+(code?"CODE:"+code:name?"NAME:"+name:"DEFAULT");
    physical.set(key,(physical.get(key)||0)+Math.max(0,Number(b.remainingQty)||0));
  }
  const rows = new Map();
  const variantKey=(pid,code,name)=>pid+":"+(String(code||"").trim()?"CODE:"+String(code).trim().toUpperCase():String(name||"").trim()?"NAME:"+String(name).trim().toLowerCase():"DEFAULT");
  const ensure=(product,code,name)=>{
    const pid=String(product._id);let row=rows.get(pid);
    if(!row){row={productId:pid,title:product.title||"",code:product.code||"",brand:product.brand||"",type:String(product.type||""),typeName:({"1":"Phụ tùng xe đạp","2":"Phụ tùng xe điện","3":"Phụ tùng xe ba gác"})[String(product.type)]||"Khác",thumbnail:product.thumbnail||"",physicalQty:0,websiteQty:0,websiteReservedQty:0,shopeeReservedQty:0,totalOrders:0,variants:new Map()};rows.set(pid,row);}
    const key=variantKey(pid,code,name);let v=row.variants.get(key);
    if(!v){const pv=(product.variants||[]).find(x=>String(x.variantCode||"").trim().toUpperCase()===String(code||"").trim().toUpperCase()||( !code && name && String(x.name||"").trim().toLowerCase()===String(name).trim().toLowerCase()))||null;
      const physicalKey=key;v={key,variantName:String(name||pv?.name||"Mặc định"),variantCode:String(code||pv?.variantCode||""),sku:String(pv?.sku||""),physicalQty:physical.has(physicalKey)?physical.get(physicalKey):Math.max(0,Number(pv?.qty??product.qty)||0),productReservedQty:Number(pv?.reservedQty)||0,websiteQty:0,websiteReservedQty:0,shopeeReservedQty:0,orders:[]};row.variants.set(key,v);}
    return {row,v};
  };
  const addOrder=(sourceName,order,item,qty)=>{
    const product=productMap.get(String(item.productId));if(!product||qty<=0)return;
    const code=String(item.variantCode||item.variationSku||"").trim(),name=String(item.variantName||item.modelName||"").trim();
    if(product.variants?.length&&!code&&!name)return;
    const {row,v}=ensure(product,code,name);
    if(sourceName==="website"){row.websiteQty+=qty;row.websiteReservedQty+=qty;v.websiteQty+=qty;v.websiteReservedQty+=qty;}
    else{row.shopeeReservedQty+=qty;v.shopeeReservedQty+=qty;}
    v.orders.push({source:sourceName,sourceLabel:sourceName==="shopee"?"Shopee":"Website",orderId:String(order._id),orderCode:String(sourceName==="shopee"?order.orderSn:order.code||""),orderStatus:String(sourceName==="shopee"?order.orderStatus:order.status||""),stockStatus:String(sourceName==="shopee"?order.stockStatus||"reserved":"reserved"),customerName:String(sourceName==="shopee"?(order.recipientName||order.buyerUsername||""):(order.customerName||"")),customerPhone:String(sourceName==="shopee"?(order.recipientPhone||""):(order.customerPhone||"")),productId:String(item.productId),productTitle:product.title||item.productTitle||item.itemName||"",variantName:name,variantCode:code,sku:String(item.itemSku||""),qty,createdAt:sourceName==="shopee"?(order.createTime||order.createdAt):(order.created_at),updatedAt:sourceName==="shopee"?(order.updateTime||order.updatedAt):(order.updated_at)});
  };
  for(const order of websiteOrders)for(const item of order.items||[])addOrder("website",order,item,Math.max(0,Number(item.qty)||0));
  for(const order of shopeeOrders)for(const item of order.items||[])addOrder("shopee",order,item,Math.max(0,Number(item.reservedQty)||0));
  for (const product of products) {
    if (!rows.has(String(product._id))) continue;
    if (Array.isArray(product.variants) && product.variants.length) {
      for (const variant of product.variants) ensure(product, variant.variantCode, variant.name);
    } else {
      ensure(product, "", "");
    }
  }
  let result=Array.from(rows.values()).map(row=>{
    const variants=Array.from(row.variants.values()).map(v=>{v.orders.sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));v.availableQty=Math.max(0,v.physicalQty-v.websiteReservedQty-v.shopeeReservedQty);v.totalOrders=v.orders.length;return v;});
    row.variants=variants;row.physicalQty=variants.reduce((n,v)=>n+v.physicalQty,0);row.totalOrders=variants.reduce((n,v)=>n+v.totalOrders,0);row.availableQty=Math.max(0,row.physicalQty-row.websiteReservedQty-row.shopeeReservedQty);row.hasReservation=row.websiteReservedQty>0||row.shopeeReservedQty>0;return row;
  }).filter(row=>row.hasReservation);
  if(type!=="all")result=result.filter(x=>x.type===type);
  if(search)result=result.filter(x=>[x.title,x.code,x.brand,x.productId,...x.variants.flatMap(v=>[v.variantName,v.variantCode,v.sku,...v.orders.map(o=>o.orderCode+" "+o.customerName+" "+o.customerPhone)])].join(" ").toLowerCase().includes(search));
  result.sort((a,b)=>(b.shopeeReservedQty+b.websiteReservedQty)-(a.shopeeReservedQty+a.websiteReservedQty));
  if(productMatch){const data=result[0];if(!data)return json({success:true,data:{productId:productMatch[1],title:products[0].title,variants:[],physicalQty:Number(products[0].qty)||0,websiteQty:0,websiteReservedQty:0,shopeeReservedQty:0,availableQty:Number(products[0].qty)||0}},200,headers);return json({success:true,data},200,headers);}
  const summary=result.reduce((a,x)=>{a.totalProducts++;a.websiteQty+=x.websiteQty;a.websiteReservedQty+=x.websiteReservedQty;a.shopeeReservedQty+=x.shopeeReservedQty;a.totalOrders+=x.totalOrders;return a;},{totalProducts:0,websiteQty:0,websiteReservedQty:0,shopeeReservedQty:0,totalOrders:0});
  const total=result.length,totalPages=Math.max(1,Math.ceil(total/limit));
  return json({success:true,data:result.slice((page-1)*limit,page*limit),summary,pagination:{page,limit,total,totalPages}},200,headers);
}


async function handleInventoryRead(request, env, db, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
  const rx = search ? new RegExp(workerEscapeRegex(search), "i") : null;
  if (path.startsWith("/api/inventory/reservations")) return handleInventoryReservations(request, env, db, headers, url);

  const productBatchMatch = path.match(/^\/api\/inventory-batch\/product\/([^/]+)$/);
  if (productBatchMatch && request.method === "GET") {
    if (!ObjectId.isValid(productBatchMatch[1])) return json({success:false,message:"productId không hợp lệ"},400,headers);
    const product=await db.collection("products").findOne({_id:new ObjectId(productBatchMatch[1])});
    if(!product)return json({success:false,message:"Không tìm thấy sản phẩm"},404,headers);
    const code=String(url.searchParams.get("variantCode")||"").trim(),name=String(url.searchParams.get("variantName")||"").trim();
    const filter={productId:product._id,isActive:{$ne:false},remainingQty:{$gt:0}};
    if((product.variants||[]).length){if(!code&&!name)return json({success:false,message:"Vui lòng truyền variantCode hoặc variantName"},400,headers);const matches=(product.variants||[]).filter(v=>code?String(v.variantCode||"").trim()===code:String(v.name||"").trim()===name);if(matches.length!==1)return json({success:false,message:"Không tìm thấy hoặc trùng Variant"},400,headers);filter.variantCode=matches[0].variantCode||"";}
    const rows=await db.collection("inventorybatches").find(filter).sort({importDate:1,createdAt:1,_id:1}).toArray(),totalRemaining=rows.reduce((s,b)=>s+Math.max(0,Number(b.remainingQty)||0),0),totalReserved=rows.reduce((s,b)=>s+Math.max(0,Number(b.reservedQty)||0),0);
    return json({success:true,batches:rows.map(b=>({...b,availableQty:Math.max(0,(Number(b.remainingQty)||0)-(Number(b.reservedQty)||0))})),totalRemaining,totalReserved,totalAvailable:Math.max(0,totalRemaining-totalReserved)},200,headers);
  }
  const batchHistoryMatch=path.match(/^\/api\/inventory-batch\/([^/]+)\/history$/);
  if(batchHistoryMatch&&request.method==="GET"){
    if(!ObjectId.isValid(batchHistoryMatch[1]))return json({success:false,message:"batchId không hợp lệ"},400,headers);
    const batch=await db.collection("inventorybatches").findOne({_id:new ObjectId(batchHistoryMatch[1])});if(!batch)return json({success:false,message:"Không tìm thấy lô"},404,headers);
    const histories=await db.collection("inventoryhistories").find({batchId:batch._id}).sort({created_at:-1}).toArray();return json({success:true,batch,histories},200,headers);
  }
  if(path==="/api/inventory-batch/reconciliation"&&request.method==="GET"){
    const products=await db.collection("products").find({},{projection:{title:1,code:1,qty:1,variants:1}}).toArray(),rows=[];
    for(const p of products){const variants=(p.variants||[]).length?p.variants:[{name:"",variantCode:"",qty:p.qty}];for(const v of variants){const code=String(v.variantCode||"").trim(),name=String(v.name||"").trim(),filter={productId:p._id,isActive:{$ne:false}};if(code)filter.variantCode=code;else if(name)filter.variantName=name;else filter.$or=[{variantCode:""},{variantCode:null}];const agg=await db.collection("inventorybatches").aggregate([{$match:filter},{$group:{_id:null,batchQty:{$sum:"$remainingQty"},batchCount:{$sum:1}}}]).toArray();const productQty=Number(v.qty)||0,batchQty=Number(agg[0]?.batchQty)||0,difference=productQty-batchQty;if(difference)rows.push({productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:name,variantCode:code,productQty,batchQty,batchCount:Number(agg[0]?.batchCount)||0,difference,differenceType:difference>0?"product_higher":"batch_higher",canAdjustProduct:true,canAdjustBatch:true});}}
    return json({success:true,totalMismatches:rows.length,summary:{productHigher:rows.filter(x=>x.difference>0).length,batchHigher:rows.filter(x=>x.difference<0).length},rows},200,headers);
  }
  if (path === "/api/inventory-batch" && request.method === "GET") {
    const filter = { isActive: { $ne: false } };
    const productId = String(url.searchParams.get("productId") || "");
    if (productId && ObjectId.isValid(productId)) filter.productId = new ObjectId(productId);
    if (url.searchParams.has("variantCode")) {
      const variantCode = String(url.searchParams.get("variantCode") || "").trim();
      const variantName = String(url.searchParams.get("variantName") || "").trim();
      if (variantCode && variantName) {
        filter.$or = [
          { variantCode },
          { variantCode: { $in: ["", null] }, variantName },
        ];
      } else {
        filter.variantCode = variantCode;
      }
    } else if (url.searchParams.has("variantName")) {
      filter.variantName = String(url.searchParams.get("variantName") || "").trim();
    }
    const source = String(url.searchParams.get("source") || "").trim();
    if (source) filter.source = source.toUpperCase();
    if (url.searchParams.get("onlyRemaining") === "true") filter.remainingQty = { $gt: 0 };
    if (rx) filter.$or = ["batchCode","productTitle","productCode","variantCode","variantName","note"].map(key => ({ [key]: rx }));
    const batches = db.collection("inventorybatches");
    const batchSort = url.searchParams.get("sort") === "oldest"
      ? { importDate: 1, createdAt: 1, _id: 1 }
      : { importDate: -1, createdAt: -1, _id: -1 };
    const [rows,total,summary] = await Promise.all([
      batches.find(filter).sort(batchSort).skip((page-1)*limit).limit(limit).toArray(),
      batches.countDocuments(filter),
      batches.aggregate([{ $match: filter },{ $group: { _id:null,batchCount:{ $sum:1 },remainingQty:{ $sum:"$remainingQty" },inventoryValue:{ $sum:{ $multiply:["$remainingQty","$unitCost"] } } } }]).toArray()
    ]);
    return json({ success:true,batches:rows,summary:summary[0] ? { batchCount:summary[0].batchCount,remainingQty:summary[0].remainingQty,inventoryValue:summary[0].inventoryValue } : { batchCount:0,remainingQty:0,inventoryValue:0 },pagination:{page,limit,total,totalPages:Math.ceil(total/limit)} },200,headers);
  }

  if (path === "/api/inventory-history" && request.method === "GET") {
    const filter = {};
    const type = String(url.searchParams.get("type") || "all");
    if (type && type !== "all") filter.type = type;
    if (rx) filter.$or = ["productTitle","productCode","referenceCode","variantName","variantCode","batchCode","note"].map(key => ({ [key]: rx }));
    const histories = db.collection("inventoryhistories");
    const [rows,total] = await Promise.all([
      histories.find(filter).sort({created_at:-1,_id:-1}).skip((page-1)*limit).limit(limit).toArray(),
      histories.countDocuments(filter)
    ]);
    const totalPages = Math.max(Math.ceil(total/limit),1);
    return json({success:true,histories:rows,total,page,limit,totalPages,hasMore:page<totalPages},200,headers);
  }

  if ((path === "/api/inventory" || path === "/api/inventory/receipts") && request.method === "GET") {
    const filter = {};
    if (rx) filter.$or = ["code","supplier","note","items.productTitle","items.variantName"].map(key => ({[key]:rx}));
    const receipts = db.collection("inventory_receipts");
    const [rows,total] = await Promise.all([
      receipts.find(filter).sort({created_at:-1}).skip((page-1)*limit).limit(limit).toArray(),
      receipts.countDocuments(filter)
    ]);
    const userIds = [...new Set(rows.map(x=>x.createdBy).filter(x=>x && ObjectId.isValid(String(x))).map(x=>String(x)))];
    const users = userIds.length ? await db.collection("users").find({_id:{$in:userIds.map(x=>new ObjectId(x))}},{projection:{username:1,name:1}}).toArray() : [];
    const userMap = new Map(users.map(x=>[String(x._id),{_id:x._id,username:x.username,name:x.name}]));
    const receiptsWithUsers = rows.map(x=>({...x,createdBy:x.createdBy ? userMap.get(String(x.createdBy)) || x.createdBy : null}));
    return json({success:true,receipts:receiptsWithUsers,total,page,limit,totalPages:Math.ceil(total/limit),hasMore:page*limit<total},200,headers);
  }

  const receiptMatch = path.match(/^\/api\/inventory\/(?:receipts\/)?([^/]+)$/);
  if (receiptMatch && request.method === "GET" && receiptMatch[1] !== "import-drafts") {
    if (!ObjectId.isValid(receiptMatch[1])) return json({success:false,message:"ID phiếu nhập không hợp lệ"},400,headers);
    const receipt = await db.collection("inventory_receipts").findOne({_id:new ObjectId(receiptMatch[1])});
    if (!receipt) return json({success:false,message:"Không tìm thấy phiếu nhập kho"},404,headers);
    if (receipt.createdBy && ObjectId.isValid(String(receipt.createdBy))) {
      const user = await db.collection("users").findOne({_id:new ObjectId(String(receipt.createdBy))},{projection:{username:1,name:1}});
      receipt.createdBy = user ? {_id:user._id,username:user.username,name:user.name} : receipt.createdBy;
    }
    return json({success:true,receipt},200,headers);
  }

  if (path === "/api/inventory/import-drafts" && request.method === "GET") {
    const status = String(url.searchParams.get("status") || "draft");
    const filter = status === "all" ? {} : {status};
    if (rx) filter.$or = ["code","supplier","note","items.productTitle","items.productCode"].map(key=>({[key]:rx}));
    const drafts = db.collection("importdrafts");
    const [rows,total] = await Promise.all([
      drafts.find(filter).sort({updatedAt:-1}).skip((page-1)*limit).limit(limit).toArray(),
      drafts.countDocuments(filter)
    ]);
    return json({success:true,drafts:rows,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}},200,headers);
  }

  const draftMatch = path.match(/^\/api\/inventory\/import-drafts\/([^/]+)$/);
  if (draftMatch && request.method === "GET") {
    if (!ObjectId.isValid(draftMatch[1])) return json({success:false,message:"ID phiếu nháp không hợp lệ"},400,headers);
    const draft = await db.collection("importdrafts").findOne({_id:new ObjectId(draftMatch[1])});
    if (!draft) return json({success:false,message:"Không tìm thấy phiếu nháp"},404,headers);
    return json({success:true,draft},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}



async function handleInventoryMutations(request, env, db, client, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const body = await request.json().catch(() => ({}));
  const now = new Date();
  const userId = auth.user?._id && ObjectId.isValid(String(auth.user._id)) ? new ObjectId(String(auth.user._id)) : null;
  const products = db.collection("products"), batches = db.collection("inventorybatches");
  const histories = db.collection("inventoryhistories"), receipts = db.collection("inventory_receipts");
  const drafts = db.collection("importdrafts");
  const n = value => { const x = Number(value); return Number.isFinite(x) ? x : 0; };
  const s = value => String(value ?? "").trim();
  const valid = value => ObjectId.isValid(String(value || ""));
  const getProduct = id => valid(id) ? products.findOne({_id:new ObjectId(String(id))}) : null;
  const variantOf = (product, code, name) => {
    const vs = Array.isArray(product.variants) ? product.variants : [], c=s(code), nm=s(name);
    if (!vs.length) { if(c||nm) throw new Error("Sản phẩm không có phân loại."); return null; }
    const found = c ? vs.filter(v=>s(v.variantCode).toUpperCase()===c.toUpperCase()) : nm ? vs.filter(v=>s(v.name).toLowerCase()===nm.toLowerCase()) : [];
    if(found.length!==1) throw new Error(c?"Mã Variant không tồn tại hoặc bị trùng.":nm?"Tên Variant không tồn tại hoặc bị trùng; vui lòng dùng mã Variant.":"Sản phẩm có phân loại, cần chọn Variant.");
    if(c&&nm&&s(found[0].name)!==nm) throw new Error("Tên Variant và mã Variant không khớp.");
    return found[0];
  };
  const normalize = async items => {
    if(!Array.isArray(items)||!items.length) throw new Error("Vui lòng thêm ít nhất một sản phẩm.");
    const out=[];
    for(const x of items){const p=await getProduct(x.productId);if(!p)throw new Error("Không tìm thấy sản phẩm "+s(x.productId));
      const qty=n(x.qty),unitCost=n(x.unitCost);if(!Number.isSafeInteger(qty)||qty<=0)throw new Error("Số lượng nhập phải là số nguyên dương.");if(unitCost<0)throw new Error("Giá vốn không được âm.");
      const v=variantOf(p,x.variantCode,x.variantName);out.push({product:p,productId:p._id,productTitle:p.title||p.name||"",productCode:p.code||p.productCode||p.sku||"",variantName:v?.name||"",variantCode:v?.variantCode||"",qty,unitCost,total:qty*unitCost});}
    return out;
  };
  const createReceipt = async (items,supplier="",note="",draftId=null) => {
    const session=client.startSession();let result=null;
    try{await session.withTransaction(async()=>{
      if(draftId){if(!valid(draftId)||!await drafts.findOne({_id:new ObjectId(String(draftId)),status:"draft"},{session}))throw new Error("Phiếu nháp đã được nhập hoặc không tồn tại.");}
      const rows=await normalize(items),prefix="NK"+String(now.getFullYear()).slice(-2)+String(now.getMonth()+1).padStart(2,"0")+String(now.getDate()).padStart(2,"0");
      const last=await receipts.findOne({code:{$regex:"^"+prefix}},{sort:{code:-1},projection:{code:1},session});
      const code=prefix+String((Number(String(last?.code||"").slice(prefix.length))||0)+1).padStart(3,"0");
      const receiptItems=[],links=[];let totalQty=0,totalAmount=0;
      for(let i=0;i<rows.length;i++){const x=rows[i],p=await products.findOne({_id:x.productId},{session});if(!p)throw new Error("Sản phẩm không còn tồn tại.");
        const v=variantOf(p,x.variantCode,x.variantName),before=n(v?v.qty:p.qty),after=before+x.qty,set={qty:n(p.qty)+x.qty,updated_at:now};
        if(v){const vi=p.variants.indexOf(v);set["variants."+vi+".qty"]=after;set["variants."+vi+".unitCost"]=x.unitCost;}else set.unitCost=x.unitCost;
        await products.updateOne({_id:p._id},{$set:set},{session});
        receiptItems.push({productId:p._id,productTitle:x.productTitle,productCode:x.productCode,variantName:x.variantName,variantCode:x.variantCode,qty:x.qty,unitCost:x.unitCost,total:x.total});totalQty+=x.qty;totalAmount+=x.total;
        const h=await histories.insertOne({type:"import",referenceType:"InventoryReceipt",referenceId:null,referenceCode:code,productId:p._id,productTitle:x.productTitle,productCode:x.productCode,variantName:x.variantName,variantCode:x.variantCode,qty:x.qty,beforeQty:before,afterQty:after,unitCost:x.unitCost,note:s(note)||("Nhập kho "+code),createdBy:userId,created_at:now},{session});
        const batchCode=code+"-"+String(i+1).padStart(3,"0"),b=await batches.insertOne({batchCode,productId:p._id,productTitle:x.productTitle,productCode:x.productCode,variantName:x.variantName,variantCode:x.variantCode,importDate:now,importQty:x.qty,remainingQty:x.qty,reservedQty:0,unitCost:x.unitCost,importReceiptId:null,importHistoryId:h.insertedId,source:"IMPORT",sourceConfidence:"high",note:s(note),createdBy:userId,isActive:true,createdAt:now,updatedAt:now},{session});
        links.push({historyId:h.insertedId,batchId:b.insertedId,batchCode});}
      const doc={code,supplier:s(supplier),note:s(note),items:receiptItems,totalQty,totalAmount,status:"completed",createdBy:userId,created_at:now,updated_at:now},ins=await receipts.insertOne(doc,{session});
      for(const x of links){await histories.updateOne({_id:x.historyId},{$set:{referenceId:ins.insertedId,batchId:x.batchId,batchCode:x.batchCode}},{session});await batches.updateOne({_id:x.batchId},{$set:{importReceiptId:ins.insertedId}},{session});}
      if(draftId){const r=await drafts.updateOne({_id:new ObjectId(String(draftId)),status:"draft"},{$set:{status:"completed",receiptId:ins.insertedId,completedAt:now,updatedBy:userId,updatedAt:now}},{session});if(r.modifiedCount!==1)throw new Error("Phiếu nháp đã được xử lý bởi yêu cầu khác.");}
      result={...doc,_id:ins.insertedId};
    });return result;}finally{await session.endSession();}
  };
  if(path==="/api/inventory/import-drafts"&&request.method==="POST"){
    try{const rows=await normalize(body.items||[]),items=rows.map(x=>({productId:x.productId,productTitle:x.productTitle,productCode:x.productCode,thumbnail:"",variantName:x.variantName,variantCode:x.variantCode,qty:x.qty,unitCost:x.unitCost,total:x.total,currentQty:0})),totalQty=items.reduce((a,x)=>a+x.qty,0),totalAmount=items.reduce((a,x)=>a+x.total,0),code="NKD"+now.getFullYear().toString().slice(-2)+String(now.getMonth()+1).padStart(2,"0")+String(now.getDate()).padStart(2,"0")+new ObjectId().toString().slice(-5).toUpperCase(),doc={code,supplier:s(body.supplier),note:s(body.note),items,totalQty,totalAmount,status:"draft",createdBy:userId,updatedBy:userId,createdAt:now,updatedAt:now},r=await drafts.insertOne(doc);return json({success:true,message:"Đã lưu phiếu nhập nháp",draft:{...doc,_id:r.insertedId}},201,headers);}catch(e){return json({success:false,message:e.message},400,headers);}
  }
  const dm=path.match(/^\/api\/inventory\/import-drafts\/([^/]+)$/);
  if(dm&&["PUT","DELETE"].includes(request.method)){
    if(!valid(dm[1]))return json({success:false,message:"ID phiếu nháp không hợp lệ"},400,headers);const id=new ObjectId(dm[1]);
    if(request.method==="DELETE"){const r=await drafts.deleteOne({_id:id,status:"draft"});return r.deletedCount?json({success:true,message:"Đã xóa phiếu nháp"},200,headers):json({success:false,message:"Phiếu không tồn tại hoặc đã nhập kho, không thể xóa"},404,headers);}
    try{const rows=await normalize(body.items||[]),items=rows.map(x=>({productId:x.productId,productTitle:x.productTitle,productCode:x.productCode,thumbnail:"",variantName:x.variantName,variantCode:x.variantCode,qty:x.qty,unitCost:x.unitCost,total:x.total,currentQty:0})),totalQty=items.reduce((a,x)=>a+x.qty,0),totalAmount=items.reduce((a,x)=>a+x.total,0),r=await drafts.findOneAndUpdate({_id:id,status:"draft"},{$set:{supplier:s(body.supplier),note:s(body.note),items,totalQty,totalAmount,updatedBy:userId,updatedAt:now}},{returnDocument:"after"}),doc=r?.value||r;return doc?json({success:true,message:"Đã cập nhật phiếu nháp",draft:doc},200,headers):json({success:false,message:"Phiếu nháp không tồn tại hoặc đã nhập kho"},404,headers);}catch(e){return json({success:false,message:e.message},400,headers);}
  }
  if((path==="/api/inventory"||path==="/api/inventory/batch-import-multiple")&&request.method==="POST"||path==="/api/inventory-batch/import-multiple"&&request.method==="POST"){
    try{const receipt=await createReceipt(body.items,body.supplier,body.note,body.draftId||null);return json({success:true,message:"Nhập kho và tạo lô hàng thành công",receipt,data:{receipt}},201,headers);}catch(e){return json({success:false,message:e.message||"Không thể nhập kho"},400,headers);}
  }
  if(path==="/api/inventory-batch/import"&&request.method==="POST"){
    try{const receipt=await createReceipt([{productId:body.productId,variantName:body.variantName,variantCode:body.variantCode,qty:body.qty,unitCost:body.unitCost}],body.supplier,body.note),batch=await batches.findOne({importReceiptId:receipt._id});return json({success:true,message:"Nhập lô hàng thành công",data:{receipt,batch}},201,headers);}catch(e){return json({success:false,message:e.message},400,headers);}
  }
  if(path==="/api/inventory/sync-zero-costs"&&request.method==="POST"){
    const rows=await receipts.find({status:{$ne:"cancelled"}}).toArray(),ids=[...new Set(rows.flatMap(r=>(r.items||[]).map(x=>String(x.productId))))].filter(valid).map(x=>new ObjectId(x)),ps=ids.length?await products.find({_id:{$in:ids}},{projection:{variants:1}}).toArray():[],costMap=new Map();
    for(const p of ps)for(const v of p.variants||[])costMap.set(String(p._id)+"_"+s(v.name).toLowerCase(),n(v.unitCost));
    const ops=[];let updatedItems=0;
    for(const r of rows){let changed=false;for(const item of r.items||[]){if(n(item.unitCost)>0)continue;const cost=costMap.get(String(item.productId)+"_"+s(item.variantName).toLowerCase())||0;if(cost>0){item.unitCost=cost;item.total=n(item.qty)*cost;changed=true;updatedItems++;}}if(changed){r.totalAmount=(r.items||[]).reduce((sum,x)=>sum+n(x.qty)*n(x.unitCost),0);ops.push({updateOne:{filter:{_id:r._id},update:{$set:{items:r.items,totalAmount:r.totalAmount}}}});}}
    if(ops.length)await receipts.bulkWrite(ops);return json({success:true,message:"Đã đồng bộ giá vốn",updatedReceipts:ops.length,updatedItems,currency:"CNY"},200,headers);
  }
  if(path==="/api/inventory-batch/sync-costs"&&request.method==="POST"){
    const rows=await batches.find({$or:[{unitCost:{$exists:false}},{unitCost:null},{unitCost:0}]}).toArray(),ids=[...new Set(rows.filter(x=>valid(x.productId)).map(x=>String(x.productId)))].map(x=>new ObjectId(x)),ps=ids.length?await products.find({_id:{$in:ids}},{projection:{title:1,price:1,defaultPrice:1,variants:1}}).toArray():[],map=new Map(ps.map(p=>[String(p._id),p]));let updated=0,skipped=0,failed=0;const details=[];
    for(const b of rows){try{const p=map.get(String(b.productId));if(!p){skipped++;details.push({batchCode:b.batchCode,status:"skipped",reason:"Không tìm thấy sản phẩm"});continue;}const vs=p.variants||[],code=s(b.variantCode).toUpperCase(),name=s(b.variantName).toLowerCase();let v=code?vs.find(x=>s(x.variantCode).toUpperCase()===code):null;if(!v&&name){const m=vs.filter(x=>s(x.name).toLowerCase()===name);if(m.length>1){skipped++;details.push({batchCode:b.batchCode,status:"skipped",reason:"Tên biến thể bị trùng và lô chưa có variantCode"});continue;}v=m[0]||null;}if(vs.length&&!v){skipped++;details.push({batchCode:b.batchCode,status:"skipped",reason:"Không tìm thấy biến thể tương ứng"});continue;}const cost=Number(v?v.defaultPrice:(p.defaultPrice??p.price));if(!Number.isFinite(cost)||cost<=0){skipped++;details.push({batchCode:b.batchCode,status:"skipped",reason:"Không có defaultPrice hợp lệ"});continue;}const r=await batches.updateOne({_id:b._id,$or:[{unitCost:{$exists:false}},{unitCost:null},{unitCost:0}]},{$set:{unitCost:cost,sourceConfidence:"medium",note:[b.note,"Đồng bộ giá vốn từ Product.defaultPrice"].filter(Boolean).join(" | ")}});if(r.modifiedCount){updated++;details.push({batchCode:b.batchCode,unitCost:cost,currency:"CNY",status:"updated"});}else{skipped++;details.push({batchCode:b.batchCode,status:"skipped",reason:"Lô đã được cập nhật hoặc không còn đủ điều kiện"});}}catch(e){failed++;details.push({batchCode:b.batchCode,status:"failed",reason:e.message});}}
    return json({success:true,message:"Đồng bộ giá vốn hoàn tất",summary:{total:rows.length,updated,skipped,failed},details},200,headers);
  }
  if(path==="/api/inventory-history/sync-costs"&&request.method==="POST"){
    const rows=await histories.find({$or:[{unitCost:{$exists:false}},{unitCost:null},{unitCost:0}]}).toArray(),ids=[...new Set(rows.filter(x=>valid(x.productId)).map(x=>String(x.productId)))].map(x=>new ObjectId(x)),ps=ids.length?await products.find({_id:{$in:ids}},{projection:{title:1,variants:1}}).toArray():[],map=new Map(ps.map(p=>[String(p._id),p]));let updated=0,skipped=0,failed=0;const details=[];
    for(const h of rows){try{const p=map.get(String(h.productId));if(!p){skipped++;details.push({id:h._id,status:"skipped",reason:"Không tìm thấy sản phẩm"});continue;}const vs=p.variants||[],code=s(h.variantCode).toUpperCase(),name=s(h.variantName).toLowerCase();let v=code?vs.find(x=>s(x.variantCode).toUpperCase()===code):null;if(!v&&name){const m=vs.filter(x=>s(x.name).toLowerCase()===name);if(m.length===1)v=m[0];}if(!v){skipped++;details.push({id:h._id,status:"skipped",reason:code?"Không tìm thấy biến thể theo variantCode":"Không tìm thấy duy nhất một biến thể theo variantName"});continue;}const cost=Number(v.defaultPrice);if(!Number.isFinite(cost)||cost<=0){skipped++;details.push({id:h._id,status:"skipped",reason:"Biến thể chưa có defaultPrice hợp lệ"});continue;}const r=await histories.updateOne({_id:h._id,$or:[{unitCost:{$exists:false}},{unitCost:null},{unitCost:0}]},{$set:{unitCost:cost,variantCode:s(h.variantCode)||s(v.variantCode),variantName:s(h.variantName)||s(v.name),note:[h.note,"Đồng bộ giá vốn từ Product.variants.defaultPrice"].filter(Boolean).join(" | ")}});if(r.modifiedCount){updated++;details.push({id:h._id,variantName:v.name,variantCode:v.variantCode,batchCode:h.batchCode,unitCost:cost,currency:"CNY",status:"updated"});}else{skipped++;details.push({id:h._id,status:"skipped",reason:"Bản ghi đã được cập nhật hoặc không còn đủ điều kiện"});}}catch(e){failed++;details.push({id:h._id,status:"failed",reason:e.message});}}
    return json({success:true,message:"Đồng bộ giá vốn lịch sử kho hoàn tất",summary:{total:rows.length,updated,skipped,failed},details},200,headers);
  }
  if(path==="/api/inventory-batch/sync-variants-by-code"&&request.method==="POST"){
    const rows=await batches.find({isActive:{$ne:false},variantCode:{$nin:["",null]}}).toArray();let updated=0,skipped=0;
    for(const b of rows){const p=await getProduct(b.productId),v=(p?.variants||[]).find(x=>s(x.variantCode).toUpperCase()===s(b.variantCode).toUpperCase());if(v&&s(v.name)!==s(b.variantName)){await batches.updateOne({_id:b._id},{$set:{variantName:v.name,updatedAt:now}});await histories.updateMany({batchId:b._id},{$set:{variantName:v.name}});updated++;}else skipped++;}
    return json({success:true,message:"Đồng bộ Variant theo mã hoàn tất",summary:{total:rows.length,updated,skipped}},200,headers);
  }
  const im=path.match(/^\/api\/inventory-batch\/([^/]+)\/variant-identity$/);
  if(im&&request.method==="PATCH"){
    if(!valid(im[1]))return json({success:false,message:"Mã lô không hợp lệ"},400,headers);const b=await batches.findOne({_id:new ObjectId(im[1])});if(!b)return json({success:false,message:"Không tìm thấy lô nhập"},404,headers);const name=s(body.variantName),code=s(body.variantCode),p=await getProduct(b.productId);if(!p)return json({success:false,message:"Không tìm thấy sản phẩm của lô"},404,headers);if(Boolean(name)!==Boolean(code))return json({success:false,message:"Phải nhập đồng thời tên và mã Variant."},400,headers);if((p.variants||[]).length&&p.variants.filter(v=>s(v.name)===name&&s(v.variantCode)===code).length!==1)return json({success:false,message:"Tên và mã Variant phải khớp chính xác một phân loại."},400,headers);await batches.updateOne({_id:b._id},{$set:{variantName:name,variantCode:code,updatedAt:now}});await histories.updateMany({batchId:b._id},{$set:{variantName:name,variantCode:code}});if(b.importReceiptId)await receipts.updateOne({_id:b.importReceiptId},{$set:{"items.$[item].variantName":name,"items.$[item].variantCode":code}},{arrayFilters:[{"item.productId":b.productId,"item.variantName":b.variantName}]});return json({success:true,message:"Đã cập nhật tên và mã Variant cho lô.",batch:{_id:b._id,variantName:name,variantCode:code}},200,headers);
  }
  const rm=path.match(/^\/api\/inventory-batch\/([^/]+)\/remaining$/);
  if(rm&&request.method==="PATCH"){
    if(!valid(rm[1]))return json({success:false,message:"Mã lô không hợp lệ"},400,headers);const qty=Number(body.remainingQty),note=s(body.note);if(!Number.isSafeInteger(qty)||qty<0||!note)return json({success:false,message:"Tồn mới phải là số nguyên không âm và cần lý do điều chỉnh."},400,headers);const session=client.startSession();let data;
    try{await session.withTransaction(async()=>{const b=await batches.findOne({_id:new ObjectId(rm[1])},{session});if(!b||b.isActive===false)throw new Error("Không tìm thấy lô hoặc lô đã ngừng hoạt động");const p=await products.findOne({_id:b.productId},{session});if(!p)throw new Error("Không tìm thấy sản phẩm");const v=variantOf(p,b.variantCode,b.variantName),before=n(b.remainingQty),delta=qty-before,newProduct=n(p.qty)+delta,newVariant=v?n(v.qty)+delta:null;if(newProduct<0||newVariant!==null&&(newVariant<n(v.reservedQty)||newVariant<0))throw new Error("Tồn mới thấp hơn số đang giữ hoặc bị âm");const set={qty:newProduct,updated_at:now};if(v)set["variants."+p.variants.indexOf(v)+".qty"]=newVariant;await products.updateOne({_id:p._id},{$set:set},{session});await batches.updateOne({_id:b._id},{$set:{remainingQty:qty,note:[b.note,"Điều chỉnh "+before+" → "+qty+": "+note].filter(Boolean).join(" | "),updatedAt:now}},{session});if(delta)await histories.insertOne({type:"adjustment",referenceType:"InventoryBatch",referenceId:b._id,referenceCode:b.batchCode,productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:b.variantName||"",variantCode:b.variantCode||"",batchId:b._id,batchCode:b.batchCode,qty:delta,beforeQty:n(p.qty),afterQty:newProduct,unitCost:n(b.unitCost),note,createdBy:userId,rollback:false,created_at:now},{session});data={batchId:b._id,oldBatchQty:before,newBatchQty:qty,oldProductQty:n(p.qty),newProductQty:newProduct};});return json({success:true,message:"Điều chỉnh tồn kho thành công",data},200,headers);}catch(e){return json({success:false,message:e.message},400,headers);}finally{await session.endSession();}
  }
  const am=path.match(/^\/api\/inventory-batch\/products\/([^/]+)\/adjust-actual-stock$/);
  if(am&&request.method==="PATCH"){
    const p=await getProduct(am[1]);if(!p)return json({success:false,message:"Không tìm thấy sản phẩm"},404,headers);const qty=Number(body.actualQty),note=s(body.note);if(!Number.isSafeInteger(qty)||qty<0||!note)return json({success:false,message:"Tồn thực tế phải là số nguyên không âm và cần lý do."},400,headers);const vs=p.variants||[],v=vs.length?vs.find(x=>s(x.variantCode)===s(body.variantCode)):null;if(vs.length&&!v)return json({success:false,message:"Không tìm thấy Variant"},400,headers);if(v&&qty<n(v.reservedQty))return json({success:false,message:"Tồn thực tế không được thấp hơn số lượng đang giữ."},400,headers);const old=v?n(v.qty):n(p.qty),delta=qty-old,newQty=v?vs.reduce((sum,x)=>sum+(x===v?qty:n(x.qty)),0):qty,set={qty:newQty,updated_at:now};if(v)set["variants."+vs.indexOf(v)+".qty"]=qty;await products.updateOne({_id:p._id},{$set:set});if(delta)await histories.insertOne({type:"adjustment",referenceType:"Product",referenceId:p._id,referenceCode:v?.variantCode||p.code||"",productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:v?.name||"",variantCode:v?.variantCode||"",qty:delta,beforeQty:old,afterQty:qty,note,createdBy:userId,rollback:false,created_at:now});return json({success:true,message:"Điều chỉnh tồn thực tế thành công",data:{productId:p._id,oldQty:old,actualQty:qty,difference:delta,productQty:newQty}},200,headers);
  }
  const sm=path.match(/^\/api\/inventory-batch\/products\/([^/]+)\/subtract-total-batch-qty$/);
  if(sm&&request.method==="PATCH"){
    const p=await getProduct(sm[1]);if(!p)return json({success:false,message:"Không tìm thấy sản phẩm"},404,headers);const qty=Number(body.qtyToSubtract),note=s(body.note);if(!Number.isSafeInteger(qty)||qty<=0||!note)return json({success:false,message:"Số lượng cần trừ phải là số nguyên dương và cần lý do."},400,headers);const v=variantOf(p,body.variantCode,body.variantName),filter={productId:p._id,isActive:{$ne:false},remainingQty:{$gt:0}};if(v)filter.variantCode=v.variantCode;else filter.$or=[{variantCode:""},{variantCode:null}];const session=client.startSession();let data;
    try{await session.withTransaction(async()=>{const list=await batches.find(filter,{session}).sort({importDate:1,createdAt:1,_id:1}).toArray(),total=list.reduce((sum,b)=>sum+n(b.remainingQty),0);if(qty>total)throw new Error("Số lượng cần trừ vượt tổng tồn lô ("+total+")");let left=qty;const affected=[];for(const b of list){if(!left)break;const before=n(b.remainingQty),take=Math.min(before,left),after=before-take;await batches.updateOne({_id:b._id,remainingQty:before},{$set:{remainingQty:after,isActive:after>0,updatedAt:now}},{session});await histories.insertOne({type:"adjustment",referenceType:"InventoryBatch",referenceId:b._id,referenceCode:b.batchCode,productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:b.variantName||"",variantCode:b.variantCode||"",batchId:b._id,batchCode:b.batchCode,unitCost:n(b.unitCost),qty:-take,beforeQty:before,afterQty:after,note,createdBy:userId,rollback:false,created_at:now},{session});affected.push({batchId:b._id,batchCode:b.batchCode,beforeQty:before,deductedQty:take,afterQty:after});left-=take;}if(left)throw new Error("Không thể phân bổ đủ số lượng cần trừ");data={totalBefore:total,deductedQty:qty,totalAfter:total-qty,affectedBatches:affected};});return json({success:true,message:"Đã trừ tổng tồn lô theo FIFO",data},200,headers);}catch(e){return json({success:false,message:e.message},400,headers);}finally{await session.endSession();}
  }
  if(path==="/api/inventory-batch/backfill-current-stock"&&request.method==="POST"){
    const all=await products.find({},{projection:{_id:1,title:1,code:1,qty:1,variants:1}}).toArray();let created=0,skipped=0;
    for(const p of all){const vs=(p.variants||[]).length?p.variants:[{name:"",variantCode:"",qty:p.qty}];for(const v of vs){const code=s(v.variantCode),name=s(v.name),filter={productId:p._id,isActive:{$ne:false}};if(code)filter.variantCode=code;else if(name)filter.variantName=name;else filter.$or=[{variantCode:""},{variantCode:null}];const existing=await batches.find(filter).toArray(),total=existing.reduce((sum,b)=>sum+n(b.remainingQty),0),gap=Math.max(0,n(v.qty)-total);if(!gap){skipped++;continue;}const batchCode="OPEN-"+p._id.toString().slice(-6)+"-"+new ObjectId().toString().slice(-8).toUpperCase(),doc={batchCode,productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:name,variantCode:code,importDate:now,importQty:gap,remainingQty:gap,reservedQty:0,unitCost:n(v.unitCost||v.defaultPrice),source:"OPENING",sourceConfidence:"low",note:"Backfill tồn đầu kỳ từ tồn sản phẩm",createdBy:userId,isActive:true,createdAt:now,updatedAt:now};const ins=await batches.insertOne(doc);await histories.insertOne({type:"import",referenceType:"InventoryBatch",referenceId:ins.insertedId,referenceCode:batchCode,productId:p._id,productTitle:p.title||"",productCode:p.code||"",variantName:name,variantCode:code,batchId:ins.insertedId,batchCode,qty:gap,beforeQty:total,afterQty:n(v.qty),unitCost:doc.unitCost,note:doc.note,createdBy:userId,created_at:now});created++;}}
    return json({success:true,message:"Đã bổ sung các lô tồn đầu kỳ còn thiếu",summary:{products:all.length,created,skipped}},200,headers);
  }
  if(path==="/api/inventory-batch/rebuild-historical"&&request.method==="POST"){
    if(body.confirm!==true)return json({success:false,message:"Gửi confirm:true để xác nhận dựng lại dữ liệu lô."},400,headers);
    const session=client.startSession();let report;
    try{await session.withTransaction(async()=>{
      const existing=await batches.countDocuments({},{session});if(existing>0&&body.replace!==true)throw new Error("Đã có dữ liệu lô. Gửi replace:true chỉ khi đã sao lưu và muốn dựng lại toàn bộ.");if(existing>0)await batches.deleteMany({},{session});
      const rows=await histories.find({$or:[{type:"import",qty:{$gt:0}},{type:{$in:["order","export","adjustment","cancel"]},qty:{$ne:0}}],rollback:{$ne:true}}).sort({created_at:1,_id:1}).session(session).toArray();
      const cache=new Map(),getP=async id=>{const k=String(id);if(!cache.has(k))cache.set(k,await products.findOne({_id:valid(k)?new ObjectId(k):id},{session}));return cache.get(k);};
      const identity=async h=>{const p=await getP(h.productId);if(!p)return null;const vs=p.variants||[],code=s(h.variantCode),name=s(h.variantName);let v=code?vs.find(x=>s(x.variantCode).toUpperCase()===code.toUpperCase()):null;if(!v&&name){const found=vs.filter(x=>s(x.name).toLowerCase()===name.toLowerCase());if(found.length===1)v=found[0];}return {product:p,variantCode:s(v?.variantCode||code),variantName:s(v?.name||name)};};
      const imports=[],outbound=[];for(const h of rows){const id=await identity(h);if(!id)continue;const x={...h,productId:id.product._id,variantCode:id.variantCode,variantName:id.variantName};if(h.type==="import"&&n(h.qty)>0)imports.push(x);else if(["order","export","adjustment"].includes(h.type)&&n(h.qty)<0)outbound.push(x);}
      const groupKey=x=>String(x.productId)+"::"+(s(x.variantCode).toUpperCase()||"NAME:"+s(x.variantName).toLowerCase()),rebuilt=[];
      for(const h of imports){const p=await getP(h.productId),ref=s(h.referenceCode)||String(h._id).slice(-6);rebuilt.push({batchCode:"H-"+ref+"-"+String(h._id).slice(-8),productId:h.productId,productTitle:h.productTitle||p?.title||"",productCode:h.productCode||p?.code||"",variantCode:h.variantCode,variantName:h.variantName,importDate:h.created_at||now,importQty:n(h.qty),remainingQty:n(h.qty),reservedQty:0,unitCost:n(h.unitCost||h.costPrice),importReceiptId:h.referenceType==="InventoryReceipt"?h.referenceId:null,importHistoryId:h._id,source:"OTHER",sourceConfidence:"high",note:"Dựng từ lịch sử nhập "+ref,isActive:true,createdAt:now,updatedAt:now});}
      rebuilt.sort((a,b)=>new Date(a.importDate)-new Date(b.importDate));let inferredOutbound=0;
      for(const h of outbound){let left=Math.abs(n(h.qty));for(const b of rebuilt.filter(x=>groupKey(x)===groupKey(h)&&new Date(x.importDate)<=new Date(h.created_at||now))){if(left<=0)break;const take=Math.min(n(b.remainingQty),left);b.remainingQty-=take;left-=take;}if(left>0)inferredOutbound+=left;}
      const allProducts=await products.find({},{session}).toArray();let openingBatches=0,discrepancy=0;
      for(const p of allProducts){const vs=(p.variants||[]).length?p.variants:[{name:"",variantCode:"",qty:p.qty}];for(const v of vs){const row={productId:p._id,variantCode:s(v.variantCode),variantName:s(v.name)},related=rebuilt.filter(b=>String(b.productId)===String(p._id)&&s(b.variantCode).toUpperCase()===row.variantCode.toUpperCase()&&s(b.variantName).toLowerCase()===row.variantName.toLowerCase()),calculated=related.reduce((sum,b)=>sum+n(b.remainingQty),0),delta=n(v.qty)-calculated;discrepancy+=Math.abs(delta);if(delta>0){const suffix=(row.variantCode||row.variantName||"BASE").replace(/[^a-z0-9]/gi,"").slice(-16)||"BASE";rebuilt.push({batchCode:"OPEN-"+String(p._id).slice(-6)+"-"+suffix+"-"+new ObjectId().toString().slice(-5),productId:p._id,productTitle:p.title||"",productCode:p.code||p.productCode||p.sku||"",variantCode:row.variantCode,variantName:row.variantName,importDate:p.created_at||now,importQty:delta,remainingQty:delta,reservedQty:0,unitCost:0,source:"OPENING",sourceConfidence:"low",note:"Tồn đầu kỳ chưa xác định được phiếu/lô nhập gốc",isActive:true,createdAt:now,updatedAt:now});openingBatches++;}else if(delta<0){let left=Math.abs(delta);for(const b of related){if(!left)break;const take=Math.min(n(b.remainingQty),left);b.remainingQty-=take;left-=take;}}}}
      const validBatches=rebuilt.filter(b=>n(b.importQty)>0);if(validBatches.length)await batches.insertMany(validBatches,{session,ordered:true});
      report={importedHistoryRows:imports.length,outboundHistoryRows:outbound.length,createdBatches:validBatches.length,openingBatches,unlinkedHistoricalOutboundQty:inferredOutbound,absoluteReconciliationDifferenceBeforeOpening:discrepancy};
    });return json({success:true,message:"Dựng dữ liệu lô lịch sử hoàn tất",report},200,headers);}
    catch(e){return json({success:false,message:e.message||"Không thể dựng lô lịch sử"},400,headers);}finally{await session.endSession();}
  }

  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);

  const allocMatch=path.match(/^\/api\/inventory-batch\/orders\/([^/]+)\/allocations$/);
  if(allocMatch&&request.method==="PUT"){
    if(!valid(allocMatch[1]))return json({success:false,message:"orderId không hợp lệ"},400,headers);
    const orders=db.collection("orders"),order=await orders.findOne({_id:new ObjectId(allocMatch[1])});
    if(!order)return json({success:false,message:"Không tìm thấy đơn hàng"},404,headers);
    if(order.stockDeducted)return json({success:false,message:"Đơn đã trừ kho, không thể đổi phân bổ lô"},409,headers);
    if(!Array.isArray(body.items))return json({success:false,message:"items phải là mảng"},400,headers);
    const processed=new Set();
    try{
      for(const input of body.items){
        if(!valid(input.productId))throw new Error("productId không hợp lệ");
        const p=await getProduct(input.productId);if(!p)throw new Error("Không tìm thấy sản phẩm");
        const v=variantOf(p,input.variantCode,input.variantName),code=s(v?.variantCode||""),name=s(v?.name||"");
        const item=(order.items||[]).find(x=>String(x.productId)===String(p._id)&&(code?s(x.variantCode)===code:s(x.variantName)===name));
        if(!item)throw new Error("Không tìm thấy sản phẩm/biến thể trong đơn: "+p._id);
        const key=String(p._id)+"::"+(code||name);if(processed.has(key))throw new Error("Một sản phẩm/biến thể không được phân bổ lặp lại");processed.add(key);
        const allocations=Array.isArray(input.batchAllocations)?input.batchAllocations:[],seen=new Set();let sum=0;const normalized=[];
        for(const a of allocations){if(!valid(a.batchId))throw new Error("batchId không hợp lệ");if(seen.has(String(a.batchId)))throw new Error("Một lô không được chọn lặp lại");seen.add(String(a.batchId));const qty=n(a.qty);if(!Number.isSafeInteger(qty)||qty<=0)throw new Error("Số lượng phân bổ phải là số nguyên dương");
          const filter={_id:new ObjectId(String(a.batchId)),productId:p._id,isActive:{$ne:false}};if(v)filter.variantCode=v.variantCode;else filter.$or=[{variantCode:""},{variantCode:null}];const b=await batches.findOne(filter);if(!b)throw new Error("Lô không thuộc đúng sản phẩm/biến thể");
          const own=(item.reservedBatchAllocations||[]).filter(x=>String(x.batchId)===String(b._id)).reduce((t,x)=>t+n(x.qty),0),available=n(b.remainingQty)-n(b.reservedQty)+own;if(available<qty)throw new Error("Lô "+b.batchCode+" chỉ còn khả dụng "+Math.max(0,available));
          sum+=qty;normalized.push({batchId:b._id,batchCode:b.batchCode,variantCode:code,variantName:name,qty,unitCost:n(b.unitCost)});
        }
        if(sum!==n(item.qty))throw new Error("Tổng phân bổ lô phải bằng số lượng đơn ("+n(item.qty)+").");
        item.variantCode=code;item.variantName=name;item.batchAllocations=normalized;
      }
      await orders.updateOne({_id:order._id},{$set:{items:order.items,updated_at:now}});
      const updated=await orders.findOne({_id:order._id});return json({success:true,message:"Đã lưu phân bổ lô (chưa trừ kho)",order:updated},200,headers);
    }catch(e){return json({success:false,message:e.message},400,headers);}
  }
  const deductMatch=path.match(/^\/api\/inventory-batch\/orders\/([^/]+)\/deduct$/);
  if(deductMatch&&request.method==="POST"){
    if(!valid(deductMatch[1]))return json({success:false,message:"orderId không hợp lệ"},400,headers);
    const session=client.startSession();let result;
    try{await session.withTransaction(async()=>{
      const orders=db.collection("orders"),order=await orders.findOne({_id:new ObjectId(deductMatch[1])},{session});if(!order)throw new Error("Không tìm thấy đơn hàng");
      if(order.stockDeducted){result={alreadyDeducted:true,orderId:order._id};return;}
      const changed=[],historyRows=[];
      for(const item of order.items||[]){const qty=n(item.qty),alloc=Array.isArray(item.batchAllocations)?item.batchAllocations:[],sum=alloc.reduce((t,a)=>t+n(a.qty),0);if(qty<=0)continue;if(sum!==qty)throw new Error("Chưa phân bổ đủ lô cho "+(item.productTitle||item.productId));
        for(const a of alloc){const bid=valid(a.batchId)?new ObjectId(String(a.batchId)):null;if(!bid)throw new Error("batchId không hợp lệ");const b=await batches.findOne({_id:bid},{session});if(!b)throw new Error("Không tìm thấy lô "+(a.batchCode||""));const take=n(a.qty);if(take<=0)continue;
          const filter={_id:bid,remainingQty:{$gte:take}};const update={$inc:{remainingQty:-take},$set:{updatedAt:now}};if(order.stockReserved){filter.reservedQty={$gte:take};update.$inc.reservedQty=-take;}else filter.$expr={$gte:[{$subtract:["$remainingQty",{$ifNull:["$reservedQty",0]}]},take]};
          const changedBatch=await batches.updateOne(filter,update,{session});if(!changedBatch.matchedCount)throw new Error("Tồn khả dụng của lô "+b.batchCode+" không đủ hoặc đã thay đổi.");
          historyRows.push({type:"order",referenceType:"Order",referenceId:order._id,referenceCode:order.code||"",productId:item.productId,productTitle:item.productTitle||"",productCode:item.productCode||"",variantName:item.variantName||"",variantCode:item.variantCode||"",batchId:bid,batchCode:b.batchCode,qty:-take,beforeQty:n(b.remainingQty),afterQty:n(b.remainingQty)-take,unitCost:n(b.unitCost),note:"Xuất kho theo đơn hàng "+(order.code||order._id),createdBy:userId,rollback:false,created_at:now});
          changed.push({batchId:bid,batchCode:b.batchCode,qty:take});
        }
      }
      if(historyRows.length)await histories.insertMany(historyRows,{session,ordered:true});
      await orders.updateOne({_id:order._id,stockDeducted:{$ne:true}},{$set:{stockDeducted:true,stockReserved:false,stockDeductedAt:now,updated_at:now}},{session});
      result={alreadyDeducted:false,orderId:order._id,batches:changed,historyRecords:historyRows.length};
    });return json({success:true,message:result.alreadyDeducted?"Đơn hàng đã được xuất kho trước đó":"Xuất kho theo lô thành công",data:result},200,headers);}
    catch(e){return json({success:false,message:e.message},400,headers);}finally{await session.endSession();}
  }
  if(path==="/api/inventory-history/rebuild"&&request.method==="POST"){
    const orders=Array.isArray(body.orders)?body.orders:[];if(!orders.length)return json({success:false,message:"Danh sách orders không hợp lệ"},400,headers);
    for(const o of orders)if(!o?._id||!valid(o._id)||!o.code||!Array.isArray(o.items))return json({success:false,message:"Đơn hàng gửi lên thiếu _id, code hoặc items không hợp lệ"},400,headers);
    const session=client.startSession();const summary={totalOrders:orders.length,processedOrders:0,skippedOrders:0,totalItems:0,createdHistory:0,skippedItems:0,deletedHistory:0};
    try{await session.withTransaction(async()=>{
      const sorted=[...orders].sort((a,b)=>new Date(a.created_at||0)-new Date(b.created_at||0));
      if(body.replace===true){const d=await histories.deleteMany({referenceType:"Order",referenceId:{$in:sorted.map(o=>new ObjectId(o._id))},type:"order"},{session});summary.deletedHistory=d.deletedCount||0;}
      const docs=[];
      for(const o of sorted){if(o.stockDeducted!==true||!o.items.length){summary.skippedOrders++;continue;}
        if(body.replace!==true&&await histories.findOne({referenceType:"Order",referenceId:new ObjectId(o._id),type:"order"},{session,projection:{_id:1}})){summary.skippedOrders++;continue;}
        for(const item of o.items){summary.totalItems++;if(!valid(item.productId)||!Number.isSafeInteger(n(item.qty))||n(item.qty)<=0){summary.skippedItems++;continue;}
          docs.push({type:"order",referenceType:"Order",referenceId:new ObjectId(o._id),referenceCode:o.code,productId:new ObjectId(String(item.productId)),productTitle:item.productTitle||"",productCode:item.productCode||"",variantName:item.variantName||"",variantCode:item.variantCode||"",qty:-Math.abs(n(item.qty)),beforeQty:n(item.beforeQty),afterQty:n(item.afterQty),note:"Xuất kho theo đơn hàng "+o.code,createdBy:userId,rollback:false,created_at:o.created_at?new Date(o.created_at):now});}
        summary.processedOrders++;
      }
      if(docs.length){const inserted=await histories.insertMany(docs,{session,ordered:true});summary.createdHistory=inserted.length;}
    });return json({success:true,message:"Tạo lại lịch sử xuất kho thành công",...summary},200,headers);}
    catch(e){return json({success:false,message:e.message||"Không thể tạo lại lịch sử xuất kho"},400,headers);}finally{await session.endSession();}
  }

}

async function handleCategoryRead(request, db, headers, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const categories = db.collection("categories");
  if (path === "/api/categorys" && request.method === "GET") {
    const rows = await categories.find({}).sort({ name: 1 }).toArray();
    return json({ success: true, categorys: rows, total: rows.length }, 200, headers);
  }
  const match = path.match(/^\/api\/categorys\/([^/]+)$/);
  if (match && request.method === "GET") {
    if (!ObjectId.isValid(match[1])) return json({ success: false, message: "ID danh mục không hợp lệ" }, 400, headers);
    const category = await categories.findOne({ _id: new ObjectId(match[1]) });
    if (!category) return json({ success: false, message: "Không tìm thấy danh mục" }, 404, headers);
    return json({ success: true, category }, 200, headers);
  }
  return json({ success: false, error: "API_NOT_MIGRATED", path }, 501, headers);
}

async function handleCostRead(request, env, db, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const productsCollection = db.collection("products");
  const histories = db.collection("costhistories");
  const parseCost = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return Number(n.toFixed(4));
  };
  const saveCost = async (productId, variantIndex, rawCost, note = "") => {
    if (!ObjectId.isValid(productId)) return { error: "productId không hợp lệ", status: 400 };
    const index = Number(variantIndex);
    if (!Number.isInteger(index) || index < 0) return { error: "variantIndex không hợp lệ", status: 400 };
    const unitCost = parseCost(rawCost);
    if (unitCost === null) return { error: "unitCost phải là số không âm", status: 400 };
    const id = new ObjectId(productId);
    const product = await productsCollection.findOne({ _id: id }, { projection: { title:1, code:1, variants:1 } });
    if (!product) return { error: "Không tìm thấy sản phẩm", status: 404 };
    const variant = product.variants?.[index];
    if (!variant) return { error: "Không tìm thấy biến thể", status: 404 };
    const oldUnitCost = Number(variant.unitCost || 0);
    await productsCollection.updateOne({ _id:id }, { $set: { ["variants."+index+".unitCost"]:unitCost, updated_at:new Date() } });
    if (oldUnitCost !== unitCost) {
      await histories.insertOne({
        productId:id, productTitle:product.title || "", productCode:product.code || "",
        variantName:variant.name || "", oldUnitCost, newUnitCost:unitCost,
        changedBy:auth.user.username || auth.user._id.toString(),
        note:String(note || "").slice(0,1000), createdAt:new Date(), updatedAt:new Date()
      });
    }
    return { unitCost };
  };

  if (path === "/api/admin/cost-management/bulk" && request.method === "PATCH") {
    const body = await request.json().catch(() => null);
    const updates = body?.items;
    if (!Array.isArray(updates) || updates.length === 0) return json({success:false,message:"items phải là mảng không rỗng"},400,headers);
    if (updates.length > 500) return json({success:false,message:"Tối đa 500 biến thể mỗi lần"},400,headers);
    let updated = 0;
    for (const item of updates) {
      const result = await saveCost(String(item.productId || ""), item.variantIndex, item.unitCost, item.note || "Cập nhật hàng loạt");
      if (result.error) return json({success:false,message:result.error},result.status,headers);
      updated++;
    }
    return json({success:true,updated,message:"Đã cập nhật "+updated+" biến thể"},200,headers);
  }

  const oneMatch = path.match(/^\/api\/admin\/cost-management\/([^/]+)\/(\d+)$/);
  if (oneMatch && request.method === "PATCH") {
    const body = await request.json().catch(() => null);
    if (!body || body.unitCost === undefined) return json({success:false,message:"Thiếu unitCost"},400,headers);
    const result = await saveCost(oneMatch[1], oneMatch[2], body.unitCost, body.note);
    if (result.error) return json({success:false,message:result.error},result.status,headers);
    return json({success:true,message:"Đã cập nhật giá vốn",unitCost:result.unitCost},200,headers);
  }

  if (path === "/api/admin/cost-management/sync" && request.method === "POST") {
    const allProducts = await productsCollection.find({}, {projection:{_id:1,variants:1}}).toArray();
    const operations = [];
    let totalVariants=0, syncedVariants=0, skippedVariants=0;
    for (const product of allProducts) {
      const set = {};
      for (let i=0;i<(product.variants||[]).length;i++) {
        const variant=product.variants[i], raw=variant.defaultPrice;
        totalVariants++;
        if (raw===null || raw===undefined || raw==="" || !Number.isFinite(Number(raw)) || Number(raw)<0) { skippedVariants++; continue; }
        const cost=Number(raw);
        if (Number(variant.unitCost)!==cost) { set["variants."+i+".unitCost"]=cost; syncedVariants++; }
      }
      if (Object.keys(set).length) operations.push({updateOne:{filter:{_id:product._id},update:{$set:set}}});
    }
    if (operations.length) await productsCollection.bulkWrite(operations);
    return json({success:true,message:"Đồng bộ giá vốn thành công",currency:"CNY",data:{totalProducts:allProducts.length,totalVariants,syncedVariants,skippedVariants,unchangedVariants:totalVariants-syncedVariants-skippedVariants,updatedProducts:operations.length}},200,headers);
  }

  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
  if (path === "/api/admin/cost-management") {
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
    const type = String(url.searchParams.get("type") || "all");
    const filter = {};
    if (["1", "2", "3"].includes(type)) filter.type = type;
    if (search) filter.$or = ["title", "code", "brand"].map(key => ({ [key]: { $regex: workerEscapeRegex(search), $options: "i" } }));
    const products = await db.collection("products").find(filter, { projection: { title:1, code:1, type:1, thumbnail:1, variants:1 } }).sort({ title:1 }).toArray();
    let rows = products.flatMap(product => (product.variants || []).map((variant, variantIndex) => ({
      productId:String(product._id), productTitle:product.title || "", productCode:product.code || "",
      type:product.type || "1", thumbnail:product.thumbnail || "", variantIndex,
      variantName:variant.name || "", sku:variant.sku || variant.code || "",
      unitCost:Number(variant.unitCost || 0), qty:Number(variant.qty || 0),
      price:Number(variant.price || 0), defaultPrice:Number(variant.defaultPrice || 0),
    })));
    const status = String(url.searchParams.get("costStatus") || "all");
    if (status === "missing") rows = rows.filter(row => row.unitCost <= 0);
    if (status === "set") rows = rows.filter(row => row.unitCost > 0);
    const total = rows.length;
    const summary = {
      variants:products.reduce((n,p)=>n+(p.variants || []).length,0),
      missing:products.reduce((n,p)=>n+(p.variants || []).filter(v=>Number(v.unitCost || 0)<=0).length,0),
      configured:products.reduce((n,p)=>n+(p.variants || []).filter(v=>Number(v.unitCost || 0)>0).length,0),
    };
    return json({ success:true, items:rows.slice((page-1)*limit,page*limit), summary, pagination:{page,limit,total,totalPages:Math.ceil(total/limit),hasMore:page*limit<total} },200,headers);
  }
  if (path === "/api/admin/cost-management/history") {
    const filter = {};
    const productId = String(url.searchParams.get("productId") || "");
    if (productId && ObjectId.isValid(productId)) filter.productId = new ObjectId(productId);
    const history = db.collection("costhistories");
    const [items,total] = await Promise.all([
      history.find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray(),
      history.countDocuments(filter),
    ]);
    return json({ success:true, items, pagination:{page,limit,total,totalPages:Math.ceil(total/limit)} },200,headers);
  }
  return json({ success:false,error:"API_NOT_MIGRATED",path },501,headers);
}

const ACTIVE_WEBSITE_ORDER_STATUSES = ["pending", "confirmed", "shipping"];
const numberOf = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};
const cleanText = (value) => String(value || "").trim();
const reservationVariantKey = (productId, code, name = "") => {
  const normalizedCode = cleanText(code).toUpperCase();
  if (normalizedCode) return productId + ":CODE:" + normalizedCode;
  const normalizedName = cleanText(name).toLowerCase();
  return normalizedName ? productId + ":NAME:" + normalizedName : productId + ":DEFAULT";
};

async function reconcileWorkerInventoryReservations(db, { apply = true } = {}) {
  const locks = db.collection("inventory_reservation_locks");
  const lockId = "global";
  const owner = crypto.randomUUID();
  const now = new Date();
  const lockDoc = { _id: lockId, owner, expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000) };

  try {
    try {
      await locks.insertOne(lockDoc);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const expired = await locks.deleteOne({ _id: lockId, expiresAt: { $lte: now } });
      if (!expired.deletedCount) {
        return { success: false, applied: false, blocked: true, locked: true, message: "Một tiến trình khác đang đối soát hàng giữ." };
      }
      await locks.insertOne(lockDoc);
    }

    const [products, websiteOrders, shopeeOrders] = await Promise.all([
      db.collection("products").find({}, { projection: { _id: 1, title: 1, reservedQty: 1, variants: 1 } }).toArray(),
      db.collection("orders").find({ status: { $in: ACTIVE_WEBSITE_ORDER_STATUSES }, stockReserved: true }, { projection: { _id: 1, code: 1, status: 1, stockReserved: 1, items: 1 } }).toArray(),
      db.collection("shopeeorders").find({ "items.reservedQty": { $gt: 0 } }, { projection: { _id: 1, orderSn: 1, orderStatus: 1, items: 1 } }).toArray(),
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
        websiteProductTotals.set(productId, (websiteProductTotals.get(productId) || 0) + qty);
        if (productMap.get(productId)?.variants?.length) {
          const key = reservationVariantKey(productId, item.variantCode, item.variantName);
          websiteVariantTotals.set(key, (websiteVariantTotals.get(key) || 0) + qty);
        }
        const allocations = Array.isArray(item.reservedBatchAllocations) ? item.reservedBatchAllocations : [];
        const allocatedQty = allocations.reduce((sum, allocation) => sum + numberOf(allocation.qty), 0);
        if (Math.abs(allocatedQty - qty) > 0.000001) websiteReservationsWithoutBatchAllocation += 1;
        for (const allocation of allocations) {
          const batchId = String(allocation.batchId || "");
          const allocationQty = numberOf(allocation.qty);
          if (!batchId || !allocationQty) continue;
          batchReservationTotals.set(batchId, (batchReservationTotals.get(batchId) || 0) + allocationQty);
        }
      }
    }

    for (const order of shopeeOrders) {
      for (const item of order.items || []) {
        const qty = numberOf(item.reservedQty);
        if (!qty) continue;
        const productId = String(item.productId || "");
        const variantCode = cleanText(item.variantCode);
        if (!productId || !variantCode) {
          unmatched.push({ source: "shopee", orderCode: order.orderSn, productId, variantCode, qty, reason: "Thiếu productId hoặc variantCode cho hàng đang giữ" });
          continue;
        }
        const status = cleanText(order.orderStatus).toUpperCase();
        if (status === "CANCELLED" || status === "COMPLETED") {
          unmatched.push({ source: "shopee", orderCode: order.orderSn, productId, variantCode, qty, reason: "Đơn " + status + " vẫn còn reservedQty; cần xử lý trạng thái kho trước khi đối soát." });
        }
        const key = reservationVariantKey(productId, variantCode, item.variantName);
        shopeeVariantTotals.set(key, (shopeeVariantTotals.get(key) || 0) + qty);
        shopeeReservationLines += 1;
      }
    }

    const shouldApply = apply === true && unmatched.length === 0;
    const changedProducts = [];
    let variantsChanged = 0;
    let productCountersChanged = 0;

    for (const product of products) {
      const productId = String(product._id);
      const variants = Array.isArray(product.variants) ? product.variants : [];
      const nextVariants = variants.map((variant) => {
        const key = reservationVariantKey(productId, variant.variantCode, variant.name);
        const nextReserved = (websiteVariantTotals.get(key) || 0) + (shopeeVariantTotals.get(key) || 0);
        if (numberOf(variant.reservedQty) !== nextReserved) variantsChanged += 1;
        return { ...variant, reservedQty: nextReserved };
      });
      const nextProductReserved = nextVariants.length
        ? nextVariants.reduce((sum, variant) => sum + numberOf(variant.reservedQty), 0)
        : websiteProductTotals.get(productId) || 0;
      const productChanged = numberOf(product.reservedQty) !== nextProductReserved;
      const changedVariantIndexes = nextVariants.map((variant, index) => ({
        variant, index, changed: numberOf(variants[index]?.reservedQty) !== numberOf(variant.reservedQty),
      })).filter((entry) => entry.changed);

      if (productChanged) productCountersChanged += 1;
      if (!productChanged && !changedVariantIndexes.length) continue;
      changedProducts.push({ productId, title: product.title || "", oldProductReservedQty: numberOf(product.reservedQty), newProductReservedQty: nextProductReserved, changedVariants: changedVariantIndexes.length });

      if (shouldApply) {
        const update = { reservedQty: nextProductReserved, updated_at: new Date() };
        const arrayFilters = [];
        for (const entry of changedVariantIndexes) {
          const identifier = "variant" + entry.index;
          update["variants.$[" + identifier + "].reservedQty"] = numberOf(entry.variant.reservedQty);
          const code = cleanText(entry.variant.variantCode);
          if (code) arrayFilters.push({ [identifier + ".variantCode"]: code });
          else arrayFilters.push({ [identifier + ".name"]: cleanText(entry.variant.name) });
        }
        await db.collection("products").updateOne({ _id: product._id }, { $set: update }, arrayFilters.length ? { arrayFilters } : {});
      }
    }

    let batchesChanged = 0;
    let batchesSkipped = false;
    if (websiteReservationsWithoutBatchAllocation === 0) {
      const batches = await db.collection("inventorybatches").find({ isActive: true }, { projection: { _id: 1, reservedQty: 1 } }).toArray();
      const operations = [];
      for (const batch of batches) {
        const nextReserved = batchReservationTotals.get(String(batch._id)) || 0;
        if (numberOf(batch.reservedQty) === nextReserved) continue;
        batchesChanged += 1;
        operations.push({ updateOne: { filter: { _id: batch._id }, update: { $set: { reservedQty: nextReserved } } } });
      }
      if (shouldApply && operations.length) await db.collection("inventorybatches").bulkWrite(operations, { ordered: false });
    } else {
      batchesSkipped = true;
    }

    return {
      success: true, applied: shouldApply, preview: apply !== true, blocked: unmatched.length > 0,
      summary: {
        productsScanned: products.length, productsChanged: changedProducts.length,
        productCountersChanged, variantsChanged, activeWebsiteOrders: websiteOrders.length,
        activeShopeeOrders: shopeeOrders.length, websiteReservationLines, shopeeReservationLines,
        batchesChanged, batchesSkipped, websiteReservationsWithoutBatchAllocation,
        unmatchedReservations: unmatched.length,
      },
      changes: changedProducts, unmatched,
    };
  } finally {
    await locks.deleteOne({ _id: lockId, owner }).catch(() => {});
  }
}



async function handleSkuManagement(request, env, db, headers, url) {
  const auth = await requireAdmin(request, env, db.collection("users"));
  if (auth.error) return auth.error;
  const products = await db.collection("products").find({variants:{$exists:true,$ne:[]}},{
    projection:{title:1,name:1,code:1,type:1,categoryId:1,variants:1}
  }).toArray();
  const rows=[];
  for (const product of products) {
    (product.variants||[]).forEach((variant,index)=>{
      rows.push({
        id:String(product._id)+"_"+String(variant._id||index),
        productId:String(product._id),
        productName:product.title||product.name||"Chưa có tên",
        productCode:product.code||"",
        type:String(product.type||""),
        variantName:variant.name||variant.variantName||variant.title||variant.value||("Biến thể "+(index+1)),
        variantCode:String(variant.variantCode||"").trim(),
        sku:String(variant.sku||"").trim()
      });
    });
  }
  const skuCounts=new Map(), codeCounts=new Map();
  for(const row of rows) {
    if(row.sku) skuCounts.set(row.sku,(skuCounts.get(row.sku)||0)+1);
    if(row.variantCode) codeCounts.set(row.variantCode,(codeCounts.get(row.variantCode)||0)+1);
  }
  for(const row of rows) {
    row.missing=!row.sku||!row.variantCode;
    row.duplicate=Boolean((row.sku&&skuCounts.get(row.sku)>1)||(row.variantCode&&codeCounts.get(row.variantCode)>1));
    row.status=row.duplicate?"duplicate":row.missing?"missing":"complete";
  }
  const stats={total:rows.length,withSku:rows.filter(x=>x.sku).length,missing:rows.filter(x=>x.missing).length,duplicate:rows.filter(x=>x.duplicate).length};
  const search=String(url.searchParams.get("search")||"").trim().toLowerCase();
  const type=String(url.searchParams.get("type")||"all"), status=String(url.searchParams.get("status")||"all");
  let filtered=rows;
  if(type!=="all") filtered=filtered.filter(x=>x.type===type);
  if(status!=="all") filtered=filtered.filter(x=>x.status===status);
  if(search) filtered=filtered.filter(x=>[x.productName,x.productCode,x.variantName,x.variantCode,x.sku].some(v=>String(v||"").toLowerCase().includes(search)));
  filtered.sort((a,b)=>a.productName.localeCompare(b.productName,"vi")||a.variantName.localeCompare(b.variantName,"vi"));
  if(pathname(url)==="/api/admin/sku/export.csv") {
    const esc=value=>'"'+String(value??"").replace(/"/g,'""')+'"';
    const header=["Tên sản phẩm","Mã sản phẩm","Loại sản phẩm","Biến thể","Variant Code","SKU"];
    const csv="\uFEFF"+[header,...filtered.map(x=>[x.productName,x.productCode,x.type,x.variantName,x.variantCode,x.sku])].map(row=>row.map(esc).join(",")).join("\r\n");
    const out=new Headers(headers); out.set("Content-Type","text/csv; charset=utf-8"); out.set("Content-Disposition",'attachment; filename="nhat-khang-bike-sku.csv"');
    return new Response(csv,{status:200,headers:out});
  }
  const page=Math.max(1,Number(url.searchParams.get("page"))||1), limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||20));
  const total=filtered.length,totalPages=Math.max(1,Math.ceil(total/limit));
  return json({success:true,data:filtered.slice((page-1)*limit,page*limit),stats,pagination:{page,limit,total,totalPages}},200,headers);
}
function pathname(url) { return url.pathname.replace(/\/+$/,"")||"/"; }

async function hmacHex(secret,value) {
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(value));
  return [...new Uint8Array(sig)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function cleanAnalyticsString(value,max=500) { return value===undefined||value===null?"":String(value).trim().slice(0,max); }
function cleanAnalyticsNumber(value,fallback=0) { const n=Number(value); return Number.isFinite(n)?n:fallback; }
async function handleAnalytics(request,env,db,headers,url) {
  const visits=db.collection("visits");
  if(pathname(url)==="/api/analytics/track" && request.method==="POST") {
    const body=await request.json().catch(()=>null);
    if(!body || !body.sessionId) return json({success:false,message:"sessionId is required"},400,headers);
    const allowed=["page_view","product_view","search","add_cart","checkout","purchase","heartbeat"];
    const event=allowed.includes(body.event)?body.event:"page_view";
    const forwarded=request.headers.get("x-forwarded-for")||"";
    const ip=forwarded.split(",")[0].trim();
    const ipHash=ip?await hmacHex(env.ANALYTICS_HASH_SECRET||"nhat-khang-bike-analytics",ip):"";
    const metadata=body.metadata&&typeof body.metadata==="object"&&!Array.isArray(body.metadata)?body.metadata:{};
    const serialized=JSON.stringify(metadata);
    const now=new Date();
    const doc={
      sessionId:cleanAnalyticsString(body.sessionId,200),event,path:cleanAnalyticsString(body.path,500)||"/",
      previousPath:cleanAnalyticsString(body.previousPath,500),productId:cleanAnalyticsString(body.productId,200),
      productTitle:cleanAnalyticsString(body.productTitle,500),searchKeyword:cleanAnalyticsString(body.searchKeyword,300),
      referrer:cleanAnalyticsString(body.referrer,1000),source:cleanAnalyticsString(body.source,100),
      medium:cleanAnalyticsString(body.medium,100),campaign:cleanAnalyticsString(body.campaign,200),
      device:cleanAnalyticsString(body.device,50)||"unknown",browser:cleanAnalyticsString(body.browser,100)||"unknown",
      browserVersion:cleanAnalyticsString(body.browserVersion,50),os:cleanAnalyticsString(body.os,100)||"unknown",
      osVersion:cleanAnalyticsString(body.osVersion,50),platform:cleanAnalyticsString(body.platform,100),
      screenWidth:cleanAnalyticsNumber(body.screenWidth),screenHeight:cleanAnalyticsNumber(body.screenHeight),
      viewportWidth:cleanAnalyticsNumber(body.viewportWidth),viewportHeight:cleanAnalyticsNumber(body.viewportHeight),
      pixelRatio:cleanAnalyticsNumber(body.pixelRatio,1),touchSupport:Boolean(body.touchSupport),
      language:cleanAnalyticsString(body.language,50),languages:Array.isArray(body.languages)?body.languages.map(x=>cleanAnalyticsString(x,100)).filter(Boolean).slice(0,20):[],
      timezone:cleanAnalyticsString(body.timezone,100),ipHash,userAgent:cleanAnalyticsString(request.headers.get("user-agent"),1000),
      online:true,metadata:serialized.length<=8000?metadata:{},createdAt:now
    };
    const result=await visits.insertOne(doc);
    return json({success:true,id:result.insertedId},201,headers);
  }
  if(pathname(url)==="/api/analytics/dashboard" && request.method==="GET") {
    const auth=await requireAdmin(request,env,db.collection("users"));
    if(auth.error) return auth.error;
    const days=Math.min(Math.max(Number(url.searchParams.get("days"))||30,1),90);
    const now=new Date(),todayStart=new Date(now); todayStart.setUTCHours(0,0,0,0);
    const tomorrowStart=new Date(todayStart); tomorrowStart.setUTCDate(tomorrowStart.getUTCDate()+1);
    const startDate=new Date(todayStart); startDate.setUTCDate(startDate.getUTCDate()-(days-1));
    const last7=new Date(todayStart); last7.setUTCDate(last7.getUTCDate()-6);
    const last30=new Date(todayStart); last30.setUTCDate(last30.getUTCDate()-29);
    const onlineDate=new Date(Date.now()-5*60*1000);
    const count=filter=>visits.countDocuments(filter);
    const distinct=filter=>visits.distinct("sessionId",filter);
    const group=async(match,id,fields)=>{
      const rows=await visits.aggregate([{$match:match},{$group:{_id:id,...fields}},{$sort:{count:-1}}]).toArray();
      return rows;
    };
    const [totalVisits,unique,todayVisits,todayUnique,last7Visits,last7Unique,last30Visits,last30Unique,online,
      pages,products,searches,sources,devices,browsers,systems,languages,screens,daily,recent]=await Promise.all([
      count({createdAt:{$gte:startDate},event:{$ne:"heartbeat"}}),distinct({createdAt:{$gte:startDate}}),
      count({createdAt:{$gte:todayStart,$lt:tomorrowStart},event:{$ne:"heartbeat"}}),distinct({createdAt:{$gte:todayStart,$lt:tomorrowStart}}),
      count({createdAt:{$gte:last7},event:{$ne:"heartbeat"}}),distinct({createdAt:{$gte:last7}}),
      count({createdAt:{$gte:last30},event:{$ne:"heartbeat"}}),distinct({createdAt:{$gte:last30}}),distinct({createdAt:{$gte:onlineDate}}),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},event:{$in:["page_view","product_view"]}}},{$group:{_id:"$path",visits:{$sum:1}}},{$sort:{visits:-1}},{$limit:10},{$project:{_id:0,path:"$_id",visits:1}}]).toArray(),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},event:{$in:["product_view","page_view"]},productId:{$nin:["",null]}}},{$group:{_id:"$productId",title:{$first:"$productTitle"},views:{$sum:1}}},{$sort:{views:-1}},{$limit:20},{$project:{_id:0,productId:"$_id",title:1,views:1}}]).toArray(),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},event:"search",searchKeyword:{$nin:["",null]}}},{$group:{_id:"$searchKeyword",searches:{$sum:1}}},{$sort:{searches:-1}},{$limit:20},{$project:{_id:0,keyword:"$_id",searches:1}}]).toArray(),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},source:{$nin:["",null]}}},{$group:{_id:"$source",visits:{$sum:1}}},{$sort:{visits:-1}},{$limit:20},{$project:{_id:0,source:"$_id",visits:1}}]).toArray(),
      group({createdAt:{$gte:startDate}},"$device",{count:{$sum:1}}).then(rows=>rows.map(x=>({device:x._id,count:x.count}))),
      group({createdAt:{$gte:startDate}},"$browser",{count:{$sum:1}}).then(rows=>rows.map(x=>({browser:x._id,count:x.count}))),
      group({createdAt:{$gte:startDate}},"$os",{count:{$sum:1}}).then(rows=>rows.map(x=>({os:x._id,count:x.count}))),
      visits.aggregate([{$match:{createdAt:{$gte:startDate}}},{$group:{_id:"$language",count:{$sum:1}}},{$sort:{count:-1}},{$limit:20},{$project:{_id:0,language:"$_id",count:1}}]).toArray(),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},screenWidth:{$gt:0}}},{$group:{_id:{width:"$screenWidth",height:"$screenHeight"},count:{$sum:1}}},{$sort:{count:-1}},{$limit:20},{$project:{_id:0,width:"$_id.width",height:"$_id.height",count:1}}]).toArray(),
      visits.aggregate([{$match:{createdAt:{$gte:startDate},event:{$ne:"heartbeat"}}},{$group:{_id:{$dateToString:{format:"%Y-%m-%d",date:"$createdAt"}},visits:{$sum:1},sessions:{$addToSet:"$sessionId"}}},{$project:{_id:0,date:"$_id",visits:1,unique:{$size:"$sessions"}}},{$sort:{date:1}}]).toArray(),
      visits.find({}).sort({createdAt:-1}).limit(50).project({sessionId:1,event:1,path:1,productId:1,productTitle:1,searchKeyword:1,source:1,device:1,browser:1,os:1,screenWidth:1,screenHeight:1,language:1,timezone:1,createdAt:1}).toArray()
    ]);
    const summary={totalVisits,uniqueVisitors:unique.length,onlineVisitors:online.length,todayVisits,todayUniqueVisitors:todayUnique.length,last7DaysVisits:last7Visits,last7DaysUniqueVisitors:last7Unique.length,last30DaysVisits:last30Visits,last30DaysUniqueVisitors:last30Unique.length};
    return json({success:true,summary,...summary,topPages:pages,topProducts:products,topSearches:searches,topReferrers:sources,devices,browsers,operatingSystems:systems,languages,screenSizes:screens,dailyStats:daily,recentVisits:recent},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path:url.pathname},501,headers);
}




function outcomeClean(value) { return String(value??"").trim(); }
function outcomeQty(value) { return Math.max(0,Number(value)||0); }
function outcomeRate(n,d) { return d?Number((n/d*100).toFixed(2)):0; }
function outcomeCancelled(status="") { return /CANCEL|HỦY|HUY/i.test(outcomeClean(status).toUpperCase()); }
function outcomeDelivered(status="") { return ["COMPLETED","DELIVERED","SUCCESS","SUCCESSFUL"].includes(outcomeClean(status).toUpperCase()); }
function outcomeActiveReturn(record={}) {
  const terminal=["CANCELLED","CANCEL","REJECTED","REQUEST_CANCELLED","CANCELLED_BY_BUYER"];
  const statuses=[record.status,record.shopeeReturnStatus,record.shopeeStatus].map(v=>outcomeClean(v).toUpperCase()).filter(Boolean);
  return record.returnType==="CUSTOMER_RETURN"&&!statuses.some(s=>terminal.includes(s));
}
function outcomeProvince(order={}) {
  const raw=order.rawData||{},recipient=raw.recipient_address||raw.recipientAddress||{};
  return outcomeClean(order.recipientProvince||recipient.state||recipient.province||recipient.province_name)||"Không xác định";
}
function outcomeProductKey(item={}) {
  return outcomeClean(item.productId||item.itemId||item.variationSku||item.itemSku||item.itemName||"unknown")+"::"+outcomeClean(item.modelId||item.variationSku||item.itemSku||"");
}
function outcomeMatchesItem(orderItem={},returnItem={}) {
  const itemIdMatches=outcomeClean(orderItem.itemId)&&outcomeClean(orderItem.itemId)===outcomeClean(returnItem.itemId);
  const modelMatches=!outcomeClean(orderItem.modelId)||outcomeClean(orderItem.modelId)===outcomeClean(returnItem.modelId);
  const skuA=outcomeClean(orderItem.variationSku||orderItem.itemSku),skuB=outcomeClean(returnItem.variationSku||returnItem.itemSku);
  return (itemIdMatches&&modelMatches)||(skuA&&skuA===skuB);
}
async function enrichWorkerOrdersWithCost(orders, db) {
  if (!orders.length) return orders;
  const ids=[...new Set(orders.flatMap(order=>(order.items||[]).map(item=>String(item.productId||"")).filter(ObjectId.isValid)))].map(id=>new ObjectId(id));
  const products=ids.length?await db.collection("products").find({_id:{$in:ids}},{projection:{title:1,code:1,price:1,unitCost:1,variants:1}}).toArray():[];
  const productMap=new Map(products.map(product=>[String(product._id),product]));
  return orders.map(order=>{
    let orderCostCny=0,hasCostData=true;
    const items=(order.items||[]).map(item=>{
      const qty=Math.max(0,Number(item.qty)||0),product=productMap.get(String(item.productId||""));
      let variant=null;
      if(product){
        const code=String(item.variantCode||"").trim(),name=String(item.variantName||"").trim();
        if(code) variant=(product.variants||[]).find(v=>String(v.variantCode||"").trim()===code)||null;
        else if(name){const matches=(product.variants||[]).filter(v=>String(v.name||"").trim()===name);if(matches.length===1)variant=matches[0];}
      }
      const allocations=Array.isArray(item.batchAllocations)?item.batchAllocations:[];
      const allocatedQty=allocations.reduce((sum,a)=>sum+Math.max(0,Number(a.qty)||0),0);
      const allocatedCost=allocations.reduce((sum,a)=>sum+Math.max(0,Number(a.qty)||0)*Math.max(0,Number(a.unitCost)||0),0);
      let unitCost=null,costSource="missing";
      if(qty>0&&allocatedQty>=qty&&allocatedCost>0){unitCost=allocatedCost/allocatedQty;costSource="fifo";}
      else if(item.unitCost!==null&&item.unitCost!==undefined&&Number(item.unitCost)>0){unitCost=Number(item.unitCost);costSource="order_snapshot";}
      else if(Number(variant?.unitCost)>0){unitCost=Number(variant.unitCost);costSource="product_unit_cost";}
      else if(Number(variant?.defaultPrice)>0){unitCost=Number(variant.defaultPrice);costSource="product_default_price";}
      else if(!variant&&!item.variantCode&&!item.variantName&&Number(product?.unitCost)>0){unitCost=Number(product.unitCost);costSource="product_unit_cost";}
      const totalCostCny=unitCost!==null?unitCost*qty:0;
      if(unitCost===null&&qty>0)hasCostData=false;
      orderCostCny+=totalCostCny;
      return {...item,unitCost,totalCostCny,costSource,hasCost:unitCost!==null};
    });
    return {...order,items,totalCostCny:orderCostCny,hasCostData};
  });
}

function workerOrderNumber(value) {
 const n=Number(value); return Number.isFinite(n)?n:0;
}
function workerOrderVariant(product,variantName,variantCode) {
 const vs=Array.isArray(product?.variants)?product.variants:[];
 const code=String(variantCode||"").trim(),name=String(variantName||"").trim();
 if(code)return vs.find(v=>String(v.variantCode||"").trim()===code)||null;
 if(!name)return null;
 const found=vs.filter(v=>String(v.name||"").trim()===name);
 if(found.length>1)throw new Error('Tên biến thể "'+name+'" bị trùng. Vui lòng chọn mã biến thể.');
 return found[0]||null;
}
async function workerGenerateOrderCode(db,session) {
 const now=new Date(),prefix="DH"+now.getFullYear()+String(now.getMonth()+1).padStart(2,"0")+String(now.getDate()).padStart(2,"0"),counterId="order:"+prefix;
 const last=await db.collection("orders").findOne({code:{$regex:"^"+prefix+"-"}},{projection:{code:1},sort:{code:-1},session});
 const lastSeq=Number(String(last?.code||"").split("-")[1])||0;
 const counters=db.collection("system_counters");
 await counters.updateOne({_id:counterId},{$max:{seq:lastSeq},$setOnInsert:{createdAt:now}},{upsert:true,session});
 const counter=await counters.findOneAndUpdate({_id:counterId},{$inc:{seq:1}},{returnDocument:"after",session});
 const seq=Number(counter?.seq||counter?.value?.seq||0);
 if(!seq)throw new Error("Không thể tạo mã đơn hàng.");
 return prefix+"-"+String(seq).padStart(4,"0");
}
async function workerReserveOrderStock({order,db,session}) {
 const products=db.collection("products"),batches=db.collection("inventorybatches"),cache=new Map();let totalReserved=0;
 for(const item of order.items||[]){
  const qty=Number(item.qty);if(!Number.isSafeInteger(qty)||qty<=0)throw new Error('Số lượng của "'+item.productTitle+'" không hợp lệ.');
  const pid=String(item.productId);let product=cache.get(pid);
  if(!product){product=await products.findOne({_id:new ObjectId(pid)},{session});if(!product)throw new Error('Không tìm thấy sản phẩm "'+item.productTitle+'".');cache.set(pid,product);}
  const productAvailable=Math.max(0,workerOrderNumber(product.qty)-workerOrderNumber(product.reservedQty));
  if(productAvailable<qty)throw new Error('Sản phẩm "'+product.title+'" chỉ còn '+productAvailable+' sản phẩm khả dụng, cần '+qty+'.');
  const vn=String(item.variantName||"").trim(),vc=String(item.variantCode||"").trim();let variant=null;
  if(vn||vc){variant=workerOrderVariant(product,vn,vc);if(!variant)throw new Error('Không tìm thấy biến thể "'+(vc||vn)+'" của "'+product.title+'".');const av=Math.max(0,workerOrderNumber(variant.qty)-workerOrderNumber(variant.reservedQty));if(av<qty)throw new Error('Biến thể "'+variant.name+'" chỉ còn '+av+' sản phẩm khả dụng, cần '+qty+'.');item.variantCode=String(variant.variantCode||"").trim();item.variantName=String(variant.name||"").trim();}
  else if((product.variants||[]).length)throw new Error('Sản phẩm "'+product.title+'" có phân loại, vui lòng chọn biến thể.');
  const sameName=(product.variants||[]).filter(v=>String(v.name||"").trim()===String(variant?.name||vn).trim()),ors=[];
  if(variant?.variantCode){ors.push({variantCode:variant.variantCode});if(sameName.length===1)ors.push({variantCode:{$in:["",null]},variantName:variant.name});}
  else if(variant?.name||vn){if(sameName.length>1)throw new Error('Không thể xác định lô cũ của "'+(variant?.name||vn)+'" vì tên biến thể bị trùng.');ors.push({variantCode:{$in:["",null]},variantName:variant?.name||vn});}
  else ors.push({variantCode:{$in:["",null]},variantName:{$in:["",null]}});
  const rows=await batches.find({productId:product._id,isActive:{$ne:false},remainingQty:{$gt:0},$or:ors},{session}).sort({importDate:1,created_at:1,_id:1}).toArray();
  let remaining=qty;const allocations=[];
  for(const batch of rows){if(remaining<=0)break;const available=Math.max(0,workerOrderNumber(batch.remainingQty)-workerOrderNumber(batch.reservedQty)),take=Math.min(available,remaining);if(take<=0)continue;
   const changed=await batches.updateOne({_id:batch._id,remainingQty:batch.remainingQty,$expr:{$lte:[{$add:[{$ifNull:["$reservedQty",0]},take]},"$remainingQty"]}},{$inc:{reservedQty:take}},{session});
   if(changed.modifiedCount!==1)throw new Error("Tồn lô vừa thay đổi. Vui lòng tải lại tồn kho và thử lại.");
   allocations.push({batchId:batch._id,batchCode:batch.batchCode||"",variantCode:String(batch.variantCode||variant?.variantCode||"").trim(),variantName:String(batch.variantName||variant?.name||vn||"").trim(),qty:take});remaining-=take;
  }
  if(remaining>0)throw new Error('Các lô của "'+product.title+'" - '+(variant?.name||"Mặc định")+" không đủ hàng khả dụng để giữ. Còn thiếu "+remaining+".");
  item.reservedBatchAllocations=allocations;
  const filter={_id:product._id};if(product.updated_at===undefined)filter.updated_at={$exists:false};else filter.updated_at=product.updated_at;
  const variants=Array.isArray(product.variants)?product.variants.map(v=>variant&&(variant.variantCode?String(v.variantCode||"").trim()===String(variant.variantCode).trim():String(v.name||"").trim()===String(variant.name||"").trim())?{...v,reservedQty:workerOrderNumber(v.reservedQty)+qty}:v):[];
  const set={reservedQty:workerOrderNumber(product.reservedQty)+qty,updated_at:new Date()};if(variant)set.variants=variants;
  const changed=await products.updateOne(filter,{$set:set},{session});if(changed.modifiedCount!==1)throw new Error('Tồn kho sản phẩm "'+product.title+'" vừa thay đổi. Vui lòng thử lại.');
  product.reservedQty=set.reservedQty;product.updated_at=set.updated_at;if(variant)product.variants=variants;totalReserved+=qty;
 }
 order.stockReserved=true;order.stockReservedAt=new Date();return {reserved:true,reservedQty:totalReserved};
}
async function handleOrderCreate(request,env,db,headers,client) {
 const body=await request.json().catch(()=>null);if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,message:"Dữ liệu đơn hàng không hợp lệ."},400,headers);
 const rawItems=Array.isArray(body.items)?body.items:[];if(!rawItems.length)return json({success:false,message:"Đơn hàng chưa có sản phẩm."},400,headers);
 const customerId=body.customerId?String(body.customerId):"",customerName=String(body.customerName||"").trim(),customerPhone=String(body.customerPhone||"").trim(),customerAddress=String(body.customerAddress||"").trim();
 if(customerId&&!ObjectId.isValid(customerId))return json({success:false,message:"customerId không hợp lệ."},400,headers);
 if(!customerId&&(!customerName||!customerPhone||!customerAddress))return json({success:false,message:"Vui lòng cung cấp tên, số điện thoại và địa chỉ nhận hàng."},400,headers);
 const paymentMethod=String(body.paymentMethod||"cash");if(!["cash","transfer","cod","debt"].includes(paymentMethod))return json({success:false,message:"Phương thức thanh toán không hợp lệ."},400,headers);
 const discount=Math.max(0,workerOrderNumber(body.discount)),shippingFee=Math.max(0,workerOrderNumber(body.shippingFee)),paidAmount=Math.max(0,workerOrderNumber(body.paidAmount));
 const merged=new Map();
 for(const raw of rawItems){const id=String(raw?.productId||""),qty=Number(raw?.qty);if(!ObjectId.isValid(id))return json({success:false,message:"productId không hợp lệ."},400,headers);if(!Number.isSafeInteger(qty)||qty<=0)return json({success:false,message:"Số lượng phải là số nguyên lớn hơn 0."},400,headers);
  const vc=String(raw.variantCode||"").trim(),vn=String(raw.variantName||"").trim(),key=id+"|"+(vc?"C:"+vc:"N:"+vn),item=merged.get(key)||{productId:id,variantCode:vc,variantName:vn,qty:0};if(item.variantName&&vn&&item.variantName!==vn)return json({success:false,message:"Dữ liệu biến thể không thống nhất."},400,headers);item.qty+=qty;merged.set(key,item);}
 const session=client.startSession();let created=null,reserved=null;
 try{await session.withTransaction(async()=>{
  let customer=null;if(customerId){customer=await db.collection("customers").findOne({_id:new ObjectId(customerId)},{session});if(!customer)throw new Error("Không tìm thấy khách hàng.");}
  const items=[];let subtotal=0;
  for(const input of merged.values()){const p=await db.collection("products").findOne({_id:new ObjectId(input.productId)},{session});if(!p)throw new Error("Không tìm thấy sản phẩm "+input.productId+".");let v=null;
   if(input.variantCode||input.variantName){v=workerOrderVariant(p,input.variantName,input.variantCode);if(!v)throw new Error('Không tìm thấy biến thể "'+(input.variantCode||input.variantName)+'" của sản phẩm "'+p.title+'".');}else if((p.variants||[]).length)throw new Error('Sản phẩm "'+p.title+'" có phân loại nhưng chưa chọn phân loại.');
   const price=v?workerOrderNumber(v.price):workerOrderNumber(p.price),unitCost=v?workerOrderNumber(v.unitCost):workerOrderNumber(p.unitCost),total=price*input.qty;subtotal+=total;
   items.push({productId:p._id,productTitle:p.title||"",productCode:p.code||p.productCode||p.sku||"",variantName:v?.name||"",variantCode:v?.variantCode||"",price,unitCost,qty:input.qty,total,thumbnail:p.thumbnail||"",reservedBatchAllocations:[],batchAllocations:[]});}
  const totalAmount=Math.max(0,subtotal-discount+shippingFee);if(paidAmount>totalAmount)throw new Error("Số tiền khách trả không được lớn hơn tổng tiền.");const debt=Math.max(0,totalAmount-paidAmount),now=new Date(),code=await workerGenerateOrderCode(db,session);
  const order={code,customerId:customer?customer._id:null,customerName:customer?.name||customerName||"Khách lẻ",customerPhone:customer?.phone||customerPhone,customerAddress:customer?.address||customerAddress,trackingNumber:String(body.trackingNumber||"").trim().slice(0,100),items,subtotal,discount,shippingFee,totalAmount,paidAmount,debt,paymentMethod,status:"pending",stockReserved:false,stockReservedAt:null,stockDeducted:false,note:String(body.note||"").trim().slice(0,2000),created_at:now,updated_at:now};
  reserved=await workerReserveOrderStock({order,db,session});const inserted=await db.collection("orders").insertOne(order,{session});order._id=inserted.insertedId;
  if(customer)await db.collection("customers").updateOne({_id:customer._id},{$inc:{totalOrders:1,totalSpent:paidAmount,debt},$set:{updated_at:now}},{session});created=order;
 });return json({success:true,message:"Tạo đơn thành công, hàng đã được giữ và chưa trừ tồn kho.",order:created,stock:{reserved:created?.stockReserved===true,reservedQty:reserved?.reservedQty||0,deducted:false}},201,headers);
 }catch(error){return json({success:false,message:error?.message||"Không thể tạo đơn hàng."},400,headers);}finally{await session.endSession().catch(()=>{});}
}


// Order status, FIFO stock, customer debt and order price sync operations.
async function handleOrderLifecycle(request,env,db,headers,url,client) {
 const path=url.pathname.replace(/\/+$/,"")||"/",orders=db.collection("orders"),products=db.collection("products"),batches=db.collection("inventorybatches"),histories=db.collection("inventoryhistories");
 const statusRoute=path.match(/^\/api\/orders\/([^/]+)\/status$/),id=statusRoute?.[1];
 const oid=id&&ObjectId.isValid(id)?new ObjectId(id):null;
 if(statusRoute&&request.method==="PUT"){
  if(!oid)return json({success:false,message:"ID đơn hàng không hợp lệ."},400,headers);
  const body=await request.json().catch(()=>({})),next=String(body.status||"");
  if(!["pending","confirmed","shipping","completed","cancelled"].includes(next))return json({success:false,message:"Trạng thái đơn hàng không hợp lệ."},400,headers);
  const session=client.startSession();let updated=null,stock=null;
  try{await session.withTransaction(async()=>{
   const order=await orders.findOne({_id:oid},{session});if(!order)throw new Error("Không tìm thấy đơn hàng.");
   if(order.status===next){updated=order;return;}
   if(order.status==="cancelled"&&next!=="cancelled")throw new Error("Không cho phép khôi phục đơn đã hủy bằng cập nhật trạng thái. Vui lòng tạo đơn mới.");
   if(next==="completed"&&order.stockDeducted!==true){
    if(order.stockReserved!==true)await workerReserveOrderStock({order,db,session});
    const cache=new Map(),records=[];
    for(const item of order.items||[]){const qty=Number(item.qty)||0;if(!qty||!item.productId)throw new Error("Đơn có sản phẩm/số lượng không hợp lệ.");
     const pid=String(item.productId);let p=cache.get(pid);if(!p){p=await products.findOne({_id:item.productId},{session});if(!p)throw new Error("Không tìm thấy sản phẩm "+item.productTitle);cache.set(pid,p);}
     const variant=workerOrderVariant(p,item.variantName,item.variantCode);if((item.variantCode||item.variantName)&&!variant)throw new Error("Không tìm thấy biến thể "+(item.variantCode||item.variantName));
     if(Number(p.qty)<qty||Number(p.reservedQty)<qty)throw new Error("Tồn sản phẩm hoặc số giữ không khớp, không thể xuất kho an toàn.");
     if(variant&&(Number(variant.qty)<qty||Number(variant.reservedQty)<qty))throw new Error("Tồn/giữ biến thể không khớp, không thể xuất kho.");
     let allocations=item.reservedBatchAllocations||[],total=allocations.reduce((s,a)=>s+(Number(a.qty)||0),0);if(total!==qty)throw new Error("Phân bổ giữ lô không đủ số lượng cho "+item.productTitle);
     const actual=[];
     for(const a of allocations){const b=await batches.findOne({_id:a.batchId},{session});if(!b)throw new Error("Không tìm thấy lô "+a.batchCode);const aq=Number(a.qty)||0;if(Number(b.reservedQty)<aq||Number(b.remainingQty)<aq)throw new Error("Tồn/giữ lô "+(b.batchCode||a.batchCode)+" không khớp.");
      const before=Number(b.remainingQty);await batches.updateOne({_id:b._id},{$inc:{remainingQty:-aq,reservedQty:-aq},$set:{updated_at:new Date()}},{session});
      actual.push({...a,qty:aq,unitCost:Number(b.unitCost)||0});
      records.push({type:"order",referenceType:"Order",referenceId:order._id,referenceCode:order.code||"",productId:p._id,productTitle:p.title||"",productCode:p.code||p.productCode||p.sku||"",variantName:variant?.name||item.variantName||"",variantCode:variant?.variantCode||item.variantCode||"",qty:-aq,beforeQty:before,afterQty:before-aq,note:"Xuất kho theo đơn hàng "+(order.code||order._id)+" (FIFO)",createdBy:null,rollback:false,rollback_at:null,rollbackBy:null,batchId:b._id,batchCode:b.batchCode||a.batchCode||"",unitCost:Number(b.unitCost)||0,created_at:new Date()});
     }
     item.batchAllocations=actual;item.reservedBatchAllocations=[];
     await products.updateOne({_id:p._id,qty:{$gte:qty},reservedQty:{$gte:qty}},{$inc:{qty:-qty,reservedQty:-qty,soldQty:qty},$set:{updated_at:new Date()}},{session});
     if(variant){const arr=p.variants||[];const target=arr.find(v=>(variant.variantCode&&String(v.variantCode)===String(variant.variantCode))||(!variant.variantCode&&String(v.name)===String(variant.name)));if(!target)throw new Error("Không xác định được biến thể để trừ tồn.");target.qty=Number(target.qty)-qty;target.reservedQty=Number(target.reservedQty)-qty;await products.updateOne({_id:p._id},{$set:{variants:arr,updated_at:new Date()}},{session});}
    }
    if(records.length)await histories.insertMany(records,{session,ordered:true});
    order.stockReserved=false;order.stockReservedAt=null;order.stockDeducted=true;stock={deducted:true,historyRecords:records.length};
   }
   if(next==="cancelled"){
    if(order.stockDeducted===true){
     const cache=new Map(),rollbacks=[];
     for(const item of order.items||[]){const qty=Number(item.qty)||0,pid=String(item.productId);let p=cache.get(pid);if(!p){p=await products.findOne({_id:item.productId},{session});if(!p)throw new Error("Không tìm thấy sản phẩm để hoàn kho.");cache.set(pid,p);}
      const variant=workerOrderVariant(p,item.variantName,item.variantCode);if((item.variantCode||item.variantName)&&!variant)throw new Error("Không tìm thấy biến thể để hoàn kho.");
      for(const a of item.batchAllocations||[]){const b=await batches.findOne({_id:a.batchId},{session});if(!b)throw new Error("Không tìm thấy lô để hoàn kho: "+a.batchCode);const aq=Number(a.qty)||0,before=Number(b.remainingQty)||0;await batches.updateOne({_id:b._id},{$inc:{remainingQty:aq},$set:{updated_at:new Date()}},{session});
       rollbacks.push({type:"order",referenceType:"Order",referenceId:order._id,referenceCode:order.code||"",productId:p._id,productTitle:p.title||"",productCode:p.code||p.productCode||p.sku||"",variantName:variant?.name||item.variantName||"",variantCode:variant?.variantCode||item.variantCode||"",qty:aq,beforeQty:before,afterQty:before+aq,note:"Hoàn kho do hủy đơn "+(order.code||order._id),createdBy:null,rollback:true,rollback_at:new Date(),rollbackBy:null,batchId:b._id,batchCode:b.batchCode||a.batchCode||"",unitCost:Number(a.unitCost)||Number(b.unitCost)||0,created_at:new Date()});
      }
      await products.updateOne({_id:p._id},{$inc:{qty:qty,soldQty:-qty},$set:{updated_at:new Date()}},{session});if(variant){const arr=p.variants||[],v=arr.find(x=>(variant.variantCode&&String(x.variantCode)===String(variant.variantCode))||(!variant.variantCode&&String(x.name)===String(variant.name)));if(!v)throw new Error("Không xác định biến thể để hoàn kho.");v.qty=Number(v.qty)+qty;await products.updateOne({_id:p._id},{$set:{variants:arr,updated_at:new Date()}},{session});}
      item.batchAllocations=[];
     }
     if(rollbacks.length)await histories.insertMany(rollbacks,{session,ordered:true});order.stockDeducted=false;stock={restored:true,historyRecords:rollbacks.length};
    }else if(order.stockReserved===true){
     const cache=new Map();let released=0;
     for(const item of order.items||[]){const qty=Number(item.qty)||0;if(!qty)continue;let p=cache.get(String(item.productId));if(!p){p=await products.findOne({_id:item.productId},{session});if(!p)throw new Error("Không tìm thấy sản phẩm để nhả giữ.");cache.set(String(item.productId),p);}
      if(Number(p.reservedQty)<qty)throw new Error("Số giữ sản phẩm không khớp, không tự động nhả.");
      await products.updateOne({_id:p._id,reservedQty:{$gte:qty}},{$inc:{reservedQty:-qty},$set:{updated_at:new Date()}},{session});
      const v=workerOrderVariant(p,item.variantName,item.variantCode);if((item.variantCode||item.variantName)&&!v)throw new Error("Không tìm thấy biến thể để nhả giữ.");if(v){if(Number(v.reservedQty)<qty)throw new Error("Số giữ biến thể không khớp.");const arr=p.variants||[],target=arr.find(x=>(v.variantCode&&String(x.variantCode)===String(v.variantCode))||(!v.variantCode&&String(x.name)===String(v.name)));target.reservedQty=Number(target.reservedQty)-qty;await products.updateOne({_id:p._id},{$set:{variants:arr,updated_at:new Date()}},{session});}
      for(const a of item.reservedBatchAllocations||[]){const b=await batches.findOne({_id:a.batchId},{session});if(!b||Number(b.reservedQty)<Number(a.qty))throw new Error("Số giữ lô không khớp, không tự động nhả.");await batches.updateOne({_id:b._id},{$inc:{reservedQty:-Number(a.qty)},$set:{updated_at:new Date()}},{session});}
      item.reservedBatchAllocations=[];released+=qty;
     }
     order.stockReserved=false;order.stockReservedAt=null;stock={released:true,releasedQty:released};
    }
    order.paidAmount=0;order.debt=0;order.paymentStatus="cancelled";
   }
   order.status=next;order.updated_at=new Date();await orders.replaceOne({_id:order._id},order,{session});
   if(order.customerId&&(next==="cancelled"||path==="/api/orders/pay-debt")){
    const customer=await db.collection("customers").findOne({_id:order.customerId},{session});
    if(customer){const customerOrders=await orders.find({customerId:customer._id,status:{$ne:"cancelled"}},{session,projection:{paidAmount:1,debt:1}}).toArray();customer.totalOrders=customerOrders.length;customer.totalSpent=customerOrders.reduce((s,o)=>s+(Number(o.paidAmount)||0),0);customer.debt=customerOrders.reduce((s,o)=>s+Math.max(0,Number(o.debt)||0),0);customer.updated_at=new Date();await db.collection("customers").replaceOne({_id:customer._id},customer,{session});}
   }
   updated=order;
  });return json({success:true,message:next==="completed"?"Đơn hoàn tất, đã xuất kho FIFO":next==="cancelled"?"Đã hủy đơn và nhả/hoàn kho":"Cập nhật trạng thái đơn hàng thành công",order:updated,stock},200,headers);
  }catch(e){return json({success:false,message:e.message||"Không cập nhật được trạng thái đơn."},400,headers);}finally{await session.endSession().catch(()=>{});}
 }
 if(request.method==="POST"&&path==="/api/orders/pay-debt"){
  const body=await request.json().catch(()=>({})),orderId=String(body.orderId||""),amount=Number(body.amount);if(!ObjectId.isValid(orderId))return json({success:false,message:"orderId không hợp lệ."},400,headers);if(!Number.isFinite(amount)||amount<=0)return json({success:false,message:"Số tiền thanh toán không hợp lệ."},400,headers);
  const session=client.startSession();let data=null;try{await session.withTransaction(async()=>{const order=await orders.findOne({_id:new ObjectId(orderId)},{session});if(!order)throw new Error("Không tìm thấy đơn hàng.");if(order.status==="cancelled")throw new Error("Không thể thu công nợ đơn đã hủy.");const total=Number(order.totalAmount)||0,paid=Number(order.paidAmount)||0,debt=Math.max(total-paid,0);if(debt<=0)throw new Error("Đơn hàng không còn công nợ.");if(amount>debt)throw new Error("Số tiền thanh toán lớn hơn công nợ.");order.paidAmount=paid+amount;order.debt=Math.max(total-order.paidAmount,0);order.paymentStatus=order.debt===0?"paid":"partial";order.updated_at=new Date();await orders.replaceOne({_id:order._id},order,{session});if(order.customerId){const customer=await db.collection("customers").findOne({_id:order.customerId},{session});if(customer){const docs=await orders.find({customerId:customer._id,status:{$ne:"cancelled"}},{session,projection:{debt:1}}).toArray();customer.debt=docs.reduce((s,o)=>s+Math.max(0,Number(o.debt)||0),0);customer.updated_at=new Date();await db.collection("customers").replaceOne({_id:customer._id},customer,{session});}}data={orderId:order._id,totalAmount:total,paidAmount:order.paidAmount,debt:order.debt,paymentStatus:order.paymentStatus};});return json({success:true,message:data.debt===0?"Đã hoàn thành công nợ":"Đã thanh toán một phần công nợ",data},200,headers);}catch(e){return json({success:false,message:e.message||"Lỗi thanh toán công nợ"},400,headers);}finally{await session.endSession().catch(()=>{});}
 }
 if(request.method==="POST"&&path==="/api/orders/sync-item-price"){
  const body=await request.json().catch(()=>({})),pid=String(body.productId||""),vc=String(body.variantCode||"").trim(),vn=String(body.variantName||"").trim();if(!ObjectId.isValid(pid))return json({success:false,message:"productId không hợp lệ."},400,headers);
  const p=await products.findOne({_id:new ObjectId(pid)});if(!p)return json({success:false,message:"Không tìm thấy sản phẩm."},404,headers);const v=workerOrderVariant(p,vn,vc);if((vc||vn)&&!v)return json({success:false,message:"Không tìm thấy biến thể."},404,headers);const price=Number(v?v.price:p.price);if(!Number.isFinite(price)||price<0)return json({success:false,message:"Giá sản phẩm không hợp lệ."},400,headers);
  const filter={status:{$in:["pending","confirmed","shipping"]},"items.productId":p._id},docs=await orders.find(filter).toArray();let updatedOrders=0,updatedItems=0;for(const o of docs){let changed=false;for(const item of o.items||[]){if(String(item.productId)!==String(p._id))continue;const match=vc?String(item.variantCode||"").trim()===vc:vn?(!String(item.variantCode||"").trim()&&String(item.variantName||"").trim()===vn):(!item.variantCode&&!item.variantName);if(!match)continue;if(Number(item.price)!==price){item.price=price;item.total=(Number(item.qty)||0)*price;changed=true;updatedItems++;}}if(!changed)continue;const subtotal=(o.items||[]).reduce((s,i)=>s+(Number(i.total)||0),0);o.subtotal=subtotal;o.totalAmount=Math.max(0,subtotal-(Number(o.discount)||0)+(Number(o.shippingFee)||0));o.debt=Math.max(0,o.totalAmount-(Number(o.paidAmount)||0));o.updated_at=new Date();await orders.replaceOne({_id:o._id},o);updatedOrders++;}return json({success:true,message:"Đồng bộ giá thành công",data:{productId:p._id,variantName:v?.name||null,variantCode:v?.variantCode||null,newPrice:price,updatedOrders,updatedItems}},200,headers);
 }
 if(request.method==="POST"&&path==="/api/orders/sync-all-uncompleted-prices"){
  const docs=await orders.find({status:{$in:["pending","confirmed","shipping"]}}).toArray();let updatedOrders=0,updatedItems=0;for(const o of docs){let changed=false;for(const item of o.items||[]){const pid=String(item.productId||"");if(!ObjectId.isValid(pid))continue;const p=await products.findOne({_id:new ObjectId(pid)});if(!p)continue;const v=workerOrderVariant(p,item.variantName,item.variantCode);if((item.variantCode||item.variantName)&&!v)continue;const price=Number(v?v.price:p.price);if(!Number.isFinite(price)||price<0)continue;if(Number(item.price)!==price){item.price=price;item.total=(Number(item.qty)||0)*price;changed=true;updatedItems++;}}if(!changed)continue;const subtotal=(o.items||[]).reduce((s,i)=>s+(Number(i.total)||0),0);o.subtotal=subtotal;o.totalAmount=Math.max(0,subtotal-(Number(o.discount)||0)+(Number(o.shippingFee)||0));o.debt=Math.max(0,o.totalAmount-(Number(o.paidAmount)||0));o.updated_at=new Date();await orders.replaceOne({_id:o._id},o);updatedOrders++;}return json({success:true,message:"Đồng bộ giá tất cả đơn chưa hoàn tất",data:{updatedOrders,updatedItems}},200,headers);
 }
 return json({success:false,message:"Order lifecycle route not found."},404,headers);
}

async function handleOrderReads(request, env, db, headers, url) {
  const path=url.pathname.replace(/\/+$/,"")||"/";
  const orders=db.collection("orders");
  const statuses=["pending","confirmed","shipping","completed","cancelled"];
  const detail=path.match(/^\/api\/orders\/([^/]+)$/);
  if(request.method==="GET"&&path==="/api/orders/customer-purchase-stats"){
    const page=Math.max(1,Number(url.searchParams.get("page"))||1);
    const limit=Math.max(1,Math.min(100,Number(url.searchParams.get("limit"))||20));
    const search=String(url.searchParams.get("search")||"").trim().toLowerCase();
    const rows=await orders.find({status:{$ne:"cancelled"}}).sort({created_at:-1}).toArray();
    const map=new Map();
    for(const order of rows){
      const customerName=String(order.customerName||"Khách lẻ").trim(),customerPhone=String(order.customerPhone||"").trim();
      const key=customerPhone?"phone:"+customerPhone:"name:"+customerName.toLowerCase();
      if(!map.has(key))map.set(key,{customerName,customerPhone,orderCount:0,totalQty:0,totalSpent:0,totalPaid:0,totalDebt:0,lastOrderAt:null,productsMap:new Map()});
      const customer=map.get(key);
      customer.orderCount++;customer.totalSpent+=Number(order.totalAmount)||0;customer.totalPaid+=Number(order.paidAmount)||0;customer.totalDebt+=Number(order.debt)||0;
      const orderDate=order.created_at||order.createdAt;
      if(orderDate&&(!customer.lastOrderAt||new Date(orderDate)>new Date(customer.lastOrderAt)))customer.lastOrderAt=orderDate;
      for(const item of order.items||[]){
        const qty=Number(item.qty)||0,price=Number(item.price)||0,productTitle=item.productTitle||item.title||"Sản phẩm",productCode=item.productCode||"",variantName=String(item.variantName||"").trim(),variantCode=String(item.variantCode||"").trim();
        const productKey=[String(item.productId||""),productCode,variantCode||variantName].join("|");
        if(!customer.productsMap.has(productKey))customer.productsMap.set(productKey,{productId:item.productId||null,productTitle,productCode,variantName,variantCode,totalQty:0,totalAmount:0,orderCount:0});
        const product=customer.productsMap.get(productKey);product.totalQty+=qty;product.totalAmount+=Number(item.total)||price*qty;product.orderCount++;customer.totalQty+=qty;
      }
    }
    let customers=Array.from(map.values()).map(c=>{const products=Array.from(c.productsMap.values());return {customerName:c.customerName,customerPhone:c.customerPhone,orderCount:c.orderCount,totalQty:c.totalQty,totalSpent:c.totalSpent,totalPaid:c.totalPaid,totalDebt:c.totalDebt,lastOrderAt:c.lastOrderAt,products,productDetails:products};});
    if(search)customers=customers.filter(c=>c.customerName.toLowerCase().includes(search)||c.customerPhone.toLowerCase().includes(search));
    const totalCustomers=customers.length,totalPages=Math.ceil(totalCustomers/limit);
    return json({success:true,data:customers.slice((page-1)*limit,page*limit),pagination:{page,limit,totalCustomers,totalPages,hasMore:page<totalPages}},200,headers);
  }
  if(request.method==="GET"&&path==="/api/orders/best-selling-products"){
    const auth=await requireAdmin(request,env,db.collection("users"));
    if(auth.error)return auth.error;
    const page=Math.max(1,parseInt(url.searchParams.get("page"),10)||1);
    const limit=Math.min(100,Math.max(1,parseInt(url.searchParams.get("limit"),10)||20));
    const search=String(url.searchParams.get("search")||"").trim().slice(0,100);
    const type=String(url.searchParams.get("type")||"").trim();
    const categoryId=String(url.searchParams.get("categoryId")||"").trim();
    const fromDate=String(url.searchParams.get("fromDate")||"").trim();
    const toDate=String(url.searchParams.get("toDate")||"").trim();
    const sortBy=url.searchParams.get("sortBy")==="revenue"?"revenue":"qty";
    const validDate=/^\d{4}-\d{2}-\d{2}$/;
    if((fromDate&&!validDate.test(fromDate))||(toDate&&!validDate.test(toDate)))return json({success:false,message:"Ngày phải có định dạng YYYY-MM-DD"},400,headers);
    if(categoryId&&!ObjectId.isValid(categoryId))return json({success:false,message:"categoryId không hợp lệ"},400,headers);
    const match={stockDeducted:true,status:{$ne:"cancelled"}};
    if(fromDate||toDate){
      match.created_at={};
      if(fromDate){const d=new Date(fromDate+"T00:00:00+07:00");if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày bắt đầu không hợp lệ"},400,headers);match.created_at.$gte=d;}
      if(toDate){const d=new Date(toDate+"T23:59:59.999+07:00");if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày kết thúc không hợp lệ"},400,headers);match.created_at.$lte=d;}
    }
    const numeric=field=>({$convert:{input:field,to:"double",onError:0,onNull:0}});
    const pipeline=[
      {$match:match},
      {$unwind:"$items"},
      {$match:{"items.productId":{$ne:null}}},
      {$addFields:{itemQty:numeric("$items.qty"),itemRevenue:{$multiply:[numeric("$items.qty"),numeric("$items.price")]},itemVariantCode:{$ifNull:["$items.variantCode",""]},itemVariantName:{$ifNull:["$items.variantName",""]}}},
      {$match:{itemQty:{$gt:0}}},
      {$group:{
        _id:{productId:"$items.productId",variantKey:{$cond:[{$ne:["$itemVariantCode",""]},{$concat:["CODE:","$itemVariantCode"]},{$concat:["NAME:","$itemVariantName"]}]},variantCode:"$itemVariantCode",variantName:"$itemVariantName"},
        productTitle:{$last:"$items.productTitle"},productCode:{$last:"$items.productCode"},thumbnail:{$last:"$items.thumbnail"},
        soldQty:{$sum:"$itemQty"},revenue:{$sum:"$itemRevenue"},orderIds:{$addToSet:"$_id"}
      }},
      {$group:{
        _id:"$_id.productId",productTitle:{$last:"$productTitle"},productCode:{$last:"$productCode"},thumbnail:{$last:"$thumbnail"},
        soldQty:{$sum:"$soldQty"},revenue:{$sum:"$revenue"},orderIdArrays:{$push:"$orderIds"},
        variants:{$push:{variantCode:"$_id.variantCode",name:"$_id.variantName",soldQty:"$soldQty",revenue:"$revenue"}}
      }},
      {$addFields:{orderCount:{$size:{$reduce:{input:"$orderIdArrays",initialValue:[],in:{$setUnion:["$$value","$$this"]}}}}}},
      {$lookup:{from:"products",localField:"_id",foreignField:"_id",as:"product"}},
      {$unwind:{path:"$product",preserveNullAndEmptyArrays:true}},
      {$addFields:{
        productTitle:{$ifNull:["$product.title","$productTitle"]},productCode:{$ifNull:["$product.code","$productCode"]},
        thumbnail:{$ifNull:["$product.thumbnail","$thumbnail"]},stockQty:{$ifNull:["$product.qty",0]},
        type:"$product.type",categoryId:"$product.categoryId",
        variants:{$map:{input:"$variants",as:"v",in:{
          name:"$$v.name",variantCode:"$$v.variantCode",soldQty:"$$v.soldQty",revenue:"$$v.revenue",
          stockQty:{$let:{vars:{matched:{$arrayElemAt:[{$filter:{input:{$ifNull:["$product.variants",[]]},as:"pv",cond:{$cond:[{$ne:["$$v.variantCode",""]},{$eq:["$$pv.variantCode","$$v.variantCode"]},{$eq:["$$pv.name","$$v.name"]}]}}},0]}},in:{$ifNull:["$$matched.qty",0]}}}
        }}}
      }},
      ...(type?[{$match:{type}}]:[]),
      ...(categoryId?[{$match:{categoryId:new ObjectId(categoryId)}}]:[]),
      ...(search?[{$match:{$or:[{productTitle:{$regex:workerEscapeRegex(search),$options:"i"}},{productCode:{$regex:workerEscapeRegex(search),$options:"i"}}]}}]:[]),
      {$project:{product:0,orderIdArrays:0}},
      {$sort:{[sortBy==="revenue"?"revenue":"soldQty"]:-1,_id:1}},
      {$facet:{
        rows:[{$skip:(page-1)*limit},{$limit:limit}],
        summary:[{$group:{_id:null,totalProducts:{$sum:1},totalSold:{$sum:"$soldQty"},totalRevenue:{$sum:"$revenue"}}}],
        top10:[{$limit:10},{$project:{productTitle:1,productCode:1,soldQty:1,revenue:1}}]
      }}
    ];
    const [result]=await db.collection("orders").aggregate(pipeline,{allowDiskUse:true}).toArray();
    const summary=result?.summary?.[0]||{totalProducts:0,totalSold:0,totalRevenue:0};
    delete summary._id;
    return json({success:true,data:result?.rows||[],summary,top10:result?.top10||[],pagination:{page,limit,total:summary.totalProducts,totalPages:Math.ceil(summary.totalProducts/limit)}},200,headers);
  }

  if(request.method==="GET"&&path==="/api/orders"){
    const page=Math.max(Number(url.searchParams.get("page"))||1,1),limit=Math.min(Number(url.searchParams.get("limit"))||20,100),search=String(url.searchParams.get("search")||"").trim(),status=String(url.searchParams.get("status")||"").trim(),fromDate=String(url.searchParams.get("fromDate")||"").trim(),toDate=String(url.searchParams.get("toDate")||"").trim();
    const filter={},phone=String(url.searchParams.get("phone")||"").trim();
    if(phone)filter.customerPhone=phone;
    if(status){if(!statuses.includes(status))return json({success:false,message:"Trạng thái đơn hàng không hợp lệ"},400,headers);filter.status=status;}
    if(search){const rx=new RegExp(workerEscapeRegex(search),"i");filter.$or=[{code:rx},{customerName:rx},{customerPhone:rx}];}
    if(fromDate||toDate){
      const dateFilter={};
      if(fromDate){const d=new Date(fromDate+"T00:00:00+07:00");if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày bắt đầu không hợp lệ"},400,headers);dateFilter.$gte=d;}
      if(toDate){const d=new Date(toDate+"T23:59:59.999+07:00");if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày kết thúc không hợp lệ"},400,headers);dateFilter.$lte=d;}
      filter.created_at=dateFilter;
    }
    const [rows,total]=await Promise.all([orders.find(filter).sort({created_at:-1}).skip((page-1)*limit).limit(limit).toArray(),orders.countDocuments(filter)]);
    const enriched=await enrichWorkerOrdersWithCost(rows,db);
    return json({success:true,orders:enriched,total,page,limit,totalPages:Math.ceil(total/limit),hasMore:page*limit<total},200,headers);
  }
  if(request.method==="GET"&&detail){
    if(!ObjectId.isValid(detail[1]))return json({success:false,message:"ID đơn hàng không hợp lệ"},400,headers);
    const order=await orders.findOne({_id:new ObjectId(detail[1])});
    if(!order)return json({success:false,message:"Không tìm thấy đơn hàng"},404,headers);
    if(order.customerId&&ObjectId.isValid(String(order.customerId))){
      const customer=await db.collection("customers").findOne({_id:new ObjectId(String(order.customerId))});
      if(customer)order.customerId=customer;
    }
    const [enriched]=await enrichWorkerOrdersWithCost([order],db);
    return json({success:true,order:enriched},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}

async function handleOrderOutcome(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));
  if(auth.error) return auth.error;
  const path=pathname(url),shopId=outcomeClean(url.searchParams.get("shopId")||url.searchParams.get("shop_id"));
  if(!shopId) return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  const fromRaw=url.searchParams.get("fromDate"),toRaw=url.searchParams.get("toDate");
  const start=fromRaw?new Date(fromRaw):new Date(new Date().getFullYear(),0,1);
  const end=toRaw?new Date(new Date(toRaw).setHours(23,59,59,999)):new Date();
  if(Number.isNaN(start.getTime())||Number.isNaN(end.getTime())||start>end) return json({success:false,message:"Khoảng ngày không hợp lệ."},400,headers);
  const ordersCollection=db.collection("shopeeorders"),returnsCollection=db.collection("shopeereturns");
  const itemDetails=path.endsWith("/products/orders");
  if(!itemDetails) {
    const orders=await ordersCollection.find({shopId,createTime:{$gte:start,$lte:end}}).project({shopId:1,orderSn:1,orderStatus:1,buyerUserId:1,buyerUsername:1,recipientProvince:1,items:1,createTime:1,rawData:1}).toArray();
    const orderSns=orders.map(o=>outcomeClean(o.orderSn)).filter(Boolean);
    const allReturns=orderSns.length?await returnsCollection.find({shopId,orderSn:{$in:orderSns},returnType:{$in:["CUSTOMER_RETURN","DELIVERY_FAILED"]}}).project({shopId:1,orderSn:1,returnSn:1,returnType:1,status:1,shopeeReturnStatus:1,shopeeStatus:1,warehouseStatus:1,isInspected:1,isReceived:1,buyerUsername:1,items:1,requestedShopeeQty:1,totalRequestedQty:1,totalReceivedQty:1,createTime:1,updateTime:1}).toArray():[];
    const activeReturns=allReturns.filter(r=>r.returnType==="CUSTOMER_RETURN"&&outcomeActiveReturn(r));
    const failedReturns=allReturns.filter(r=>r.returnType==="DELIVERY_FAILED");
    const deliveryFailedQty=failedReturns.reduce((sum,r)=>sum+(r.items||[]).reduce((s,i)=>s+outcomeQty(i.requestedQty||i.requestedShopeeQty),0),0);
    const failedOrderSns=new Set(failedReturns.map(r=>outcomeClean(r.orderSn)).filter(Boolean));
    const failedPackageSns=new Set(failedReturns.map(r=>outcomeClean(r.returnSn)).filter(Boolean));
    const pendingInspection=activeReturns.filter(r=>(r.status==="RECEIVED"||r.warehouseStatus==="received"||r.isReceived===true)&&r.isInspected!==true&&(r.items||[]).every(i=>outcomeQty(i.receivedQty)===0));
    const returnsByOrder=new Map();
    for(const r of activeReturns){const key=outcomeClean(r.orderSn);if(!returnsByOrder.has(key))returnsByOrder.set(key,[]);returnsByOrder.get(key).push(r);}
    const byProvince=new Map(),byProduct=new Map(),byBuyer=new Map();
    let cancelledOrders=0,returnedOrders=0,successfulOrders=0,deliveredSuccessfullyQty=0,cancelledQty=0,orderedQty=0,returnedRequestedQty=0,returnedReceivedQty=0;
    for(const order of orders) {
      const sn=outcomeClean(order.orderSn),cancelled=outcomeCancelled(order.orderStatus),delivered=!cancelled&&outcomeDelivered(order.orderStatus),orderReturns=returnsByOrder.get(sn)||[],returned=orderReturns.length>0;
      if(cancelled)cancelledOrders++;if(returned)returnedOrders++;if(delivered)successfulOrders++;
      const province=outcomeProvince(order),provinceRow=byProvince.get(province)||{province,totalOrders:0,cancelledOrders:0,returnedOrders:0,successfulOrders:0,cancelledQty:0,returnedRequestedQty:0,returnedReceivedQty:0,deliveredSuccessfullyQty:0};
      provinceRow.totalOrders++;if(cancelled)provinceRow.cancelledOrders++;if(returned)provinceRow.returnedOrders++;if(delivered)provinceRow.successfulOrders++;
      const raw=order.rawData||{},buyerKey=outcomeClean(order.buyerUserId||order.buyerUsername||raw.buyer_user_id||raw.buyer_username||"unknown");
      const buyerRow=byBuyer.get(buyerKey)||{key:buyerKey,buyerUserId:outcomeClean(order.buyerUserId||raw.buyer_user_id),buyerUsername:outcomeClean(order.buyerUsername||raw.buyer_username)||"Không xác định",totalOrders:0,cancelledOrders:0,returnedOrders:0};
      buyerRow.totalOrders++;if(cancelled)buyerRow.cancelledOrders++;if(returned)buyerRow.returnedOrders++;byBuyer.set(buyerKey,buyerRow);
      for(const item of order.items||[]) {
        const ordered=outcomeQty(item.quantity);orderedQty+=ordered;const key=outcomeProductKey(item);
        const row=byProduct.get(key)||{key,productId:item.productId||null,itemId:outcomeClean(item.itemId),modelId:outcomeClean(item.modelId),itemSku:outcomeClean(item.variationSku||item.itemSku),productName:outcomeClean(item.itemName)||"Sản phẩm chưa có tên",modelName:outcomeClean(item.modelName),orderedQty:0,cancelledQty:0,successfulQty:0,returnedRequestedQty:0,returnedReceivedQty:0,cancelledOrderCount:0,returnedOrderCount:0};
        row.orderedQty+=ordered;
        if(delivered){row.successfulQty+=ordered;deliveredSuccessfullyQty+=ordered;provinceRow.deliveredSuccessfullyQty+=ordered;}
        if(cancelled){row.cancelledQty+=ordered;row.cancelledOrderCount++;cancelledQty+=ordered;}
        let requested=0,received=0;
        for(const record of orderReturns)for(const ri of record.items||[])if(outcomeMatchesItem(item,ri)){requested+=outcomeQty(ri.requestedQty||ri.requestedShopeeQty);received+=outcomeQty(ri.receivedQty);}
        received=Math.max(received,outcomeQty(item.returnedQty));requested=Math.max(requested,received);requested=Math.min(ordered,requested);received=Math.min(requested,received);
        if(requested>0){row.returnedRequestedQty+=requested;row.returnedOrderCount++;returnedRequestedQty+=requested;}
        row.returnedReceivedQty+=received;returnedReceivedQty+=received;byProduct.set(key,row);
        if(cancelled)provinceRow.cancelledQty+=ordered;
        provinceRow.returnedRequestedQty+=requested;provinceRow.returnedReceivedQty+=received;
      }
      byProvince.set(province,provinceRow);
    }
    const orderBySn=new Map(orders.map(o=>[outcomeClean(o.orderSn),o])),provinceFailedOrders=new Map();
    for(const record of failedReturns) {
      const order=orderBySn.get(outcomeClean(record.orderSn)),province=order?outcomeProvince(order):"Không xác định";
      const row=byProvince.get(province)||{province,totalOrders:0,cancelledOrders:0,returnedOrders:0,cancelledQty:0,returnedRequestedQty:0,returnedReceivedQty:0};
      row.deliveryFailedCases=(row.deliveryFailedCases||0)+1;
      row.deliveryFailedQty=(row.deliveryFailedQty||0)+(record.items||[]).reduce((s,i)=>s+outcomeQty(i.requestedQty||i.requestedShopeeQty),0);
      const set=provinceFailedOrders.get(province)||new Set();if(outcomeClean(record.orderSn))set.add(outcomeClean(record.orderSn));provinceFailedOrders.set(province,set);byProvince.set(province,row);
      for(const failedItem of record.items||[]) {
        const productRow=[...byProduct.values()].find(candidate=>outcomeClean(candidate.itemId)===outcomeClean(failedItem.itemId)&&(!outcomeClean(failedItem.modelId)||outcomeClean(candidate.modelId)===outcomeClean(failedItem.modelId)));
        if(productRow)productRow.deliveryFailedQty=(productRow.deliveryFailedQty||0)+outcomeQty(failedItem.requestedQty||failedItem.requestedShopeeQty);
      }
    }
    const products=[...byProduct.values()].map(row=>({...row,successfulQty:outcomeQty(row.successfulQty),netSoldQty:Math.max(0,row.orderedQty-row.cancelledQty),returnRate:outcomeRate(row.returnedRequestedQty,Math.max(0,row.orderedQty-row.cancelledQty)),deliveryFailedQty:outcomeQty(row.deliveryFailedQty)})).sort((a,b)=>b.cancelledQty+b.returnedRequestedQty-(a.cancelledQty+a.returnedRequestedQty));
    const provinces=[...byProvince.values()].map(row=>({...row,cancellationRate:outcomeRate(row.cancelledOrders,row.totalOrders),returnRate:outcomeRate(row.returnedOrders,row.totalOrders),deliveryFailedCases:outcomeQty(row.deliveryFailedCases),deliveryFailedOrders:outcomeQty(provinceFailedOrders.get(row.province)?.size),deliveryFailedQty:outcomeQty(row.deliveryFailedQty),successfulOrders:outcomeQty(row.successfulOrders),deliveredSuccessfullyQty:outcomeQty(row.deliveredSuccessfullyQty),outcomeRate:outcomeRate(row.cancelledOrders+row.returnedOrders,row.totalOrders)})).sort((a,b)=>(b.cancelledOrders+b.returnedOrders)-(a.cancelledOrders+a.returnedOrders));
    const buyers=[...byBuyer.values()].map(row=>({...row,cancellationRate:outcomeRate(row.cancelledOrders,row.totalOrders),returnRate:outcomeRate(row.returnedOrders,row.totalOrders)})).sort((a,b)=>(b.cancelledOrders+b.returnedOrders)-(a.cancelledOrders+a.returnedOrders));
    const audit=activeReturns.reduce((acc,r)=>{const status=outcomeClean(r.status||r.shopeeReturnStatus||r.shopeeStatus)||"UNKNOWN";acc[status]=(acc[status]||0)+1;return acc;},{});
    return json({success:true,data:{totals:{totalOrders:orders.length,cancelledOrders,returnedOrders,successfulOrders,orderedQty,cancelledQty,deliveredSuccessfullyQty,netSoldQty:Math.max(0,orderedQty-cancelledQty),returnedRequestedQty,returnedReceivedQty,returnCases:activeReturns.length,cancelledCases:cancelledOrders,deliveryFailedCases:failedReturns.length,deliveryFailedOrders:failedOrderSns.size,deliveryFailedPackages:failedPackageSns.size,deliveryFailedQty,receivedPendingInspectionCases:pendingInspection.length},cancellationRate:outcomeRate(cancelledOrders,orders.length),returnRate:outcomeRate(returnedOrders,orders.length),provinceStats:provinces,buyerStats:buyers,productStats:products,receivedPendingInspectionDetails:pendingInspection.map(r=>({returnSn:r.returnSn,orderSn:r.orderSn,status:r.status,shopeeReturnStatus:r.shopeeReturnStatus,requestedQty:(r.items||[]).reduce((s,i)=>s+outcomeQty(i.requestedQty),0)})),returnStatusAudit:audit,period:{fromDate:start,toDate:end},shopId}},200,headers);
  }
  const itemId=outcomeClean(url.searchParams.get("itemId")),modelId=outcomeClean(url.searchParams.get("modelId")),productId=outcomeClean(url.searchParams.get("productId")),sku=outcomeClean(url.searchParams.get("itemSku"));
  if(!itemId&&!productId&&!sku)return json({success:false,message:"Thiếu định danh sản phẩm."},400,headers);
  const itemMatch={};if(itemId)itemMatch.itemId=itemId;if(modelId)itemMatch.modelId=modelId;if(productId)itemMatch.productId=productId;if(sku)itemMatch.$or=[{variationSku:sku},{itemSku:sku}];
  const orderQuery={shopId,createTime:{$gte:start,$lte:end},items:{$elemMatch:itemMatch}};
  const keyword=outcomeClean(url.searchParams.get("keyword"));if(keyword)orderQuery.orderSn={$regex:workerEscapeRegex(keyword),$options:"i"};
  const orders=await ordersCollection.find(orderQuery).project({shopId:1,orderSn:1,orderStatus:1,createTime:1,items:1}).sort({createTime:-1}).toArray();
  const orderSns=orders.map(o=>outcomeClean(o.orderSn)).filter(Boolean);
  const records=orderSns.length?await returnsCollection.find({shopId,orderSn:{$in:orderSns},returnType:{$in:["CUSTOMER_RETURN","DELIVERY_FAILED"]}}).project({orderSn:1,returnSn:1,returnType:1,status:1,shopeeReturnStatus:1,shopeeStatus:1,refundAmount:1,items:1}).toArray():[];
  const recordsByOrder=new Map();for(const r of records){const key=outcomeClean(r.orderSn);if(!recordsByOrder.has(key))recordsByOrder.set(key,[]);recordsByOrder.get(key).push(r);}
  const terminal=["CANCELLED","CANCEL","REJECTED","REQUEST_CANCELLED","CANCELLED_BY_BUYER"],rows=[];
  for(const order of orders) {
    const matchingItems=(order.items||[]).filter(item=>(!itemId||outcomeClean(item.itemId)===itemId)&&(!modelId||outcomeClean(item.modelId)===modelId)&&(!productId||outcomeClean(item.productId)===productId)&&(!sku||outcomeClean(item.variationSku||item.itemSku)===sku));
    for(const item of matchingItems) {
      const orderRecords=recordsByOrder.get(outcomeClean(order.orderSn))||[];
      const customerReturns=orderRecords.filter(r=>r.returnType==="CUSTOMER_RETURN"&&![r.status,r.shopeeReturnStatus,r.shopeeStatus].map(v=>outcomeClean(v).toUpperCase()).some(s=>terminal.includes(s)));
      const deliveryFailures=orderRecords.filter(r=>r.returnType==="DELIVERY_FAILED");
      const matchingReturnItems=customerReturns.flatMap(r=>(r.items||[]).filter(ri=>outcomeMatchesItem(item,ri)).map(ri=>({record:r,item:ri})));
      const matchingFailedItems=deliveryFailures.flatMap(r=>(r.items||[]).filter(fi=>outcomeMatchesItem(item,fi)).map(fi=>({record:r,item:fi})));
      const ordered=outcomeQty(item.quantity),receivedRaw=Math.max(outcomeQty(item.returnedQty),matchingReturnItems.reduce((s,e)=>s+outcomeQty(e.item.receivedQty),0));
      const requestedRaw=Math.max(receivedRaw,matchingReturnItems.reduce((s,e)=>s+outcomeQty(e.item.requestedQty||e.item.requestedShopeeQty),0));
      const returnedRequestedQty=Math.min(ordered,requestedRaw),returnedReceivedQty=Math.min(returnedRequestedQty,receivedRaw);
      const deliveryFailedQty=Math.min(ordered,matchingFailedItems.reduce((s,e)=>s+outcomeQty(e.item.requestedQty||e.item.requestedShopeeQty),0));
      const refundAmount=customerReturns.reduce((s,r)=>s+outcomeQty(r.refundAmount),0),cancelled=outcomeCancelled(order.orderStatus);
      const status=cancelled?"CANCELLED":returnedRequestedQty>0?(refundAmount>0?"REFUNDED":"RETURNED"):deliveryFailedQty>0?"DELIVERY_FAILED":outcomeClean(order.orderStatus).toUpperCase()||"UNKNOWN";
      const requestedRecords=[...new Map(matchingReturnItems.map(e=>[e.record.returnSn,e.record])).values()];
      rows.push({orderSn:outcomeClean(order.orderSn),createTime:order.createTime,orderStatus:outcomeClean(order.orderStatus),productName:outcomeClean(item.itemName)||"Sản phẩm chưa có tên",modelName:outcomeClean(item.modelName),itemSku:outcomeClean(item.variationSku||item.itemSku),quantity:ordered,unitPrice:outcomeQty(item.unitPrice),totalPrice:outcomeQty(item.totalPrice||item.unitPrice*ordered),cancelledQty:cancelled?ordered:0,returnedRequestedQty,returnedReceivedQty,deliveryFailedQty,refundAmount,returnSns:requestedRecords.map(r=>r.returnSn).filter(Boolean),returnStatus:requestedRecords.map(r=>outcomeClean(r.shopeeReturnStatus||r.status)).filter(Boolean).join(", "),status});
    }
  }
  const filterStatus=outcomeClean(url.searchParams.get("status")).toUpperCase();
  const filtered=rows.filter(row=>{
    if(filterStatus==="COMPLETED")return outcomeDelivered(row.orderStatus);
    if(filterStatus==="CANCELLED")return row.cancelledQty>0;
    if(filterStatus==="RETURNED")return row.returnedRequestedQty>0;
    if(filterStatus==="RETURN_RECEIVED")return row.returnedReceivedQty>0;
    if(filterStatus==="REFUNDED")return row.returnedRequestedQty>0&&row.refundAmount>0;
    if(filterStatus==="DELIVERY_FAILED")return row.deliveryFailedQty>0;
    return true;
  });
  const page=Math.max(1,Number(url.searchParams.get("page"))||1),limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||20)),total=filtered.length;
  const pageRows=filtered.slice((page-1)*limit,page*limit);
  const totals={quantity:filtered.reduce((s,r)=>s+r.quantity,0),cancelledQty:filtered.reduce((s,r)=>s+r.cancelledQty,0),returnedRequestedQty:filtered.reduce((s,r)=>s+r.returnedRequestedQty,0),returnedReceivedQty:filtered.reduce((s,r)=>s+r.returnedReceivedQty,0),deliveryFailedQty:filtered.reduce((s,r)=>s+r.deliveryFailedQty,0),refundAmount:filtered.reduce((s,r)=>s+r.refundAmount,0)};
  return json({success:true,data:pageRows,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)},totals},200,headers);
}






async function handleShopeeChat(request,env,db,headers,url){
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;const path=pathname(url),q=url.searchParams,body=await request.json().catch(()=>({})),shopId=String(body.shopId||q.get("shopId")||q.get("shop_id")||"").trim();
 const reviewTaskPath=path.match(/^\/api\/shopee\/chat\/review-tasks\/([^/]+)$/);
 if(path==="/api/shopee/chat/review-tasks"&&request.method==="GET"){
  if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  const since=new Date(Date.now()-3*86400000),[orders,reviews,conversations]=await Promise.all([db.collection("shopeeorders").find({shopId,createTime:{$gte:since},orderStatus:{$nin:["CANCELLED","IN_CANCELLED"]}}).sort({createTime:-1}).limit(100).toArray(),db.collection("shopeereviews").find({shopId,reviewCreatedAt:{$gte:since}}).sort({reviewCreatedAt:-1}).limit(100).toArray(),db.collection("shopeechatconversations").find({shopId}).project({conversationId:1,buyerId:1,buyerName:1}).toArray()]);
  const byBuyerId=new Map(conversations.filter(x=>x.buyerId).map(x=>[String(x.buyerId),x])),byBuyerName=new Map(conversations.filter(x=>x.buyerName).map(x=>[String(x.buyerName).toLowerCase(),x]));
  for(const order of orders){const buyerName=String(order.buyerUsername||"Khách Shopee"),buyerId=String(order.buyerUserId||order.rawData?.buyer_user_id||""),conversation=byBuyerId.get(buyerId)||byBuyerName.get(buyerName.toLowerCase()),eventKey=shopId+":new_order:"+order.orderSn;await db.collection("shopeechatreviewtasks").updateOne({eventKey},{$setOnInsert:{shopId,eventKey,eventType:"new_order",referenceId:order.orderSn,buyerName,buyerId,conversationId:conversation?.conversationId||"",messageText:"Xin chào, Nhật Khang Bike đã nhận được đơn "+order.orderSn+". Vui lòng kiểm tra thông tin đơn hàng, shop sẽ sắp xếp gửi sớm nhất.",status:"pending",createdAt:new Date()}},{upsert:true});}
  for(const review of reviews){if(!review.commentId)continue;const buyerName=String(review.customerUsername||review.customerName||"Quý khách"),conversation=byBuyerName.get(buyerName.toLowerCase()),eventKey=shopId+":review:"+String(review.commentId);await db.collection("shopeechatreviewtasks").updateOne({eventKey},{$setOnInsert:{shopId,eventKey,eventType:"review",referenceId:String(review.commentId),buyerName,buyerId:conversation?.buyerId||"",conversationId:conversation?.conversationId||"",messageText:"Cảm ơn quý khách đã đánh giá sản phẩm của Nhật Khang Bike. Shop rất trân trọng góp ý của quý khách.",status:"pending",createdAt:new Date()}},{upsert:true});}
  const tasks=await db.collection("shopeechatreviewtasks").find({shopId,status:"pending"}).sort({createdAt:-1}).limit(200).toArray();return json({success:true,tasks,total:tasks.length,note:"Nhiệm vụ chỉ tạo gợi ý để nhân viên kiểm tra, không tự gửi tin nhắn."},200,headers);
 }
 if(reviewTaskPath&&request.method==="PATCH"){
  if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);if(!ObjectId.isValid(reviewTaskPath[1]))return json({success:false,message:"ID nhiệm vụ không hợp lệ."},400,headers);
  const status=String(body.status||"").trim();if(!["sent","dismissed"].includes(status))return json({success:false,message:"Trạng thái không hợp lệ."},400,headers);
  const taskCol=db.collection("shopeechatreviewtasks"),task=await taskCol.findOne({_id:new ObjectId(reviewTaskPath[1]),shopId});if(!task)return json({success:false,message:"Không tìm thấy nhiệm vụ."},404,headers);if(task.status==="sent")return json({success:false,message:"Nhiệm vụ này đã được đánh dấu đã gửi."},409,headers);
  const set={status,updatedAt:new Date()};if(status==="sent"){set.sentAt=new Date();set.sentBy=auth.user?._id||null;}const updated=await taskCol.findOneAndUpdate({_id:task._id,shopId},{$set:set},{returnDocument:"after"});return json({success:true,task:updated},200,headers);
 }
 if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
 if(path==="/api/shopee/chat/conversations"&&request.method==="GET"){const params={direction:"latest",type:q.get("type")==="unread"?"unread":"all",page_size:Math.min(100,Math.max(1,Number(q.get("pageSize"))||40))};if(q.get("nextTimestampNano"))params.next_timestamp_nano=q.get("nextTimestampNano");const result=await workerShopeeShopCall(env,shop,"/api/v2/sellerchat/get_conversation_list","GET",params),rows=result.response?.conversations||result.response?.conversation_list||[],normalized=[];for(const item of rows){const id=String(item.conversation_id||item.conversationId||"");if(!id)continue;const buyerId=String(item.to_id||item.user_id||item.buyer_id||""),last=item.latest_message_content||item.last_message?.content||{},update={shopId,conversationId:id,buyerId,buyerName:String(item.to_name||item.username||item.buyer_name||"Khách Shopee"),buyerAvatar:String(item.to_avatar||item.avatar||""),lastMessage:{...last,message_id:item.latest_message_id||"",from_id:item.latest_message_from_id||"",content:last},lastMessageAt:new Date(Number(item.last_message_timestamp||item.last_message_time||Date.now()/1000)*1000),unreadCount:Number(item.unread_count||0),lastMessageFromBuyer:String(item.latest_message_from_id||"")===buyerId,pinned:Boolean(item.pinned||item.is_pinned),rawData:item,syncedAt:new Date()};await db.collection("shopeechatconversations").updateOne({shopId,conversationId:id},{$set:update,$setOnInsert:{createdAt:new Date()}},{upsert:true});normalized.push({...update,preview:String(last.text||last.custom_preview_text?.text||"")});}return json({success:true,conversations:normalized,total:normalized.length,more:Boolean(result.response?.page_result?.more),nextCursor:result.response?.page_result?.next_cursor?.next_message_time_nano||null},200,headers);}
 const conversation=path.match(/^\/api\/shopee\/chat\/conversations\/([^/]+)\/messages$/);
 if(conversation&&request.method==="GET"){const conversationId=decodeURIComponent(conversation[1]),result=await workerShopeeShopCall(env,shop,"/api/v2/sellerchat/get_message_list","GET",{conversation_id:conversationId,offset:String(q.get("offset")||"0"),page_size:Math.min(100,Math.max(1,Number(q.get("pageSize"))||50))}),messages=result.response?.messages||[];for(const item of messages){const messageId=String(item.message_id||item.messageId||item.id||"");if(!messageId)continue;const saved={shopId,conversationId,messageId,fromId:String(item.from_id||""),toId:String(item.to_id||""),senderType:String(item.from_shop_id)===shopId?"seller":"buyer",messageType:String(item.message_type||"text"),text:String(item.content?.text||item.text||""),content:item.content||{},createdAtShopee:new Date(Number(item.created_timestamp||Date.now()/1000)*1000),rawData:item};await db.collection("shopeechatmessages").updateOne({shopId,conversationId,messageId},{$set:saved,$setOnInsert:{createdAt:new Date()}},{upsert:true});}const saved=await db.collection("shopeechatmessages").find({shopId,conversationId}).sort({createdAtShopee:1}).limit(300).toArray();return json({success:true,messages:saved,nextOffset:result.response?.page_result?.next_offset||"",pageSize:messages.length},200,headers);}
 const send=path.match(/^\/api\/shopee\/chat\/conversations\/([^/]+)\/messages$/);if(send&&request.method==="POST"){const toId=String(body.toId||""),message=String(body.text||"").trim();if(!toId||!message||message.length>5000)return json({success:false,message:"Thiếu người nhận/nội dung hoặc nội dung vượt 5.000 ký tự."},400,headers);const result=await workerShopeeShopCall(env,shop,"/api/v2/sellerchat/send_message","POST",{to_id:Number(toId),message_type:"text",content:{text:message}}),data=result.response||result,id=String(data.message_id||data.messageId||"local-"+Date.now()),saved={shopId,conversationId:send[1],messageId:id,fromId:"",toId,senderType:"seller",messageType:"text",text:message,content:data.content||{text:message},createdAtShopee:new Date(),rawData:data};await db.collection("shopeechatmessages").updateOne({shopId,conversationId:send[1],messageId:id},{$set:saved,$setOnInsert:{createdAt:new Date()}},{upsert:true});return json({success:true,message:saved},200,headers);}
 const read=path.match(/^\/api\/shopee\/chat\/conversations\/([^/]+)\/read$/);if(read&&request.method==="POST"){const lastReadMessageId=String(body.lastReadMessageId||"");if(!lastReadMessageId)return json({success:false,message:"Thiếu lastReadMessageId."},400,headers);const result=await workerShopeeShopCall(env,shop,"/api/v2/sellerchat/read_conversation","POST",{conversation_id:decodeURIComponent(read[1]),last_read_message_id:lastReadMessageId});await db.collection("shopeechatconversations").updateOne({shopId,conversationId:decodeURIComponent(read[1])},{$set:{unreadCount:0,syncedAt:new Date()}});return json({success:true,data:result.response||result},200,headers);}
 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}



async function handleShopeeInventory(request,env,db,headers,url,client) {
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const path=pathname(url),q=url.searchParams,body=await request.json().catch(()=>({})),tx=db.collection("shopeestocktransactions");
 if(path==="/api/shopee/inventory/transactions"&&request.method==="GET"){
  const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
  const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={shopId};
  if(q.get("orderSn"))filter.orderSn=String(q.get("orderSn")).trim();if(q.get("returnSn"))filter.returnSn=String(q.get("returnSn")).trim();
  const [data,total]=await Promise.all([tx.find(filter).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).toArray(),tx.countDocuments(filter)]);
  return json({success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}},200,headers);
 }
 const exp=path.match(/^\/api\/shopee\/inventory\/orders\/([^/]+)\/export$/);
 if(exp&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),orderSn=decodeURIComponent(exp[1]),itemKey=String(body.itemKey||""),productId=String(body.productId||""),variantCode=String(body.variantCode||""),requestId=String(body.requestId||""),qty=Number(body.qty),note=String(body.note||"");
  if(!shopId||!itemKey||!productId||!variantCode||requestId.length<8||requestId.length>100||!ObjectId.isValid(productId)||!Number.isInteger(qty)||qty<=0)return json({success:false,message:"Thông tin xuất kho không hợp lệ"},400,headers);
  const key="SHOPEE:ORDER:"+shopId+":"+orderSn+":"+itemKey+":"+requestId,session=client.startSession();let result;
  try{await session.withTransaction(async()=>{
   const old=await tx.findOne({idempotencyKey:key},{session});if(old){result={alreadyProcessed:true,transaction:old};return;}
   const order=await db.collection("shopeeorders").findOne({shopId,orderSn},{session});if(!order)throw new Error("Không tìm thấy đơn Shopee");
   if(["CANCELLED","IN_CANCEL"].includes(String(order.orderStatus||"").toUpperCase()))throw new Error("Đơn đã hủy hoặc đang chờ hủy");
   const items=order.items||[],item=items.find(x=>String(x.itemId)+"_"+String(x.modelId||"0")===itemKey);if(!item)throw new Error("Không tìm thấy sản phẩm trong đơn");
   if(item.mappingStatus!=="mapped"||String(item.productId)!==productId||String(item.variantCode)!==variantCode)throw new Error("SKU mapping không khớp dòng đơn");
   const mapping=await db.collection("shopeeskumappings").findOne({shopId,itemId:String(item.itemId),modelId:String(item.modelId||"0"),isActive:true},{session});if(!mapping||String(mapping.productId)!==productId||String(mapping.variantCode)!==variantCode)throw new Error("Không có mapping SKU đang hoạt động phù hợp");
   const multiplier=Math.max(1,Number(item.quantityMultiplier||mapping.quantityMultiplier||1)),ordered=Number(item.quantity||0)*multiplier,deducted=Number(item.deductedQty||0),remaining=ordered-deducted;
   if(!Number.isInteger(multiplier)||!Number.isInteger(ordered)||qty>remaining||remaining<=0)throw new Error("Số lượng xuất vượt số lượng còn phải xuất: "+Math.max(0,remaining));
   const pid=new ObjectId(productId),product=await db.collection("products").findOne({_id:pid},{session});if(!product)throw new Error("Không tìm thấy sản phẩm kho");
   const variants=product.variants||[],vi=variants.findIndex(v=>String(v.variantCode||v.code||v.sku||"")===variantCode);if(vi<0)throw new Error("Không tìm thấy biến thể kho");
   const variant=variants[vi],variantName=String(variant.variantName||variant.name||variant.title||""),current=Number(variant.qty||0);if(current<qty)throw new Error("Không đủ tồn kho");
   const batches=await db.collection("inventorybatches").find({productId:pid,variantCode,isActive:true,remainingQty:{$gt:0}},{session}).sort({importDate:1,createdAt:1,_id:1}).toArray();
   if(batches.reduce((n,b)=>n+Number(b.remainingQty||0),0)<qty)throw new Error("Tổng tồn lô không đủ xuất FIFO");
   let left=qty,before=current;const allocations=[];
   for(const b of batches){if(left<=0)break;const available=Number(b.remainingQty||0),take=Math.min(available,left),after=available-take;if(!take)continue;
    const changed=await db.collection("inventorybatches").updateOne({_id:b._id,remainingQty:available},{$set:{remainingQty:after,isActive:after>0,updatedAt:new Date()}},{session});if(!changed.matchedCount)throw new Error("Lô FIFO vừa thay đổi, vui lòng thử lại");
    allocations.push({productId:pid,variantCode,variantName,batchId:b._id,batchCode:b.batchCode,qty:take,unitCost:Number(b.unitCost||variant.unitCost||0)});
    await db.collection("inventoryhistories").insertOne({type:"export",referenceType:"ShopeeOrder",referenceId:order._id,referenceCode:orderSn,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName,variantCode,batchId:b._id,batchCode:b.batchCode||"",unitCost:Number(b.unitCost||variant.unitCost||0),qty:-take,beforeQty:before,afterQty:before-take,note:note||"Xuất kho đơn Shopee "+orderSn,createdBy:auth.user._id||null,created_at:new Date()},{session});
    before-=take;left-=take;
   }
   if(left)throw new Error("Không thể phân bổ đủ số lượng FIFO");
   variants[vi].qty=current-qty;product.qty=variants.reduce((n,v)=>n+Number(v.qty||0),0);await db.collection("products").updateOne({_id:pid},{$set:{variants,qty:product.qty,updated_at:new Date()}},{session});
   item.quantityMultiplier=multiplier;item.deductedQty=deducted+qty;
   const allMapped=items.every(x=>x.mappingStatus==="mapped"&&x.productId&&x.variantCode),allDone=items.every(x=>Number(x.deductedQty||0)>=Number(x.quantity||0)*Math.max(1,Number(x.quantityMultiplier||1))),sum=items.reduce((n,x)=>n+Number(x.deductedQty||0),0),stockStatus=allMapped&&allDone?"deducted":sum>0?"partially_deducted":allMapped?"ready":"unmapped";
   await db.collection("shopeeorders").updateOne({_id:order._id},{$set:{items,stockStatus,stockDeducted:stockStatus==="deducted",...(stockStatus==="deducted"&&!order.stockDeductedAt?{stockDeductedAt:new Date(),stockDeductedBy:auth.user._id||null}:{}),updatedAt:new Date()}},{session});
   const doc={idempotencyKey:key,shopId,kind:"order_export",orderSn,itemKey,allocations,totalQty:qty,status:"completed",note,createdBy:auth.user._id||null,createdAt:new Date(),updatedAt:new Date()},ins=await tx.insertOne(doc,{session});
   result={alreadyProcessed:false,transaction:{...doc,_id:ins.insertedId},orderStockStatus:stockStatus,orderedStockQty:ordered,deductedQty:item.deductedQty,remainingOrderQty:ordered-item.deductedQty,remainingQty:variants[vi].qty};
  });return json({success:true,message:result?.alreadyProcessed?"Giao dịch này đã được xử lý trước đó":"Đã xuất kho thành công",data:result},200,headers);
  }catch(e){return json({success:false,message:e.message||"Không thể xuất kho"},e.code===11000?409:400,headers);}finally{await session.endSession();}
 }
 const recv=path.match(/^\/api\/shopee\/inventory\/returns\/([^/]+)\/receive$/);
 if(recv&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),returnSn=decodeURIComponent(recv[1]),itemKey=String(body.itemKey||""),requestId=String(body.requestId||""),received=Number(body.receivedQty),good=Number(body.goodQty),damaged=Number(body.damagedQty),note=String(body.note||"");
  if(!shopId||!itemKey||requestId.length<8||requestId.length>100||!Number.isInteger(received)||!Number.isInteger(good)||!Number.isInteger(damaged)||received<=0||good<0||damaged<0||good+damaged!==received)return json({success:false,message:"Thông tin nhận hàng hoàn không hợp lệ"},400,headers);
  const key="SHOPEE:RETURN:"+shopId+":"+returnSn+":"+itemKey+":"+requestId,session=client.startSession();let result;
  try{await session.withTransaction(async()=>{
   const old=await tx.findOne({idempotencyKey:key},{session});if(old){result={alreadyProcessed:true,transaction:old};return;}
   const ret=await db.collection("shopeereturns").findOne({shopId,returnSn},{session});if(!ret)throw new Error("Không tìm thấy phiếu trả hàng");if(ret.warehouseStatus==="closed")throw new Error("Phiếu hoàn đã đóng");
   const returnItems=ret.items||[],item=returnItems.find(x=>String(x.itemId)+"_"+String(x.modelId||"0")===itemKey);if(!item)throw new Error("Không tìm thấy sản phẩm trong phiếu hoàn");
   const requested=Number(item.requestedQty||0),oldReceived=Number(item.receivedQty||0);if(!Number.isInteger(requested)||requested<=0||oldReceived+received>requested)throw new Error("Số lượng nhận vượt số lượng yêu cầu hoàn");
   const order=await db.collection("shopeeorders").findOne({shopId,orderSn:String(ret.orderSn||"")},{session});if(!order)throw new Error("Không tìm thấy đơn gốc");
   const orderItems=order.items||[],orderItem=orderItems.find(x=>String(x.itemId)+"_"+String(x.modelId||"0")===String(item.orderItemKey||itemKey));if(!orderItem)throw new Error("Không tìm thấy dòng hàng trong đơn gốc");
   if(Number(orderItem.returnedQty||0)+received>Number(orderItem.deductedQty||0))throw new Error("Số lượng hoàn vượt số lượng đã xuất");
   let batch=null,allocations=[],remainingQty=null;
   if(good>0){
    if(item.mappingStatus!=="mapped"||!item.productId||!item.variantCode||String(item.productId)!==String(orderItem.productId)||String(item.variantCode)!==String(orderItem.variantCode)||!ObjectId.isValid(String(item.productId)))throw new Error("SKU hoàn chưa ánh xạ đúng với đơn gốc");
    const pid=new ObjectId(String(item.productId)),product=await db.collection("products").findOne({_id:pid},{session});if(!product)throw new Error("Không tìm thấy sản phẩm kho");
    const variants=product.variants||[],vi=variants.findIndex(v=>String(v.variantCode||v.code||v.sku||"")===String(item.variantCode));if(vi<0)throw new Error("Không tìm thấy biến thể kho");
    const variant=variants[vi],before=Number(variant.qty||0),after=before+good,batchCode="SHOPEE-RETURN-"+new ObjectId().toString(),unitCost=Number(variant.unitCost||0);
    const bdoc={batchCode,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName:variant.variantName||variant.name||"",variantCode:String(item.variantCode),importDate:new Date(),importQty:good,remainingQty:good,reservedQty:0,unitCost,source:"RETURN",sourceConfidence:"high",note:note||"Nhập hàng tốt hoàn Shopee "+returnSn,isActive:true,createdAt:new Date(),updatedAt:new Date()},bi=await db.collection("inventorybatches").insertOne(bdoc,{session});batch={...bdoc,_id:bi.insertedId};
    variants[vi].qty=after;product.qty=variants.reduce((n,v)=>n+Number(v.qty||0),0);await db.collection("products").updateOne({_id:pid},{$set:{variants,qty:product.qty,updated_at:new Date()}},{session});
    await db.collection("inventoryhistories").insertOne({type:"import",referenceType:"ShopeeReturn",referenceId:ret._id,referenceCode:returnSn,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName:variant.variantName||variant.name||"",variantCode:String(item.variantCode),batchId:batch._id,batchCode,unitCost,qty:good,beforeQty:before,afterQty:after,note:note||"Nhập lại hàng tốt hoàn Shopee "+returnSn,createdBy:auth.user._id||null,created_at:new Date()},{session});
    allocations.push({productId:pid,variantCode:item.variantCode,variantName:variant.variantName||variant.name||"",batchId:batch._id,batchCode,qty:good,unitCost,beforeQty:before,afterQty:after});remainingQty=after;
   }
   item.receivedQty=oldReceived+received;item.goodQty=Number(item.goodQty||0)+good;item.damagedQty=Number(item.damagedQty||0)+damaged;item.restockedQty=Number(item.restockedQty||0)+good;orderItem.returnedQty=Number(orderItem.returnedQty||0)+received;
   await db.collection("shopeeorders").updateOne({_id:order._id},{$set:{items:orderItems,updatedAt:new Date()}},{session});
   const allReceived=returnItems.every(x=>Number(x.receivedQty||0)>=Number(x.requestedQty||0)),allInspected=returnItems.every(x=>Number(x.goodQty||0)+Number(x.damagedQty||0)===Number(x.receivedQty||0)),allRestocked=returnItems.every(x=>Number(x.restockedQty||0)>=Number(x.goodQty||0));
   ret.warehouseStatus=allReceived&&allInspected&&allRestocked?"restocked":returnItems.some(x=>Number(x.restockedQty||0)>0)?"partially_restocked":"received";ret.receivedAt=ret.receivedAt||new Date();ret.receivedBy=ret.receivedBy||auth.user._id||null;ret.inspectedAt=ret.inspectedAt||new Date();ret.inspectedBy=ret.inspectedBy||auth.user._id||null;
   await db.collection("shopeereturns").updateOne({_id:ret._id},{$set:{items:returnItems,warehouseStatus:ret.warehouseStatus,receivedAt:ret.receivedAt,receivedBy:ret.receivedBy,inspectedAt:ret.inspectedAt,inspectedBy:ret.inspectedBy,updatedAt:new Date()}},{session});
   const doc={idempotencyKey:key,shopId,kind:good>0?"return_import":"return_adjustment",returnSn,orderSn:String(ret.orderSn||""),itemKey,allocations,totalQty:good,status:"completed",note:note||"Nhận "+received+", tốt "+good+", hỏng "+damaged,createdBy:auth.user._id||null,createdAt:new Date(),updatedAt:new Date()},ins=await tx.insertOne(doc,{session});
   result={alreadyProcessed:false,transaction:{...doc,_id:ins.insertedId},batch,orderSn:order.orderSn,returnSn,receivedQty:received,goodQty:good,damagedQty:damaged,returnedQty:orderItem.returnedQty,remainingQty};
  });return json({success:true,message:result?.alreadyProcessed?"Lần nhận hàng này đã được xử lý trước đó":"Đã ghi nhận hàng hoàn",data:result},200,headers);
  }catch(e){return json({success:false,message:e.message||"Không thể ghi nhận hàng hoàn"},e.code===11000?409:400,headers);}finally{await session.endSession();}
 }
 return json({success:false,message:"Shopee inventory route không được hỗ trợ",path},404,headers);
}


async function handleShopeeReturns(request,env,db,headers,url,client){
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;const path=pathname(url),q=url.searchParams,body=await request.json().catch(()=>({})),shopId=String(body.shopId||q.get("shopId")||"").trim(),col=db.collection("shopeereturns");if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
 if(path==="/api/shopee/returns"&&request.method==="GET"){const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={shopId},keyword=String(q.get("keyword")||"").trim();if(keyword)filter.$or=[{returnSn:{$regex:workerEscapeRegex(keyword),$options:"i"}},{orderSn:{$regex:workerEscapeRegex(keyword),$options:"i"}}];if(q.get("warehouseStatus")&&q.get("warehouseStatus")!=="all")filter.warehouseStatus=String(q.get("warehouseStatus"));if(q.get("returnType")&&q.get("returnType")!=="all")filter.requestType=String(q.get("returnType"));const [data,total]=await Promise.all([col.find(filter).sort({updateTime:-1,updatedAt:-1}).skip((page-1)*limit).limit(limit).toArray(),col.countDocuments(filter)]);return json({success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)},total},200,headers);}
 if(path==="/api/shopee/returns/audit-history"&&request.method==="GET"){const returns=await col.find({shopId}).sort({updatedAt:-1}).limit(500).toArray(),tx=await db.collection("shopeestocktransactions").find({shopId,kind:"return_import"}).toArray(),txSn=new Set(tx.map(x=>x.returnSn));return json({success:true,message:"Đối soát lịch sử phiếu hoàn, không thay đổi kho.",data:{total:returns.length,restocked:returns.filter(x=>x.resolution==="RESTOCK").length,missingTransaction:returns.filter(x=>x.resolution==="RESTOCK"&&!txSn.has(x.returnSn)).map(x=>({returnSn:x.returnSn,orderSn:x.orderSn,warehouseStatus:x.warehouseStatus})),transactions:tx.length}},200,headers);}
 const detail=path.match(/^\/api\/shopee\/returns\/([^/]+)$/);if(detail&&request.method==="GET"){const doc=await col.findOne({shopId,returnSn:decodeURIComponent(detail[1])});return doc?json({success:true,data:doc},200,headers):json({success:false,message:"Không tìm thấy yêu cầu trả hàng."},404,headers);}
 if(path==="/api/shopee/returns/sync"&&request.method==="POST"){
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const to=Math.floor(Date.now()/1000),from=Number(body.timeFrom)||to-30*86400,pageSize=100;let pageNo=0,more=true,saved=0,failed=0,results=[],loops=0;
  const mappings=await db.collection("shopeeskumappings").find({shopId,isActive:true}).toArray(),map=new Map(mappings.map(m=>[String(m.itemId)+"_"+String(m.modelId||"0"),m]));
  while(more&&loops++<100){const list=await workerShopeeShopCall(env,shop,"/api/v2/returns/get_return_list","GET",{page_no:pageNo,page_size:pageSize,update_time_from:from,update_time_to:to}),response=list.response||list,rows=response.return||response.returns||response.return_list||[];for(const raw of rows){try{const returnSn=String(raw.return_sn||"");if(!returnSn)continue;const remote=await workerShopeeShopCall(env,shop,"/api/v2/returns/get_return_detail","GET",{return_sn:returnSn}),detail=remote.response?.return||remote.response||remote,old=await col.findOne({shopId,returnSn}),rawItems=detail.item_list||raw.item_list||[],items=rawItems.map(item=>{const key=String(item.item_id||"")+"_"+String(item.model_id||"0"),m=map.get(key),previous=(old?.items||[]).find(x=>String(x.itemId)===String(item.item_id)&&String(x.modelId||"0")===String(item.model_id||"0"));return {itemId:String(item.item_id||""),modelId:String(item.model_id||"0"),itemName:String(item.item_name||previous?.itemName||""),modelName:String(item.model_name||previous?.modelName||""),itemSku:String(item.item_sku||previous?.itemSku||""),variationSku:String(item.model_sku||previous?.variationSku||""),requestedQty:Number(item.amount||item.quantity||previous?.requestedQty||0),productId:m?.productId||previous?.productId||null,variantCode:String(m?.variantCode||previous?.variantCode||""),variantName:String(m?.variantName||previous?.variantName||""),mappingStatus:m?.productId&&m?.variantCode?"mapped":previous?.mappingStatus||"unmapped",receivedQty:Number(previous?.receivedQty||0),goodQty:Number(previous?.goodQty||0),damagedQty:Number(previous?.damagedQty||0),restockedQty:Number(previous?.restockedQty||0)};});
    const doc={shopId,returnSn,orderSn:String(detail.order_sn||raw.order_sn||old?.orderSn||""),status:String(detail.status||raw.status||old?.status||"UNKNOWN"),reason:String(detail.reason||raw.reason||old?.reason||""),refundAmount:Number(detail.refund_amount ?? raw.refund_amount ?? old?.refundAmount ?? 0),currency:String(detail.currency||raw.currency||old?.currency||"VND"),logisticsStatus:String(detail.logistics_status||raw.logistics_status||old?.logisticsStatus||""),trackingNumber:String(detail.tracking_number||raw.tracking_number||old?.trackingNumber||""),requestType:String(detail.request_type||raw.request_type||old?.requestType||""),createTime:detail.create_time?new Date(Number(detail.create_time)*1000):old?.createTime||null,updateTime:detail.update_time?new Date(Number(detail.update_time)*1000):old?.updateTime||null,items,warehouseStatus:old?.warehouseStatus||"in_transit",lastSyncedAt:new Date(),rawData:detail};
    await col.updateOne({shopId,returnSn},{$set:doc,$setOnInsert:{createdAt:new Date(),receivedAt:null,receivedBy:null,inspectedAt:null,inspectedBy:null}},{upsert:true});saved++;results.push({returnSn,success:true});
   }catch(e){failed++;results.push({returnSn:String(raw.return_sn||""),success:false,message:e.message});}}
   more=Boolean(response.more);pageNo++;if(!rows.length)break;
  }return json({success:failed===0,message:"Đồng bộ phiếu hàng hoàn Shopee.",data:{saved,failed,results}},failed?207:200,headers);
 }
 const action=path.match(/^\/api\/shopee\/returns\/([^/]+)\/(receive|inspect|resolve)$/);if(action&&request.method==="POST"){const returnSn=decodeURIComponent(action[1]),doc=await col.findOne({shopId,returnSn});if(!doc)return json({success:false,message:"Không tìm thấy yêu cầu trả hàng."},404,headers);const now=new Date(),kind=action[2];
  if(kind==="receive"){if(doc.isReceived||doc.receivedAt)return json({success:true,data:doc,message:"Phiếu đã xác nhận nhận hàng."},200,headers);const r=await col.findOneAndUpdate({shopId,returnSn},{$set:{isReceived:true,receivedAt:now,receivedBy:auth.user._id||null,warehouseStatus:"received",note:String(body.note||doc.note||""),updatedAt:now}},{returnDocument:"after"});return json({success:true,message:"Đã xác nhận nhận kiện hàng hoàn.",data:r},200,headers);}
  if(kind==="inspect"){if(!doc.isReceived&&!doc.receivedAt)return json({success:false,message:"Chỉ được kiểm tra sau khi xác nhận đã nhận hàng."},409,headers);if(!Array.isArray(body.items))return json({success:false,message:"Danh sách kiểm tra không hợp lệ."},400,headers);const items=[...(doc.items||[])];for(const input of body.items){const item=items.find(x=>String(x.itemId)===String(input.itemId)&&String(x.modelId||"0")===String(input.modelId||"0"));if(!item)return json({success:false,message:"Không tìm thấy dòng hàng hoàn "+String(input.itemId)},400,headers);const good=Number(input.goodQty),damaged=Number(input.damagedQty);if(!Number.isInteger(good)||!Number.isInteger(damaged)||good<0||damaged<0||good+damaged>Number(item.receivedQty||item.requestedQty||0))return json({success:false,message:"Số lượng tốt/hỏng không hợp lệ."},400,headers);item.goodQty=good;item.damagedQty=damaged;item.inspectionNote=String(input.note||"");}const r=await col.findOneAndUpdate({shopId,returnSn},{$set:{items,isInspected:true,inspectedAt:now,inspectedBy:auth.user._id||null,warehouseStatus:"inspected",note:String(body.note||doc.note||""),updatedAt:now}},{returnDocument:"after"});return json({success:true,message:"Đã lưu kết quả kiểm tra hàng hoàn.",data:r},200,headers);}
  const resolution=String(body.resolution||"").toUpperCase();if(!["RESTOCK","NO_RESTOCK"].includes(resolution))return json({success:false,message:"Chọn RESTOCK hoặc NO_RESTOCK."},400,headers);if(!doc.isInspected&&!doc.inspectedAt)return json({success:false,message:"Chỉ được xử lý sau khi kiểm tra hàng hoàn."},409,headers);if(doc.resolution)return json({success:true,data:doc,message:"Phiếu đã xử lý trước đó."},200,headers);
  if(resolution==="NO_RESTOCK"){const r=await col.findOneAndUpdate({shopId,returnSn},{$set:{resolution,warehouseStatus:"closed",resolvedAt:now,resolvedBy:auth.user._id||null,note:String(body.note||doc.note||""),updatedAt:now}},{returnDocument:"after"});return json({success:true,message:"Đã xác nhận không nhập lại kho.",data:r},200,headers);}
  const session=client.startSession();let result;try{await session.withTransaction(async()=>{const fresh=await col.findOne({shopId,returnSn},{session}),allocations=[];for(const item of fresh.items||[]){const qty=Math.max(0,Number(item.goodQty||0)-Number(item.restockedQty||0));if(!qty)continue;if(item.mappingStatus!=="mapped"||!item.productId||!item.variantCode)throw new Error("Phiếu có hàng tốt chưa ánh xạ kho: "+item.itemName);const pid=ObjectId.isValid(String(item.productId))?new ObjectId(String(item.productId)):item.productId,product=await db.collection("products").findOne({_id:pid},{session}),vs=product?.variants||[],idx=vs.findIndex(v=>String(v.variantCode)===String(item.variantCode));if(!product||idx<0)throw new Error("Không tìm thấy sản phẩm/biến thể kho.");const batchCode="RET-"+String(shopId)+"-"+returnSn+"-"+String(item.itemId)+"-"+String(item.modelId||"0");let batch=await db.collection("inventorybatches").findOne({batchCode},{session});if(!batch){const bdoc={batchCode,productId:pid,productTitle:product.title||product.name||"",productCode:product.code||"",variantName:item.variantName||"",variantCode:item.variantCode,importDate:now,importQty:qty,remainingQty:qty,reservedQty:0,unitCost:Number(vs[idx].unitCost||0),source:"RETURN",sourceConfidence:"high",note:"Shopee return "+returnSn,isActive:true,createdAt:now,updatedAt:now};const inserted=await db.collection("inventorybatches").insertOne(bdoc,{session});batch={...bdoc,_id:inserted.insertedId};vs[idx].qty=Number(vs[idx].qty||0)+qty;product.qty=Number(product.qty||0)+qty;await db.collection("products").updateOne({_id:pid},{$set:{variants:vs,qty:product.qty,updated_at:now}},{session});await db.collection("inventoryhistories").insertOne({type:"import",referenceType:"shopee_return",referenceId:fresh._id,referenceCode:returnSn,productId:pid,productTitle:product.title||product.name||"",productCode:product.code||"",variantName:item.variantName||"",variantCode:item.variantCode,batchId:batch._id,batchCode,unitCost:Number(vs[idx].unitCost||0),qty,beforeQty:Number(vs[idx].qty||0)-qty,afterQty:Number(vs[idx].qty||0),note:"Shopee hàng hoàn nhập kho",createdBy:auth.user._id||null,created_at:now},{session});}
    allocations.push({productId:pid,variantCode:item.variantCode,variantName:item.variantName,batchId:batch._id,batchCode,qty,unitCost:Number(batch.unitCost||0)});item.restockedQty=Number(item.restockedQty||0)+qty;}
   fresh.resolution="RESTOCK";fresh.warehouseStatus="restocked";fresh.resolvedAt=now;fresh.resolutionAt=now;fresh.resolvedBy=auth.user._id||null;fresh.stockProcessed=true;fresh.restockedStockQty=allocations.reduce((s,a)=>s+a.qty,0);fresh.updatedAt=now;const set={...fresh};delete set._id;await col.updateOne({_id:fresh._id},{$set:set},{session});await db.collection("shopeestocktransactions").insertOne({idempotencyKey:["SHOPEE","RETURN",shopId,returnSn,"RESOLVE"].join(":"),shopId,orderSn:fresh.orderSn||"",returnSn,kind:"return_import",status:"completed",allocations,totalQty:fresh.restockedStockQty,note:"Shopee return restock",createdAt:now,updatedAt:now},{session});result=fresh;});}catch(e){return json({success:false,message:e.message},409,headers);}finally{await session.endSession();}return json({success:true,message:"Đã nhập hàng tốt vào kho và tạo lô RETURN.",data:result},200,headers);
 }

 if(path==="/api/shopee/returns/resync-marked"&&request.method==="POST"){
  const candidates=await col.find({shopId,resolution:"RESTOCK",stockProcessed:true,restockedStockQty:{$gt:0}}).sort({resolutionAt:1,createdAt:1}).limit(100).toArray(),summary={scanned:candidates.length,restored:0,restoredQty:0,skipped:0,failed:0,details:[]};
  for(const candidate of candidates){const session=client.startSession();try{let outcome;await session.withTransaction(async()=>{const doc=await col.findOne({_id:candidate._id,shopId},{session});if(!doc||doc.resolution!=="RESTOCK"||!doc.stockProcessed||Number(doc.restockedStockQty)<=0){outcome={status:"skipped",reason:"Phiếu không còn ở trạng thái RESTOCK."};return;}const key=["SHOPEE","RETURN",shopId,doc.returnSn,"RESOLVE"].join(":"),tx=await db.collection("shopeestocktransactions").findOne({idempotencyKey:key},{session});if(tx){outcome={status:"skipped",reason:"Đã có transaction nhập kho; không cộng trùng."};return;}const hist=await db.collection("inventoryhistories").findOne({referenceType:"shopee_return",referenceCode:doc.returnSn,type:"import",qty:{$gt:0}},{session}),batchExisting=await db.collection("inventorybatches").findOne({source:"RETURN",note:{$regex:workerEscapeRegex(doc.returnSn)},importQty:{$gt:0}},{session});if(hist||batchExisting){outcome={status:"skipped",reason:"Đã có lô/lịch sử nhập một phần; cần đối soát thủ công."};return;}const allocations=[];let totalQty=0;for(let index=0;index<(doc.items||[]).length;index++){const item=doc.items[index],qty=Math.max(0,Number(item.restockedQty||0));if(!qty)continue;if(!item.productId||!item.variantCode||item.mappingStatus!=="mapped"&&!item.isMapped)throw new Error("Thiếu SKU mapping hợp lệ: "+String(item.itemName||""));const pid=ObjectId.isValid(String(item.productId))?new ObjectId(String(item.productId)):item.productId,product=await db.collection("products").findOne({_id:pid},{session});if(!product)throw new Error("Không tìm thấy sản phẩm kho "+String(item.productId));const variants=product.variants||[],idx=variants.findIndex(v=>String(v.variantCode||v.code)===String(item.variantCode));if(idx<0)throw new Error("Không tìm thấy variant "+String(item.variantCode));const beforeQty=Number(variants[idx].qty||0),afterQty=beforeQty+qty,unitCost=Math.max(0,Number(variants[idx].unitCost||0)),batchCode="RET-"+workerEscapeRegex(doc.returnSn).replace(/[^a-zA-Z0-9]/g,"").slice(0,18)+"-"+String(index+1).padStart(2,"0");if(await db.collection("inventorybatches").findOne({batchCode},{session}))throw new Error("Mã lô hàng hoàn đã tồn tại; dừng để tránh nhập trùng.");const bdoc={batchCode,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName:variants[idx].name||item.variantName||"",variantCode:item.variantCode,importDate:new Date(),importQty:qty,remainingQty:qty,reservedQty:0,unitCost,source:"RETURN",sourceConfidence:"high",note:"Phục hồi tồn kho Shopee return "+doc.returnSn,isActive:true,createdAt:new Date(),updatedAt:new Date()},inserted=await db.collection("inventorybatches").insertOne(bdoc,{session});variants[idx].qty=afterQty;product.qty=Number(product.qty||0)+qty;product.updated_at=new Date();await db.collection("products").updateOne({_id:pid},{$set:{variants,qty:product.qty,updated_at:product.updated_at}},{session});const history={type:"import",referenceType:"shopee_return",referenceId:doc._id,referenceCode:doc.returnSn,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName:variants[idx].name||item.variantName||"",variantCode:item.variantCode,batchId:inserted.insertedId,batchCode,unitCost,qty,beforeQty,afterQty,note:"Phục hồi tồn kho từ phiếu hoàn Shopee "+doc.returnSn,createdBy:auth.user._id||null,created_at:new Date()};await db.collection("inventoryhistories").insertOne(history,{session});allocations.push({productId:pid,variantCode:item.variantCode,variantName:history.variantName,batchId:inserted.insertedId,batchCode,qty,unitCost,beforeQty,afterQty});totalQty+=qty;}
   if(totalQty<=0||totalQty!==Number(doc.restockedStockQty))throw new Error("Tổng qty đánh dấu ("+Number(doc.restockedStockQty)+") không khớp từng item ("+totalQty+"). Không thay đổi kho.");await db.collection("shopeestocktransactions").insertOne({idempotencyKey:key,shopId,orderSn:doc.orderSn||"",returnSn:doc.returnSn,kind:"return_import",allocations,totalQty,status:"completed",note:"Phục hồi transaction nhập kho đã đánh dấu",createdBy:auth.user._id||null,createdAt:new Date(),updatedAt:new Date()},{session});outcome={status:"restored",qty:totalQty};});if(outcome.status==="restored"){summary.restored++;summary.restoredQty+=outcome.qty;}else summary.skipped++;summary.details.push({returnSn:candidate.returnSn,orderSn:candidate.orderSn,...outcome});}catch(e){summary.failed++;summary.details.push({returnSn:candidate.returnSn,orderSn:candidate.orderSn,status:"failed",reason:e.message});}finally{await session.endSession();}}
  return json({success:summary.failed===0,message:"Phục hồi return kho hoàn tất; các phiếu có lô/history/transaction được bỏ qua để tránh cộng trùng.",data:summary},summary.failed?207:200,headers);
 }

 if(path==="/api/shopee/chat/review-tasks"&&request.method==="GET"){
  // Migrate legacy Worker task rows into the collection declared by the Mongoose model.
  const legacyTasks = await db.collection("shopeechatreviewtasks").find({ shopId }).limit(500).toArray();
  for (const legacy of legacyTasks) {
    const { _id, ...legacyData } = legacy;
    await db.collection("shopee_chat_review_tasks").updateOne(
      { eventKey: legacy.eventKey },
      { $setOnInsert: { ...legacyData, _id, updatedAt: legacy.updatedAt || legacy.createdAt || new Date() } },
      { upsert: true },
    );
  }
  const since=new Date(Date.now()-3*86400000),[orders,reviews,conversations]=await Promise.all([db.collection("shopeeorders").find({shopId,createTime:{$gte:since},orderStatus:{$nin:["CANCELLED","IN_CANCELLED"]}}).sort({createTime:-1}).limit(100).toArray(),db.collection("shopeereviews").find({shopId,createdAt:{$gte:since}}).sort({createdAt:-1}).limit(100).toArray(),db.collection("shopeechatconversations").find({shopId}).toArray()]),byBuyerId=new Map(conversations.filter(x=>x.buyerId).map(x=>[String(x.buyerId),x])),byBuyerName=new Map(conversations.filter(x=>x.buyerName).map(x=>[String(x.buyerName).toLowerCase(),x]));for(const order of orders){const buyerName=String(order.buyerUsername||"Khách Shopee"),buyerId=String(order.buyerUserId||order.rawData?.buyer_user_id||""),conversation=byBuyerId.get(buyerId)||byBuyerName.get(buyerName.toLowerCase()),eventKey=shopId+":new_order:"+order.orderSn;await db.collection("shopee_chat_review_tasks").updateOne({eventKey},{$setOnInsert:{shopId,eventKey,eventType:"new_order",referenceId:order.orderSn,buyerName,buyerId,conversationId:conversation?.conversationId||"",messageText:"Xin chào, Nhật Khang Bike đã nhận được đơn "+order.orderSn+". Vui lòng kiểm tra thông tin đơn hàng, shop sẽ sắp xếp gửi sớm nhất.",status:"pending",createdAt:new Date()}},{upsert:true});if(String(order.orderStatus).toUpperCase()==="SHIPPED"){const tracking=String(order.rawData?.tracking_number||order.rawData?.package_list?.[0]?.tracking_number||"");if(tracking)await db.collection("shopee_chat_review_tasks").updateOne({eventKey:shopId+":shipped:"+order.orderSn},{$setOnInsert:{shopId,eventKey:shopId+":shipped:"+order.orderSn,eventType:"shipped",referenceId:order.orderSn,buyerName,buyerId,conversationId:conversation?.conversationId||"",messageText:"Đơn "+order.orderSn+" đã gửi đi, mã vận đơn "+tracking+". Khi nhận hàng vui lòng kiểm tra và quay video mở hộp.",status:"pending",createdAt:new Date()}},{upsert:true});}}
  for(const review of reviews){const buyerName=String(review.customerUsername||review.customerName||"Quý khách"),conversation=byBuyerName.get(buyerName.toLowerCase()),commentId=String(review.commentId||review.comment_id||"");if(!commentId)continue;const eventKey=shopId+":review:"+commentId;await db.collection("shopee_chat_review_tasks").updateOne({eventKey},{$setOnInsert:{shopId,eventKey,eventType:"review",referenceId:commentId,buyerName,buyerId:conversation?.buyerId||"",conversationId:conversation?.conversationId||"",messageText:"Cảm ơn quý khách đã đánh giá Nhật Khang Bike. Shop sẽ tiếp tục cải thiện sản phẩm và dịch vụ, mong quý khách ghé thăm shop lần sau.",status:"pending",createdAt:new Date()}},{upsert:true});}
  const tasks=await db.collection("shopee_chat_review_tasks").find({shopId,status:"pending"}).sort({createdAt:-1}).limit(200).toArray();return json({success:true,tasks,total:tasks.length,note:"Nhiệm vụ chỉ tạo nháp để nhân viên kiểm tra, không tự gửi tin nhắn."},200,headers);
 }
 const taskUpdate=path.match(/^\/api\/shopee\/chat\/review-tasks\/([^/]+)$/);if(taskUpdate&&request.method==="PATCH"){if(!ObjectId.isValid(taskUpdate[1]))return json({success:false,message:"ID task không hợp lệ."},400,headers);const status=String(body.status||"").toLowerCase();if(!["pending","sent","dismissed"].includes(status))return json({success:false,message:"status phải pending/sent/dismissed."},400,headers);const r=await db.collection("shopee_chat_review_tasks").findOneAndUpdate({_id:new ObjectId(taskUpdate[1]),shopId},{$set:{status,updatedAt:new Date(),note:String(body.note||"")}},{returnDocument:"after"});return r?json({success:true,task:r},200,headers):json({success:false,message:"Không tìm thấy task thuộc shop."},404,headers);}

 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}


async function handleShopeeOrderReturnReceive(request,env,db,headers,url,client){
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const body=await request.json().catch(()=>({})),match=pathname(url).match(/^\/api\/shopee\/orders\/([^/]+)\/returns\/receive$/);
 const orderSn=decodeURIComponent(match?.[1]||""),shopId=String(body.shopId||url.searchParams.get("shopId")||"").trim(),returnSn=String(body.returnSn||"").trim();
 if(!orderSn||!shopId)return json({success:false,message:"Thiếu orderSn hoặc shopId."},400,headers);
 const orders=db.collection("shopeeorders"),transactions=db.collection("shopeestocktransactions"),order=await orders.findOne({shopId,orderSn});
 if(!order)return json({success:false,message:"Không tìm thấy đơn Shopee."},404,headers);
 if(!order.stockDeducted)return json({success:false,message:"Đơn chưa xuất kho nên không thể tiếp nhận hàng hoàn."},400,headers);
 if(order.returnReceived)return json({success:false,message:"Đơn này đã được tiếp nhận hàng hoàn trước đó."},409,headers);
 if(!["RETURNED","COMPLETED"].includes(String(order.orderStatus||"").toUpperCase()))return json({success:false,message:"Đơn chưa ở trạng thái hoàn hàng hợp lệ."},400,headers);
 const idempotencyKey="shopee-order-return:"+shopId+":"+orderSn+":"+(returnSn||"FULL");
 if(await transactions.findOne({idempotencyKey}))return json({success:true,alreadyProcessed:true,data:{order}},200,headers);
 const exported=await transactions.findOne({idempotencyKey:"shopee-order-export:"+shopId+":"+orderSn});
 if(!exported||!(exported.allocations||[]).length)return json({success:false,message:"Không tìm thấy giao dịch xuất kho FIFO của đơn."},409,headers);
 const session=client.startSession();let result;
 try{await session.withTransaction(async()=>{
  const fresh=await orders.findOne({_id:order._id,shopId},{session});if(!fresh)throw new Error("Không tìm thấy đơn Shopee.");
  if(await transactions.findOne({idempotencyKey},{session}))throw new Error("Phiếu hoàn đã được tiếp nhận.");
  const groups=new Map();for(const a of exported.allocations){const key=String(a.productId)+"_"+String(a.variantCode);if(!groups.has(key))groups.set(key,[]);groups.get(key).push({...a,remainingQty:Number(a.qty||0)});}
  const requested=Array.isArray(body.items)?body.items:[],allocations=[],now=new Date();let totalQty=0;
  for(const item of fresh.items||[]){
   if(item.mappingStatus!=="mapped"||item.allowStockDeduction!==true||!item.productId||!item.variantCode)continue;
   const key=String(item.productId)+"_"+String(item.variantCode),group=groups.get(key)||[],available=group.reduce((sum,a)=>sum+Number(a.remainingQty||0),0);
   const deducted=Math.max(0,Math.ceil(Number(item.quantity||0)*Math.max(1,Number(item.quantityMultiplier||1)))),returned=Math.max(0,Number(item.returnedQty||0)),outstanding=Math.min(available,Math.max(0,deducted-returned));
   const input=requested.find(x=>String(x.itemId||"")===String(item.itemId||"")&&String(x.modelId||"0")===String(item.modelId||"0"));
   const need=input?Math.min(outstanding,Math.max(0,Math.floor(Number(input.quantity)||0))):outstanding;if(need<=0)continue;
   const pid=ObjectId.isValid(String(item.productId))?new ObjectId(String(item.productId)):item.productId,product=await db.collection("products").findOne({_id:pid},{session});if(!product)throw new Error("Không tìm thấy sản phẩm kho.");
   const variants=product.variants||[],vi=variants.findIndex(v=>String(v.variantCode||v.code||v.sku)===String(item.variantCode));if(vi<0)throw new Error("Không tìm thấy biến thể "+String(item.variantCode));
   let remaining=need;
   for(const a of group){if(remaining<=0)break;if(a.remainingQty<=0)continue;const qty=Math.min(remaining,a.remainingQty),batchId=ObjectId.isValid(String(a.batchId))?new ObjectId(String(a.batchId)):a.batchId,batch=await db.collection("inventorybatches").findOne({_id:batchId,productId:pid},{session});if(!batch)throw new Error("Không tìm thấy lô "+String(a.batchCode||a.batchId));
    const beforeBatch=Number(batch.remainingQty||0),beforeVariant=Number(variants[vi].qty||0),unitCost=Number(batch.unitCost||a.unitCost||0);
    await db.collection("inventorybatches").updateOne({_id:batch._id},{$set:{remainingQty:beforeBatch+qty,isActive:true,updatedAt:now}},{session});
    variants[vi].qty=beforeVariant+qty;product.qty=Number(product.qty||0)+qty;
    await db.collection("inventoryhistories").insertOne({type:"import",referenceType:"shopee_return",referenceId:fresh._id,referenceCode:returnSn||orderSn,productId:pid,productTitle:product.title||"",productCode:product.code||"",variantName:item.variantName||"",variantCode:item.variantCode,batchId:batch._id,batchCode:batch.batchCode||a.batchCode||"",unitCost,qty,beforeQty:beforeVariant,afterQty:beforeVariant+qty,note:"Nhập hàng hoàn Shopee "+orderSn+" - "+String(body.note||""),createdBy:auth.user?._id||null,created_at:now},{session});
    allocations.push({productId:pid,variantCode:item.variantCode,variantName:item.variantName||"",batchId:batch._id,batchCode:batch.batchCode||a.batchCode||"",qty,unitCost});a.remainingQty-=qty;remaining-=qty;totalQty+=qty;
   }
   if(remaining>0)throw new Error("Không đủ số lượng lô đã xuất để nhận hàng hoàn.");
   await db.collection("products").updateOne({_id:pid},{$set:{variants,qty:product.qty,updated_at:now}},{session});item.returnedQty=returned+need;
  }
  if(totalQty<=0)throw new Error("Không có số lượng hàng hoàn mới cần tiếp nhận.");
  const allReturned=(fresh.items||[]).filter(x=>x.mappingStatus==="mapped"&&x.allowStockDeduction===true&&x.productId&&x.variantCode).every(x=>Number(x.returnedQty||0)>=Math.ceil(Number(x.quantity||0)*Math.max(1,Number(x.quantityMultiplier||1))));
  fresh.returnedQty=Number(fresh.returnedQty||0)+totalQty;fresh.returnReceived=allReturned;fresh.stockReturnedAt=now;fresh.updatedAt=now;
  await orders.updateOne({_id:fresh._id},{$set:{items:fresh.items,returnedQty:fresh.returnedQty,returnReceived:allReturned,stockReturnedAt:now,updatedAt:now}},{session});
  const inserted=await transactions.insertOne({idempotencyKey,shopId,orderSn,returnSn,kind:"return_import",status:"completed",allocations,totalQty,note:"Nhập hàng hoàn đơn Shopee "+orderSn,createdAt:now,updatedAt:now},{session});
  result={totalQty,transaction:{_id:inserted.insertedId,idempotencyKey,allocations,totalQty},order:fresh};
 });}catch(error){return json({success:false,message:error?.message||String(error)},409,headers);}finally{await session.endSession();}
 return json({success:true,message:"Đã tiếp nhận hàng hoàn và nhập lại đúng các lô FIFO đã xuất.",data:result},200,headers);
}

async function handleShopeeStockActions(request,env,db,headers,url,client){
 const internalCron=Boolean(env.JWT_SECRET)&&request.headers.get("x-worker-internal-cron")===env.JWT_SECRET;const auth=internalCron?{user:null}:await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const path=pathname(url),body=await request.json().catch(()=>({})),m=path.match(/^\/api\/shopee\/(?:orders\/([^/]+)\/stock\/(preview|reserve|deduct|release)|stock\/orders\/([^/]+)\/(reserve|deduct|release))$/);if(!m)return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
 const orderSn=decodeURIComponent(m[1]||m[3]),action=m[2]||m[4],shopId=String(body.shopId||url.searchParams.get("shopId")||"").trim(),orders=db.collection("shopeeorders"),batches=db.collection("inventorybatches"),products=db.collection("products"),transactions=db.collection("shopeestocktransactions");
 const filter={orderSn};if(shopId)filter.shopId=shopId;let order=await orders.findOne(filter);if(!order)return json({success:false,message:"Không tìm thấy đơn Shopee."},404,headers);
 const itemIds=[...new Set((order.items||[]).map(x=>String(x.itemId||"")).filter(Boolean))],latestMappings=itemIds.length?await db.collection("shopeeskumappings").find({shopId:String(order.shopId),itemId:{$in:itemIds},isActive:true}).toArray():[],mappingMap=new Map(latestMappings.map(x=>[String(x.itemId)+"_"+String(x.modelId||"0"),x]));let mappingChanged=false;for(const item of order.items||[]){const mapping=mappingMap.get(String(item.itemId||"")+"_"+String(item.modelId||"0"));if(!mapping)continue;item.productId=mapping.productId||null;item.variantCode=String(mapping.variantCode||"");item.variantName=String(mapping.variantName||"");item.quantityMultiplier=Math.max(1,Number(mapping.quantityMultiplier)||1);item.mappingStatus=item.productId&&item.variantCode?"mapped":"unmapped";item.allowStockDeduction=item.mappingStatus==="mapped"&&mapping.allowStockDeduction===true;mappingChanged=true;}if(mappingChanged)await orders.updateOne({_id:order._id},{$set:{items:order.items,updatedAt:new Date()}});
 const orderStatus=String(order.orderStatus||"").toUpperCase();if(action==="reserve"&&!["READY_TO_SHIP","PROCESSED"].includes(orderStatus))return json({success:false,message:"Chỉ giữ kho khi đơn ở trạng thái READY_TO_SHIP hoặc PROCESSED."},400,headers);if(action==="reserve"&&order.stockDeducted)return json({success:false,message:"Đơn đã xuất kho, không thể giữ lại."},409,headers);if(action==="deduct"&&orderStatus!=="COMPLETED")return json({success:false,message:"Chỉ được xác nhận trừ kho khi đơn Shopee đã COMPLETED."},400,headers);if(action==="release"&&orderStatus!=="CANCELLED")return json({success:false,message:"Chỉ giải phóng tồn kho khi đơn Shopee đã bị hủy."},400,headers);if(action==="release"&&order.stockDeducted)return json({success:false,message:"Đơn đã trừ kho, không thể giải phóng như đơn chưa xuất."},409,headers);
 if(action==="preview"){const items=[],errors=[];for(const item of order.items||[]){if(item.mappingStatus!=="mapped"||item.allowStockDeduction!==true||!item.productId||!item.variantCode){errors.push({itemName:item.itemName,message:"Chưa ánh xạ hoặc chưa được phép trừ kho"});continue;}const required=Math.ceil(Number(item.quantity||0)*Math.max(1,Number(item.quantityMultiplier||1))),pid=ObjectId.isValid(String(item.productId))?new ObjectId(String(item.productId)):item.productId,rows=await batches.find({productId:pid,variantCode:String(item.variantCode),isActive:true,remainingQty:{$gt:0}}).sort({importDate:1,createdAt:1,_id:1}).toArray();const available=rows.reduce((s,b)=>s+Math.max(0,Number(b.remainingQty||0)-Number(b.reservedQty||0)),0);items.push({itemName:item.itemName,variantCode:item.variantCode,requiredQty:required,availableQty:available,canDeduct:available>=required});if(available<required)errors.push({itemName:item.itemName,variantCode:item.variantCode,message:"Thiếu tồn kho",requiredQty:required,availableQty:available});}return json({success:true,data:{orderSn,shopId:order.shopId,canDeduct:!errors.length,items,errors}},200,headers);}
 if(action==="reserve"&&order.stockReserved)return json({success:true,data:order,message:"Đơn đã giữ kho."},200,headers);if(action==="deduct"&&order.stockDeducted)return json({success:true,data:order,message:"Đơn đã xuất kho."},200,headers);if(action==="release"&&!order.stockReserved)return json({success:true,data:order,message:"Đơn chưa giữ kho."},200,headers);
 const session=client.startSession();let updated;
 try{await session.withTransaction(async()=>{const fresh=await orders.findOne({_id:order._id},{session});let allocations=fresh.reservedBatchAllocations||[];
  if(action==="reserve"||action==="deduct"&&!fresh.stockReserved){allocations=[];for(const item of fresh.items||[]){if(item.mappingStatus!=="mapped"||item.allowStockDeduction!==true||!item.productId||!item.variantCode)throw new Error("Đơn có SKU chưa ánh xạ hoặc không được phép trừ kho: "+String(item.itemName||""));const required=Math.max(0,Math.ceil(Number(item.quantity||0)*Math.max(1,Number(item.quantityMultiplier||1)))-Number(item.deductedQty||0));if(!required)continue;const pid=ObjectId.isValid(String(item.productId))?new ObjectId(String(item.productId)):item.productId,rows=await batches.find({productId:pid,variantCode:String(item.variantCode),isActive:true,remainingQty:{$gt:0}}).sort({importDate:1,createdAt:1,_id:1}).session(session).toArray();let need=required,alloc=[];for(const b of rows){const free=Math.max(0,Number(b.remainingQty||0)-Number(b.reservedQty||0)),qty=Math.min(need,free);if(qty<=0)continue;alloc.push({batchId:b._id,batchCode:String(b.batchCode||""),productId:pid,variantCode:String(item.variantCode),variantName:String(item.variantName||""),qty,unitCost:Number(b.unitCost||0)});need-=qty;if(!need)break;}if(need)throw new Error("Không đủ FIFO tồn kho cho "+String(item.itemName||"")+"; thiếu "+need);allocations.push({productId:pid,variantCode:String(item.variantCode),itemId:String(item.itemId||""),modelId:String(item.modelId||"0"),qty:required,batches:alloc});}
   for(const a of allocations)for(const b of a.batches){const r=await batches.updateOne({_id:b.batchId,remainingQty:{$gte:b.qty}},{$inc:{reservedQty:b.qty},$set:{updatedAt:new Date()}},{session});if(!r.matchedCount)throw new Error("Lô FIFO vừa thay đổi, tải lại và thử lần nữa.");}
   for(const a of allocations){const p=await products.findOne({_id:a.productId},{session});if(!p)throw new Error("Không tìm thấy sản phẩm kho.");const vs=p.variants||[],i=vs.findIndex(v=>String(v.variantCode)===a.variantCode);if(i<0)throw new Error("Không tìm thấy biến thể "+a.variantCode);vs[i].reservedQty=Number(vs[i].reservedQty||0)+a.qty;await products.updateOne({_id:p._id},{$set:{variants:vs,reservedQty:Number(p.reservedQty||0)+a.qty,updated_at:new Date()}},{session});}
   fresh.stockReserved=true;fresh.stockReservedAt=new Date();fresh.reservedBatchAllocations=allocations;await transactions.insertOne({idempotencyKey:"shopee-order-reserve:"+fresh.shopId+":"+orderSn,shopId:fresh.shopId,orderSn,kind:"order_reserve",status:"completed",allocations:allocations.flatMap(a=>a.batches),totalQty:allocations.reduce((s,a)=>s+a.qty,0),createdAt:new Date(),note:"Shopee order FIFO reservation"},{session});
  }
  if(action==="deduct"){for(const a of allocations)for(const b of a.batches){const r=await batches.updateOne({_id:b.batchId,remainingQty:{$gte:b.qty},reservedQty:{$gte:b.qty}},{$inc:{remainingQty:-b.qty,reservedQty:-b.qty},$set:{updatedAt:new Date()}},{session});if(!r.matchedCount)throw new Error("Lô tồn/reservation không còn đủ.");await db.collection("inventoryhistories").insertOne({productId:a.productId,variantCode:a.variantCode,variantName:a.variantName,batchId:b.batchId,batchCode:b.batchCode,type:"order",referenceType:"shopee_order",referenceId:String(fresh._id),referenceCode:orderSn,qty:-b.qty,note:"Shopee order FIFO export",created_at:new Date()},{session});}
   for(const a of allocations){const p=await products.findOne({_id:a.productId},{session}),vs=p.variants||[],i=vs.findIndex(v=>String(v.variantCode)===a.variantCode);if(i<0)throw new Error("Variant kho không tồn tại.");vs[i].qty=Math.max(0,Number(vs[i].qty||0)-a.qty);vs[i].reservedQty=Math.max(0,Number(vs[i].reservedQty||0)-a.qty);await products.updateOne({_id:p._id},{$set:{variants:vs,qty:Math.max(0,Number(p.qty||0)-a.qty),reservedQty:Math.max(0,Number(p.reservedQty||0)-a.qty),updated_at:new Date()}},{session});}
   for(const allocation of allocations){const item=(fresh.items||[]).find(x=>String(x.itemId||"")===String(allocation.itemId||"")&&String(x.modelId||"0")===String(allocation.modelId||"0"));if(item)item.deductedQty=Number(item.deductedQty||0)+Number(allocation.qty||0);}fresh.stockDeducted=true;fresh.stockDeductedAt=new Date();fresh.stockReserved=false;fresh.stockStatus="deducted";fresh.batchAllocations=allocations;fresh.reservedBatchAllocations=[];await transactions.insertOne({idempotencyKey:"shopee-order-export:"+fresh.shopId+":"+orderSn,shopId:fresh.shopId,orderSn,kind:"order_export",status:"completed",allocations:allocations.flatMap(a=>a.batches),totalQty:allocations.reduce((s,a)=>s+a.qty,0),createdAt:new Date(),note:"Shopee order FIFO export"},{session});
  }
  if(action==="release"){for(const a of allocations)for(const b of a.batches){const r=await batches.updateOne({_id:b.batchId,reservedQty:{$gte:b.qty}},{$inc:{reservedQty:-b.qty},$set:{updatedAt:new Date()}},{session});if(!r.matchedCount)throw new Error("Reservation FIFO không còn khớp.");}for(const a of allocations){const p=await products.findOne({_id:a.productId},{session});if(!p)continue;const vs=p.variants||[],i=vs.findIndex(v=>String(v.variantCode)===a.variantCode);if(i>=0)vs[i].reservedQty=Math.max(0,Number(vs[i].reservedQty||0)-a.qty);await products.updateOne({_id:p._id},{$set:{variants:vs,reservedQty:Math.max(0,Number(p.reservedQty||0)-a.qty),updated_at:new Date()}},{session});}fresh.stockReserved=false;fresh.stockReleasedAt=new Date();fresh.stockStatus="released";fresh.reservedBatchAllocations=[];await transactions.insertOne({idempotencyKey:"shopee-order-release:"+fresh.shopId+":"+orderSn,shopId:fresh.shopId,orderSn,kind:"order_release",status:"completed",allocations:allocations.flatMap(a=>a.batches),totalQty:allocations.reduce((s,a)=>s+a.qty,0),createdAt:new Date(),note:"Shopee order reservation release"},{session});}
  fresh.updatedAt=new Date();const orderSet={...fresh};delete orderSet._id;await orders.updateOne({_id:fresh._id},{$set:orderSet},{session});updated=fresh;
 });}catch(e){return json({success:false,message:e.message},409,headers);}finally{await session.endSession();}
 return json({success:true,message:action==="reserve"?"Đã giữ kho FIFO.":action==="deduct"?"Đã xuất kho FIFO.":"Đã giải phóng tồn giữ.",data:updated},200,headers);
}

async function handleShopeeReadManagement(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));
  if(auth.error)return auth.error;
  const path=pathname(url),q=url.searchParams;
  const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20));
  const pageResult=async(collection,filter,sort,projection)=>{
    const [data,total]=await Promise.all([
      collection.find(filter).sort(sort).skip((page-1)*limit).limit(limit).project(projection||{}).toArray(),
      collection.countDocuments(filter)
    ]);
    return {success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}};
  };
  if(path==="/api/shopee/shops"&&request.method==="GET") {
    const data=await db.collection("shopeeshops").find({}).project({shopId:1,status:1,lastConnectedAt:1,lastRefreshedAt:1,createdAt:1,updatedAt:1}).sort({createdAt:-1}).toArray();
    return json({success:true,data,total:data.length},200,headers);
  }
  if(path==="/api/shopee/management/sku-mappings"&&request.method==="GET") {
    const filter={},shopId=q.get("shopId"),status=q.get("status"),keyword=q.get("keyword");
    if(shopId)filter.shopId=String(shopId);
    if(status==="active")filter.isActive=true;else if(status==="disabled")filter.isActive=false;
    if(keyword){const rx={$regex:workerEscapeRegex(keyword),$options:"i"};filter.$or=[{itemName:rx},{modelName:rx},{itemSku:rx},{variationSku:rx},{variantCode:rx},{variantName:rx}];}
    const mappings=await db.collection("shopeeskumappings").find(filter).sort({updatedAt:-1}).toArray();
    const ids=mappings.map(x=>x.productId).filter(x=>x&&ObjectId.isValid(String(x))).map(x=>new ObjectId(String(x)));
    const products=ids.length?await db.collection("products").find({_id:{$in:ids}},{projection:{title:1,thumbnail:1,variants:1}}).toArray():[];
    const productMap=new Map(products.map(p=>[String(p._id),p]));
    const data=mappings.map(m=>({...m,productId:productMap.get(String(m.productId))||null}));
    return json({success:true,data,total:data.length},200,headers);
  }
  if(path==="/api/shopee/management/orders"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
    const filter={shopId};
    if(q.get("orderSn"))filter.orderSn={$regex:workerEscapeRegex(q.get("orderSn").trim()),$options:"i"};
    if(q.get("stockStatus"))filter.stockStatus=q.get("stockStatus");
    if(q.get("orderStatus"))filter.orderStatus=q.get("orderStatus");
    return json(await pageResult(db.collection("shopeeorders"),filter,{createTime:-1}),200,headers);
  }
  const savedOrder=path.match(/^\/api\/shopee\/management\/orders\/([^/]+)$/);
  if(savedOrder&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
    const order=await db.collection("shopeeorders").findOne({shopId,orderSn:decodeURIComponent(savedOrder[1])});
    if(!order)return json({success:false,message:"Không tìm thấy đơn hàng"},404,headers);
    return json({success:true,data:order},200,headers);
  }
  if(path==="/api/shopee/management/returns"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
    const filter={shopId};
    if(q.get("returnSn"))filter.returnSn={$regex:workerEscapeRegex(q.get("returnSn").trim()),$options:"i"};
    if(q.get("orderSn"))filter.orderSn=String(q.get("orderSn"));
    if(q.get("warehouseStatus"))filter.warehouseStatus=q.get("warehouseStatus");
    return json(await pageResult(db.collection("shopeereturns"),filter,{updatedAt:-1}),200,headers);
  }
  const savedReturn=path.match(/^\/api\/shopee\/management\/returns\/([^/]+)$/);
  if(savedReturn&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
    const doc=await db.collection("shopeereturns").findOne({shopId,returnSn:decodeURIComponent(savedReturn[1])});
    if(!doc)return json({success:false,message:"Không tìm thấy yêu cầu trả hàng"},404,headers);
    return json({success:true,data:doc},200,headers);
  }
  if(path==="/api/shopee/reviews/templates"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId."},400,headers);
    const data=await db.collection("shopeereviewtemplates").find({shopId}).sort({rating:-1,isDefault:-1,createdAt:-1}).toArray();
    return json({success:true,data},200,headers);
  }
  if(path==="/api/shopee/reviews/auto-reply/status"&&request.method==="GET") {
    const collection=db.collection("shopeeautoreviewsettings");
    let setting=await collection.findOne({_id:"global"});
    if(!setting) {
      const created={_id:"global",enabled:env.SHOPEE_AUTO_REVIEW_ENABLED==="true",intervalMinutes:Math.max(1,Number(env.SHOPEE_AUTO_REVIEW_INTERVAL_MINUTES||15)),maxRepliesPerRun:Math.max(1,Number(env.SHOPEE_AUTO_REVIEW_MAX_PER_RUN||10)),delayBetweenRepliesMs:Math.max(1000,Number(env.SHOPEE_AUTO_REVIEW_DELAY_MS||3000)),isRunning:false,lockToken:"",lockedAt:null,lastStatus:"idle",lastError:"",lastStats:{total:0,replied:0,failed:0,skipped:0}};
      await collection.updateOne({_id:"global"},{$setOnInsert:created},{upsert:true});setting=await collection.findOne({_id:"global"});
    }
    const lockedAt=setting.lockedAt?new Date(setting.lockedAt).getTime():0,lockAgeMs=lockedAt?Math.max(0,Date.now()-lockedAt):0,hasLock=Boolean(setting.lockToken),lockExpired=hasLock&&(!lockedAt||lockAgeMs>10*60*1000);
    return json({success:true,data:{...setting,isRunning:hasLock&&!lockExpired,lockExpired,lockAgeMs,serverTime:new Date()}},200,headers);
  }
  if(path==="/api/shopee/reviews/reply-logs/statistics"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn gian hàng Shopee."},400,headers);
    const results=await db.collection("shopeereviewreplylogs").aggregate([{$match:{shopId}},{$group:{_id:"$status",count:{$sum:1}}}]).toArray();
    const counts={processing:0,sent:0,failed:0};for(const row of results)counts[row._id]=row.count;
    return json({success:true,data:{total:counts.processing+counts.sent+counts.failed,sent:counts.sent,processing:counts.processing,failed:counts.failed}},200,headers);
  }
  if(path==="/api/shopee/reviews/reply-logs"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn gian hàng Shopee."},400,headers);
    const filter={shopId},status=String(q.get("status")||"").trim();if(["processing","sent","failed"].includes(status))filter.status=status;
    return json(await pageResult(db.collection("shopeereviewreplylogs"),filter,{createdAt:-1}),200,headers);
  }
  const reviewDetail=path.match(/^\/api\/shopee\/reviews\/reply-logs\/([^/]+)$/);
  if(reviewDetail&&request.method==="GET") {
    const shopId=String(q.get("shopId")||"").trim(),commentId=decodeURIComponent(reviewDetail[1]);
    if(!shopId||!commentId)return json({success:false,message:"Thiếu shopId hoặc commentId."},400,headers);
    const item=await db.collection("shopeereviewreplylogs").findOne({shopId,commentId});
    if(!item)return json({success:false,message:"Không tìm thấy lịch sử trả lời."},404,headers);
    return json({success:true,data:item},200,headers);
  }
  if(path==="/api/shopee/sync-runs/status"&&request.method==="GET") {
    const [running,latest]=await Promise.all([
      db.collection("shopeeordersyncruns").find({status:"running"}).project({shopResults:0}).sort({startedAt:-1}).limit(1).next(),
      db.collection("shopeeordersyncruns").find({status:{$ne:"running"}}).project({orders:0,shopResults:0}).sort({startedAt:-1}).limit(1).next()
    ]);
    return json({success:true,intervalMinutes:5,timezone:"Asia/Ho_Chi_Minh",backgroundJobsEnabled:/^(1|true|yes|on)$/i.test(String(env.ENABLE_BACKGROUND_JOBS||"").trim()),running,latest},200,headers);
  }
  if(path==="/api/shopee/sync-runs/history"&&request.method==="GET") {
    const historyLimit=Math.min(50,Math.max(1,Number(q.get("limit"))||20));
    const runs=await db.collection("shopeeordersyncruns").find({}).project({orders:0}).sort({startedAt:-1}).limit(historyLimit).toArray();
    return json({success:true,runs},200,headers);
  }
  const syncRun=path.match(/^\/api\/shopee\/sync-runs\/([^/]+)$/);
  if(syncRun&&request.method==="GET") {
    if(!ObjectId.isValid(syncRun[1]))return json({success:false,message:"Không tìm thấy lần đồng bộ."},404,headers);
    const run=await db.collection("shopeeordersyncruns").findOne({_id:new ObjectId(syncRun[1])});
    if(!run)return json({success:false,message:"Không tìm thấy lần đồng bộ."},404,headers);
    return json({success:true,run},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function handleShopeeStockRead(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const path=pathname(url),q=url.searchParams;
  const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||30)),skip=(page-1)*limit;
  const orders=db.collection("shopeeorders"),transactions=db.collection("shopeestocktransactions");
  if(path==="/api/shopee/stock/summary") {
    const filter={},tf={};if(q.get("shopId")){filter.shopId=String(q.get("shopId")).trim();tf.shopId=filter.shopId;}
    const [total,ready,deducted,partial,pending,unmapped,blocked,cancelled,totalTransactions]=await Promise.all([
      orders.countDocuments(filter),orders.countDocuments({...filter,stockStatus:"ready"}),orders.countDocuments({...filter,stockStatus:"deducted"}),
      orders.countDocuments({...filter,stockStatus:"partially_deducted"}),orders.countDocuments({...filter,stockStatus:"pending"}),
      orders.countDocuments({...filter,stockStatus:"unmapped"}),orders.countDocuments({...filter,stockStatus:"blocked"}),
      orders.countDocuments({...filter,orderStatus:"CANCELLED"}),transactions.countDocuments(tf)
    ]);
    return json({success:true,data:{totalOrders:total,readyOrders:ready,deductedOrders:deducted,partiallyDeductedOrders:partial,pendingOrders:pending,unmappedOrders:unmapped,blockedOrders:blocked,cancelledOrders:cancelled,totalTransactions}},200,headers);
  }
  if(path==="/api/shopee/stock/pending-orders") {
    const filter={orderStatus:{$nin:["CANCELLED","IN_CANCEL"]},stockStatus:{$ne:"deducted"}};
    if(q.get("shopId"))filter.shopId=String(q.get("shopId")).trim();
    if(q.get("orderStatus"))filter.orderStatus=String(q.get("orderStatus")).trim().toUpperCase();
    if(q.get("stockStatus"))filter.stockStatus=String(q.get("stockStatus")).trim();
    const search=String(q.get("search")||q.get("keyword")||"").trim();
    if(search){const rx={$regex:workerEscapeRegex(search),$options:"i"};filter.$and=[{$or:[{orderSn:rx},{buyerUsername:rx},{recipientName:rx},{customerName:rx}]}];}
    const [data,total]=await Promise.all([orders.find(filter).sort({updateTime:-1,createdAt:-1}).skip(skip).limit(limit).toArray(),orders.countDocuments(filter)]);
    return json({success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}},200,headers);
  }
  const stockOrder=path.match(/^\/api\/shopee\/stock\/orders\/([^/]+)$/);
  const orderStockDetail=path.match(/^\/api\/shopee\/orders\/([^/]+)\/stock$/);
  const stockHistory=path.match(/^\/api\/shopee\/orders\/([^/]+)\/stock\/history$/);
  if(stockOrder||orderStockDetail||stockHistory) {
    const orderSn=decodeURIComponent((stockOrder||orderStockDetail||stockHistory)[1]),shopId=String(q.get("shopId")||"").trim(),filter={orderSn};
    if(shopId)filter.shopId=shopId;
    const order=await orders.findOne(filter);
    if(!order)return json({success:false,message:"Không tìm thấy đơn Shopee."},404,headers);
    const rows=await transactions.find({shopId:order.shopId,orderSn:order.orderSn}).sort({createdAt:1,_id:1}).toArray();
    if(stockHistory)return json({success:true,data:{orderSn:order.orderSn,shopId:order.shopId,orderStatus:order.orderStatus,stockStatus:order.stockStatus||"pending",stockDeducted:Boolean(order.stockDeducted),returnedQty:Number(order.returnedQty)||0,returnReceived:Boolean(order.returnReceived),deductedAt:order.stockDeductedAt||null,transactions:rows}},200,headers);
    return json({success:true,data:{order,stock:{stockStatus:order.stockStatus||"pending",stockDeducted:Boolean(order.stockDeducted),returnReceived:Boolean(order.returnReceived),reservedAt:order.stockReservedAt||null,deductedAt:order.stockDeductedAt||null,releasedAt:order.stockReleasedAt||null,returnedAt:order.stockReturnedAt||null,returnedQty:Number(order.returnedQty)||0},transactions:rows}},200,headers);
  }
  if(path==="/api/shopee/stock/transactions") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
    const filter={shopId};
    if(q.get("orderSn"))filter.orderSn={$regex:workerEscapeRegex(q.get("orderSn").trim()),$options:"i"};
    if(q.get("kind"))filter.kind=String(q.get("kind")).trim();
    if(q.get("status"))filter.status=String(q.get("status")).trim();
    if(q.get("from")||q.get("to")) {
      filter.createdAt={};
      if(q.get("from")){const d=new Date(q.get("from"));if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày bắt đầu không hợp lệ."},400,headers);filter.createdAt.$gte=d;}
      if(q.get("to")){const d=new Date(q.get("to"));if(Number.isNaN(d.getTime()))return json({success:false,message:"Ngày kết thúc không hợp lệ."},400,headers);if(/^\d{4}-\d{2}-\d{2}$/.test(q.get("to")))d.setHours(23,59,59,999);filter.createdAt.$lte=d;}
    }
    const pageLimit=Math.min(100,Math.max(1,Number(q.get("limit"))||50)),currentPage=Math.max(1,Number(q.get("page"))||1);
    const [tx,total,summary]=await Promise.all([transactions.find(filter).sort({createdAt:-1,_id:-1}).skip((currentPage-1)*pageLimit).limit(pageLimit).toArray(),transactions.countDocuments(filter),transactions.aggregate([{$match:filter},{$group:{_id:"$kind",count:{$sum:1},totalQty:{$sum:{$ifNull:["$totalQty",0]}}}}]).toArray()]);
    const orderSns=[...new Set(tx.map(t=>String(t.orderSn||"").trim()).filter(Boolean))];
    const savedOrders=orderSns.length?await orders.find({shopId,orderSn:{$in:orderSns}}).toArray():[];
    const orderMap=new Map(savedOrders.map(o=>[String(o.shopId)+"_"+String(o.orderSn),o]));
    const productIds=new Set();
    for(const o of savedOrders)for(const item of o.items||[])if(item.productId)productIds.add(String(item.productId));
    for(const t of tx)for(const a of t.allocations||[])if(a.productId)productIds.add(String(a.productId));
    const ids=[...productIds].filter(ObjectId.isValid).map(x=>new ObjectId(x));
    const products=ids.length?await db.collection("products").find({_id:{$in:ids}},{projection:{title:1,code:1}}).toArray():[];
    const productMap=new Map(products.map(p=>[String(p._id),p]));
    const enriched=tx.map(t=>{
      const order=orderMap.get(String(t.shopId||shopId)+"_"+String(t.orderSn||""));
      const orderInfo=order?{shopId:order.shopId,orderSn:order.orderSn,orderStatus:order.orderStatus||"",buyerUsername:order.buyerUsername||"",recipientName:order.recipientName||"",recipientPhone:order.recipientPhone||"",recipientAddress:order.recipientAddress||"",paymentMethod:order.paymentMethod||"",totalAmount:Number(order.totalAmount)||0,shippingCarrier:order.shippingCarrier||"",createTime:order.createTime||null,updateTime:order.updateTime||null,stockStatus:order.stockStatus||"pending",stockDeducted:Boolean(order.stockDeducted),stockReservedAt:order.stockReservedAt||null,stockDeductedAt:order.stockDeductedAt||null,stockReleasedAt:order.stockReleasedAt||null,stockReturnedAt:order.stockReturnedAt||null,returnedQty:Number(order.returnedQty)||0,returnReceived:Boolean(order.returnReceived),items:(order.items||[]).map(i=>{const p=productMap.get(String(i.productId||""));return {itemName:i.itemName||"",modelName:i.modelName||"",itemSku:i.itemSku||"",variationSku:i.variationSku||"",productId:i.productId||null,productTitle:p?.title||"",productCode:p?.code||"",variantCode:i.variantCode||"",variantName:i.variantName||"",mappingStatus:i.mappingStatus||"unmapped",allowStockDeduction:i.allowStockDeduction===true,quantity:Number(i.quantity)||0,quantityMultiplier:Number(i.quantityMultiplier)||1,unitPrice:Number(i.unitPrice)||0,totalPrice:Number(i.totalPrice)||0,reservedQty:Number(i.reservedQty)||0,deductedQty:Number(i.deductedQty)||0,returnedQty:Number(i.returnedQty)||0};})}:null;
      const allocations=(t.allocations||[]).map(a=>{const p=productMap.get(String(a.productId||""));return {...a,productTitle:p?.title||"",productCode:p?.code||""};});
      return {...t,allocations,orderInfo};
    });
    const summaryByKind={};for(const row of summary)summaryByKind[row._id||"unknown"]={count:row.count,totalQty:row.totalQty};
    return json({success:true,message:"Lấy lịch sử giao dịch kho Shopee thành công.",transactions:enriched,pagination:{page:currentPage,limit:pageLimit,total,totalPages:Math.ceil(total/pageLimit),hasNextPage:currentPage*pageLimit<total,hasPrevPage:currentPage>1},summary:summaryByKind},200,headers);
  }
  if(path==="/api/shopee/auto-stock/orders") {
    const filter={orderStatus:"COMPLETED"},autoStockPageLimit=Math.min(500,Math.max(1,Number(q.get("limit"))||100)),currentPage=Math.max(1,Number(q.get("page"))||1);
    const [rows,total]=await Promise.all([orders.find(filter).sort({createTime:-1,_id:-1}).skip((currentPage-1)*autoStockPageLimit).limit(autoStockPageLimit).toArray(),orders.countDocuments(filter)]);
    const data=rows.map(o=>({...{_id:o._id,shopId:o.shopId,orderSn:o.orderSn,orderStatus:o.orderStatus,status:o.orderStatus,stockStatus:o.stockStatus,stockDeducted:o.stockDeducted,shopName:o.shopName||"",createdAt:o.createTime||o.createdAt,updatedAt:o.updateTime||o.updatedAt,itemCount:o.items?.length||0,totalQty:(o.items||[]).reduce((s,i)=>s+Number(i.quantity||0),0),deductedQty:(o.items||[]).reduce((s,i)=>s+Number(i.deductedQty||0),0),items:o.items||[]}}));
    return json({success:true,orders:data,pagination:{page:currentPage,limit:autoStockPageLimit,total,totalPages:Math.ceil(total/autoStockPageLimit)}},200,headers);
  }
  if(path==="/api/shopee/auto-stock/history") {
    const historyLimit=Math.min(200,Math.max(1,Number(q.get("limit"))||50));
    const history=await db.collection("shopeeautostockjoblogs").find({}).sort({startedAt:-1}).limit(historyLimit).toArray();
    const formatted=history.map(job=>({...job,results:(Array.isArray(job.results)?job.results:[]).map(item=>({...item,shopId:item.shopId||"",orderSn:item.orderSn||"",status:item.status||"unknown",stockStatus:item.stockStatus||"pending",message:item.message||"",processedAt:item.processedAt||null})),resultCount:(job.results||[]).length}));
    return json({success:true,total:formatted.length,history:formatted},200,headers);
  }
  if(path==="/api/shopee/auto-stock/settings") {
    const collection=db.collection("shopeeautostocksettings");
    let settings=await collection.findOne({_id:"SHOPEE_AUTO_STOCK"});
    if(!settings){const created={_id:"SHOPEE_AUTO_STOCK",enabled:false,intervalMinutes:5,batchSize:100,lastRunAt:null};await collection.updateOne({_id:"SHOPEE_AUTO_STOCK"},{$setOnInsert:created},{upsert:true});settings=await collection.findOne({_id:"SHOPEE_AUTO_STOCK"});}
    return json({success:true,settings},200,headers);
  }
  if(path==="/api/shopee/rawdata-backfill/status") {
    const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId."},400,headers);
    const progress=await db.collection("shopeerawdatabackfills").findOne({shopId});
    return json({success:true,progress:progress||null},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function enrichShopeeOrdersWithCost(orders,db) {
  if(!orders.length)return orders;
  const orderSns=orders.map(o=>String(o.orderSn||"")).filter(Boolean),shopIds=[...new Set(orders.map(o=>String(o.shopId||"")))];
  const productIds=[...new Set(orders.flatMap(o=>(o.items||[]).map(i=>String(i.productId||""))).filter(ObjectId.isValid))].map(x=>new ObjectId(x));
  const [tx,products]=await Promise.all([
    db.collection("shopeestocktransactions").find({shopId:{$in:shopIds},orderSn:{$in:orderSns},kind:{$in:["order_export","return_import"]},status:"completed"}).toArray(),
    productIds.length?db.collection("products").find({_id:{$in:productIds}},{projection:{_id:1,title:1,code:1,variants:1}}).toArray():[]
  ]);
  const productMap=new Map(products.map(p=>[String(p._id),p])),txMap=new Map();
  for(const row of tx){const key=String(row.shopId)+":"+String(row.orderSn);if(!txMap.has(key))txMap.set(key,[]);txMap.get(key).push(row);}
  return orders.map(order=>{
    const orderTx=txMap.get(String(order.shopId)+":"+String(order.orderSn))||[];
    const items=(order.items||[]).map(item=>{
      const productId=String(item.productId||""),variantCode=String(item.variantCode||"").trim(),product=productMap.get(productId);
      const variant=(product?.variants||[]).find(v=>String(v.variantCode||"").trim()===variantCode);
      const requiredQty=Math.ceil(Math.max(0,Number(item.quantity)||0)*Math.max(1,Number(item.quantityMultiplier)||1));
      let fifoCost=0,fifoQty=0,returnedCost=0,returnedQty=0;
      for(const t of orderTx)for(const a of t.allocations||[])if(String(a.productId||"")===productId&&String(a.variantCode||"").trim()===variantCode){
        const qty=Math.max(0,Number(a.qty)||0),amount=qty*Math.max(0,Number(a.unitCost)||0);
        if(t.kind==="order_export"){fifoQty+=qty;fifoCost+=amount;}else if(t.kind==="return_import"){returnedQty+=qty;returnedCost+=amount;}
      }
      const netFifoQty=Math.max(0,fifoQty-returnedQty),netFifoCost=Math.max(0,fifoCost-returnedCost),fallbackUnitCost=Math.max(0,Number(variant?.unitCost)||0);
      const missingQty=Math.max(0,requiredQty-netFifoQty),estimatedCost=missingQty*fallbackUnitCost,totalCostCny=netFifoCost+estimatedCost,unitCostCny=requiredQty>0?totalCostCny/requiredQty:0;
      let costSource="missing";
      if(netFifoQty>=requiredQty&&requiredQty>0)costSource="FIFO";
      else if(netFifoQty>0&&fallbackUnitCost>0)costSource="FIFO + unitCost ước tính";
      else if(netFifoQty>0)costSource="FIFO (thiếu dữ liệu hoàn)";
      else if(fallbackUnitCost>0)costSource="unitCost ước tính";
      return {...item,productTitle:product?.title||"",productCode:product?.code||"",requiredQty,unitCostCny,totalCostCny,fifoCostCny:netFifoCost,fifoQty:netFifoQty,costSource,hasCost:totalCostCny>0};
    });
    return {...order,items,totalCostCny:items.reduce((s,i)=>s+(Number(i.totalCostCny)||0),0),hasCostData:items.length>0&&items.every(i=>i.hasCost)};
  });
}
async function handleShopeeOrderReads(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const path=pathname(url),q=url.searchParams,orders=db.collection("shopeeorders");
  if(path==="/api/shopee/orders") {
    const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={};
    if(q.get("shopId"))filter.shopId=String(q.get("shopId")).trim();
    if(q.get("orderStatus")&&q.get("orderStatus")!=="all")filter.orderStatus=String(q.get("orderStatus")).trim().toUpperCase();
    if(q.get("stockStatus")&&q.get("stockStatus")!=="all")filter.stockStatus=String(q.get("stockStatus"));
    const fromTime=Number(q.get("from"))||0,toTime=Number(q.get("to"))||0;
    if(fromTime>0||toTime>0){filter.createTime={};if(fromTime>0)filter.createTime.$gte=new Date(fromTime);if(toTime>0)filter.createTime.$lte=new Date(toTime);}
    const keyword=String(q.get("search")||"").trim();
    if(keyword){const rx={$regex:workerEscapeRegex(keyword),$options:"i"};filter.$or=[{orderSn:rx},{buyerUsername:rx},{buyerUserId:rx},{recipientName:rx},{recipientPhone:rx},{recipientAddress:rx},{shippingCarrier:rx},{"items.itemName":rx},{"items.itemSku":rx},{"items.variationSku":rx},{"items.variantCode":rx}];}
    const [rows,total]=await Promise.all([orders.find(filter).sort({createTime:-1,_id:-1}).skip((page-1)*limit).limit(limit).toArray(),orders.countDocuments(filter)]);
    const enriched=await enrichShopeeOrdersWithCost(rows,db),totalPages=Math.max(Math.ceil(total/limit),1);
    return json({success:true,orders:enriched,pagination:{total,page,limit,totalPages,hasMore:page<totalPages}},200,headers);
  }
  const detail=path.match(/^\/api\/shopee\/orders\/([^/]+)$/);
  if(detail&&request.method==="GET") {
    const orderSn=decodeURIComponent(detail[1]),filter={orderSn};if(q.get("shopId"))filter.shopId=String(q.get("shopId")).trim();
    const order=await orders.findOne(filter);if(!order)return json({success:false,message:"Không tìm thấy đơn Shopee"},404,headers);
    const [enriched]=await enrichShopeeOrdersWithCost([order],db);
    return json({success:true,order:enriched||order},200,headers);
  }
  if(path==="/api/shopee/sync/status") {
    const shops=await db.collection("shopeeshops").find({status:"connected"}).project({shopId:1,shopName:1,shop_name:1,status:1}).toArray();
    const shopIds=shops.map(s=>String(s.shopId));
    const [totalOrders,orderStatusStats,stockStatusStats,latestOrder,shopStats]=await Promise.all([
      orders.countDocuments({shopId:{$in:shopIds}}),
      orders.aggregate([{$match:{shopId:{$in:shopIds}}},{$group:{_id:"$orderStatus",count:{$sum:1}}}]).toArray(),
      orders.aggregate([{$match:{shopId:{$in:shopIds}}},{$group:{_id:"$stockStatus",count:{$sum:1}}}]).toArray(),
      orders.find({shopId:{$in:shopIds}}).sort({lastSyncedAt:-1}).project({shopId:1,orderSn:1,lastSyncedAt:1}).limit(1).next(),
      orders.aggregate([{$match:{shopId:{$in:shopIds}}},{$group:{_id:"$shopId",totalOrders:{$sum:1},lastSyncedAt:{$max:"$lastSyncedAt"}}}]).toArray()
    ]);
    const statsMap=new Map(shopStats.map(s=>[String(s._id),s]));
    const shopResults=shops.map(shop=>{const stats=statsMap.get(String(shop.shopId));return {shopId:String(shop.shopId),shopName:shop.shopName||shop.shop_name||"",status:shop.status,totalOrders:stats?.totalOrders||0,lastSyncedAt:stats?.lastSyncedAt||null};});
    const toStats=rows=>rows.reduce((out,row)=>{out[row._id||"unknown"]=row.count;return out;},{});
    return json({success:true,summary:{connectedShops:shops.length,totalOrders,lastSyncedAt:latestOrder?.lastSyncedAt||null,orderStatus:toStats(orderStatusStats),stockStatus:toStats(stockStatusStats)},shops:shopResults},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function handleShopeeReturnsStockSyncRead(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const path=pathname(url),q=url.searchParams;
  if(path==="/api/shopee/returns") {
    const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
    const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={shopId};
    const warehouseStatus=q.get("warehouseStatus")||q.get("status")||"all",returnType=q.get("returnType")||"all",keyword=String(q.get("keyword")||"").trim();
    if(warehouseStatus!=="all")filter.warehouseStatus=warehouseStatus;if(returnType!=="all")filter.returnType=returnType;
    if(keyword){const rx={$regex:workerEscapeRegex(keyword),$options:"i"};filter.$or=[{returnSn:rx},{orderSn:rx},{trackingNumber:rx},{packageNumber:rx},{buyerUsername:rx},{textReason:rx}];}
    const collection=db.collection("shopeereturns");
    const [data,total]=await Promise.all([collection.find(filter).sort({updateTime:-1,updatedAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).toArray(),collection.countDocuments(filter)]);
    return json({success:true,data,pagination:{page,limit,total,totalPages:Math.max(1,Math.ceil(total/limit))},total},200,headers);
  }
  const returnDetail=path.match(/^\/api\/shopee\/returns\/([^/]+)$/);
  if(returnDetail&&returnDetail[1]!=="audit-history"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
    const doc=await db.collection("shopeereturns").findOne({shopId,returnSn:decodeURIComponent(returnDetail[1])});
    if(!doc)return json({success:false,message:"Không tìm thấy phiếu hàng hoàn."},404,headers);
    return json({success:true,data:doc},200,headers);
  }
  if(path==="/api/shopee/stock-sync/settings"&&request.method==="GET") {
    const collection=db.collection("shopee_stock_sync_settings");let settings=await collection.findOne({_id:"global"});
    if(!settings){const defaults={_id:"global",enabled:false,intervalMinutes:5,maxRetries:3,retryDelayMs:2000,safetyBuffer:0,lastRunAt:null,lastSuccessAt:null,lastErrorAt:null,lastError:"",lastRunStatus:"idle"};await collection.updateOne({_id:"global"},{$setOnInsert:defaults},{upsert:true});settings=await collection.findOne({_id:"global"});}
    return json({success:true,data:settings},200,headers);
  }
  if(path==="/api/shopee/stock-sync/status"&&request.method==="GET") {
    const settingsCollection=db.collection("shopee_stock_sync_settings"),logs=db.collection("shopeestocksynclogs");
    let settings=await settingsCollection.findOne({_id:"global"});
    if(!settings){const defaults={_id:"global",enabled:false,intervalMinutes:5,maxRetries:3,retryDelayMs:2000,safetyBuffer:0,lastRunStatus:"idle"};await settingsCollection.updateOne({_id:"global"},{$setOnInsert:defaults},{upsert:true});settings=await settingsCollection.findOne({_id:"global"});}
    const latestLog=await logs.find({}).sort({createdAt:-1}).limit(1).next();
    return json({success:true,data:{settings,isRunning:latestLog?.status==="running",latestLog}},200,headers);
  }
  if(path==="/api/shopee/stock-sync/history"&&request.method==="GET") {
    const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={};
    if(q.get("status"))filter.status=String(q.get("status"));
    const logs=db.collection("shopeestocksynclogs");
    const [items,total]=await Promise.all([logs.find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray(),logs.countDocuments(filter)]);
    return json({success:true,data:{items,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)} }},200,headers);
  }
  if(path==="/api/shopee/notifications"&&request.method==="GET") {
    const limit=Math.min(100,Math.max(1,Number(q.get("limit"))||50)),collection=db.collection("shopeeordernotifications");
    const [notifications,unreadCount]=await Promise.all([collection.find({}).sort({notifiedAt:-1}).limit(limit).toArray(),collection.countDocuments({read:false})]);
    return json({success:true,notifications,unreadCount},200,headers);
  }
  const notification=path.match(/^\/api\/shopee\/notifications\/([^/]+)\/read$/);
  if(notification&&request.method==="PATCH") {
    if(!ObjectId.isValid(notification[1]))return json({success:false,message:"Không tìm thấy thông báo."},404,headers);
    const result=await db.collection("shopeeordernotifications").findOneAndUpdate({_id:new ObjectId(notification[1])},{$set:{read:true}},{returnDocument:"after"});
    if(!result)return json({success:false,message:"Không tìm thấy thông báo."},404,headers);
    return json({success:true,notification:result},200,headers);
  }
  if(path==="/api/shopee/notifications/read-all"&&request.method==="PATCH") {
    await db.collection("shopeeordernotifications").updateMany({read:false},{$set:{read:true}});
    return json({success:true},200,headers);
  }
  if(path==="/api/shopee/documents"&&request.method==="GET") {
    const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
    const filter={shopId};if(q.get("month"))filter.periodKey=String(q.get("month")).trim();
    const data=await db.collection("shopeedocuments").find(filter).project({htmlContent:0,extractedText:0}).sort({periodKey:-1,kind:1}).limit(200).toArray().then(rows=>rows.map(doc=>({...doc,htmlAvailable:Boolean(doc.htmlGeneratedAt&&!doc.conversionError)})));
    return json({success:true,data},200,headers);
  }
  const documentPoll=path.match(/^\/api\/shopee\/documents\/([^/]+)\/poll$/);
  if(documentPoll&&request.method==="POST"){
    if(!ObjectId.isValid(documentPoll[1]))return json({success:false,message:"ID chứng từ không hợp lệ."},400,headers);
    const shopId=String(body.shopId||q.get("shopId")||q.get("shop_id")||"").trim(),docCol=db.collection("shopeedocuments");
    const doc=await docCol.findOne({_id:new ObjectId(documentPoll[1]),shopId});if(!doc)return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);
    if(["ready","downloaded"].includes(doc.status)&&(doc.remoteFileUrl||doc.remoteFileLink))return json({success:true,data:doc},200,headers);
    let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop Shopee."},404,headers);
    if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
    const statement=doc.kind==="income_statement",apiPath=statement?"/api/v2/payment/get_income_statement":"/api/v2/payment/get_income_report",params=statement?{income_statement_id:Number(doc.remoteId)}:{income_report_id:Number(doc.remoteId)};
    const raw=await workerShopeeShopCall(env,shop,apiPath,"GET",params),data=raw.response||raw,status=Number(data.status),set={remoteStatus:Number.isFinite(status)?status:null,requestId:raw.request_id||doc.requestId||"",lastCheckedAt:new Date(),updatedAt:new Date()};
    if((status===2||status===3)&&data.file_link){set.status="ready";set.remoteFileUrl=String(data.file_link);set.remoteFileLink=set.remoteFileUrl;set.fileName=String(data.file_name||doc.fileName||doc.kind+"-"+doc.periodKey);set.error="";}
    else if(status===0||status===4||data.error){set.status="failed";set.error=String(data.message||data.error||("Shopee document status "+status));}
    else set.status="processing";
    await docCol.updateOne({_id:doc._id},{$set:set});return json({success:true,data:await docCol.findOne({_id:doc._id})},200,headers);
  }
  const documentView=path.match(/^\/api\/shopee\/documents\/([^/]+)\/view$/);
  if(documentView&&request.method==="GET") {
    const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();
    if(!shopId||!ObjectId.isValid(documentView[1]))return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);
    const doc=await db.collection("shopeedocuments").findOne({_id:new ObjectId(documentView[1]),shopId});
    if(!doc)return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);
    if(!["ready","downloaded"].includes(doc.status))return json({success:false,message:"Chứng từ chưa được tải hoàn tất từ Shopee."},409,headers);
    if(!doc.htmlContent)return json({success:false,message:doc.conversionError||"Chưa có bản xem HTML. Cần đồng bộ/tải lại chứng từ trên backend hỗ trợ Cloudinary."},422,headers);
    return json({success:true,data:{kind:doc.kind,periodKey:doc.periodKey,fileName:doc.fileName,htmlContent:doc.htmlContent,extractedText:doc.extractedText,htmlGeneratedAt:doc.htmlGeneratedAt}},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function handleTikTokReads(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const path=pathname(url),q=url.searchParams;
  if(path==="/api/tiktok/shops") {
    const shops=await db.collection("tiktokshops").find({status:"connected"}).project({authorizationId:0}).sort({shopName:1}).toArray();
    return json({success:true,shops},200,headers);
  }
  if(path==="/api/tiktok/orders") {
    const shopId=String(q.get("shopId")||""),page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||30)),filter={shopId};
    const [orders,total]=await Promise.all([db.collection("tiktokorders").find(filter).sort({createTime:-1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("tiktokorders").countDocuments(filter)]);
    return json({success:true,orders,total,page,limit},200,headers);
  }
  if(path==="/api/tiktok/products") {
    const shopId=String(q.get("shopId")||""),page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||30)),filter={shopId};
    const [products,total]=await Promise.all([db.collection("tiktokproducts").find(filter).sort({title:1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("tiktokproducts").countDocuments(filter)]);
    return json({success:true,products,total,page,limit},200,headers);
  }
  if(path==="/api/tiktok/returns") {
    const shopId=String(q.get("shopId")||""),rows=await db.collection("tiktokreturns").find({shopId}).sort({updatedAt:-1}).limit(100).toArray();
    return json({success:true,returns:rows},200,headers);
  }
  if(path==="/api/tiktok/internal-products") {
    const products=await db.collection("products").find({isVisible:{$ne:false}},{projection:{title:1,variants:1}}).sort({title:1}).limit(1000).toArray();
    return json({success:true,products},200,headers);
  }
  if(path==="/api/tiktok/sku-mappings") {
    const shopId=String(q.get("shopId")||""),mappings=await db.collection("tiktokskumappings").find({shopId}).toArray();
    const ids=[...new Set(mappings.map(m=>String(m.internalProductId||"")).filter(ObjectId.isValid))].map(x=>new ObjectId(x));
    const products=ids.length?await db.collection("products").find({_id:{$in:ids}},{projection:{title:1,variants:1}}).toArray():[];
    const productMap=new Map(products.map(p=>[String(p._id),p]));
    return json({success:true,mappings:mappings.map(m=>({...m,internalProductId:productMap.get(String(m.internalProductId))||null}))},200,headers);
  }
  if(path==="/api/tiktok/analytics") {
    const shopId=String(q.get("shopId")||""),year=Number(q.get("year"))||new Date().getFullYear(),start=new Date(Date.UTC(year,0,1)),end=new Date(Date.UTC(year+1,0,1));
    const [orders,returns]=await Promise.all([
      db.collection("tiktokorders").find({shopId,createTime:{$gte:start,$lt:end}}).project({status:1,totalAmount:1,currency:1,createTime:1}).toArray(),
      db.collection("tiktokreturns").countDocuments({shopId,updatedAt:{$gte:start,$lt:end}})
    ]);
    const completed=orders.filter(o=>o.status==="COMPLETED"),cancelled=orders.filter(o=>o.status==="CANCELLED");
    const revenue=completed.reduce((s,o)=>s+(Number(o.totalAmount)||0),0);
    const monthly=Array.from({length:12},(_,month)=>{const rows=completed.filter(o=>new Date(o.createTime).getUTCMonth()===month);return {month:month+1,revenue:rows.reduce((s,o)=>s+(Number(o.totalAmount)||0),0),orders:rows.length};});
    return json({success:true,year,totalOrders:orders.length,completedOrders:completed.length,cancelledOrders:cancelled.length,returnCases:returns,revenue,monthly,source:"TikTok Shop synced order data"},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function handleTikTokWrites(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const path=pathname(url);
  const disconnect=path.match(/^\/api\/tiktok\/shops\/([^/]+)$/);
  if(disconnect&&request.method==="DELETE") {
    const shopId=decodeURIComponent(disconnect[1]);
    await db.collection("tiktokshops").updateOne({shopId},{$set:{status:"disconnected"}});
    return json({success:true},200,headers);
  }
  if(path==="/api/tiktok/sku-mappings"&&request.method==="POST") {
    const body=await request.json().catch(()=>null);
    if(!body||!body.shopId||!body.skuId||!body.internalProductId||!body.variantCode||!body.productId)
      return json({success:false,message:"Thiếu shop, sản phẩm TikTok, SKU hoặc biến thể kho."},400,headers);
    if(!ObjectId.isValid(String(body.internalProductId)))
      return json({success:false,message:"internalProductId không hợp lệ."},400,headers);
    const product=await db.collection("products").findOne({_id:new ObjectId(String(body.internalProductId))},{projection:{variants:1}});
    if(!product)return json({success:false,message:"Không tìm thấy sản phẩm nội bộ."},404,headers);
    const variant=(product.variants||[]).find(v=>String(v.variantCode||"")===String(body.variantCode));
    if(!variant)return json({success:false,message:"Không tìm thấy biến thể theo variantCode."},400,headers);
    const multiplier=Number(body.quantityMultiplier??1);
    if(!Number.isFinite(multiplier)||multiplier<1)return json({success:false,message:"quantityMultiplier phải từ 1 trở lên."},400,headers);
    const filter={shopId:String(body.shopId),skuId:String(body.skuId)};
    const update={$set:{...filter,productId:String(body.productId),sellerSku:String(body.sellerSku||""),internalProductId:new ObjectId(String(body.internalProductId)),variantCode:String(body.variantCode),quantityMultiplier:Math.max(1,multiplier),allowStockSync:Boolean(body.allowStockSync),warehouseId:String(body.warehouseId||""),isActive:body.isActive!==false,updatedAt:new Date()},$setOnInsert:{createdAt:new Date()}};
    const mapping=await db.collection("tiktokskumappings").findOneAndUpdate(filter,update,{upsert:true,returnDocument:"after"});
    return json({success:true,mapping},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




function workerNormalizeCompatibleVehicles(value) {
  const rows=Array.isArray(value)?value:typeof value==="string"?value.split(","):[];
  return [...new Set(rows.map(x=>String(x||"").trim()).filter(Boolean))];
}
function workerNormalizeVariantNumber(value,fallback=0) {
  const n=Number(value);return Number.isFinite(n)&&n>=0?n:fallback;
}
function workerNormalizePackageQuantity(value) {
  const n=Number(value);return Number.isInteger(n)&&n>=1?n:1;
}
async function workerNextVariantCode(db) {
  const counters=db.collection("system_counters");
  await counters.updateOne({_id:"product_variant_code"},{$setOnInsert:{seq:10000}},{upsert:true});
  const result=await counters.findOneAndUpdate({_id:"product_variant_code"},{$inc:{seq:1}},{returnDocument:"after"});
  const seq=Number(result?.seq)||10001;
  return {variantCode:"NK-"+seq,sku:"SKU-"+seq};
}
async function handleProductMutations(request,env,db,headers,url) {
  const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
  const products=db.collection("products"),path=pathname(url);
  if(path==="/api/products"&&request.method==="POST") {
    const body=await request.json().catch(()=>null);
    if(!body||!String(body.title||"").trim())return json({success:false,message:"Tên sản phẩm là bắt buộc."},400,headers);
    const variants=[];
    if(Array.isArray(body.variants))for(const item of body.variants) {
      const codes=await workerNextVariantCode(db);
      variants.push({name:String(item.name||"").trim(),...codes,price:String(item.price??"0"),defaultPrice:String(item.defaultPrice??"0"),unitCost:workerNormalizeVariantNumber(item.unitCost),weight:workerNormalizeVariantNumber(item.weight),qty:workerNormalizeVariantNumber(item.qty),reservedQty:0,packageQuantity:workerNormalizePackageQuantity(item.packageQuantity),thumbnail:String(item.thumbnail||""),image:String(item.image||"")});
    }
    const totalQty=variants.length?variants.reduce((s,v)=>s+v.qty,0):workerNormalizeVariantNumber(body.qty);
    const now=new Date(),doc={title:String(body.title||"").trim(),price:String(body.price??"0"),rating:workerNormalizeVariantNumber(body.rating,5),shopeeItemId:String(body.shopeeItemId||"").trim(),shopeeShopId:String(body.shopeeShopId||"").trim(),originalPrice:String(body.originalPrice??"0"),thumbnail:String(body.thumbnail||""),images:Array.isArray(body.images)?body.images.filter(x=>typeof x==="string"):[],detail:String(body.detail||""),description:String(body.description||""),qty:totalQty,stock:String(totalQty),brand:String(body.brand||""),categoryId:ObjectId.isValid(String(body.categoryId||""))?new ObjectId(String(body.categoryId)):null,category:String(body.category||""),type:["1","2","3"].includes(String(body.type))?String(body.type):"1",compatibleVehicles:workerNormalizeCompatibleVehicles(body.compatibleVehicles),variants,isVisible:body.isVisible!==false,created_at:now,updated_at:now,reservedQty:0,soldQty:0};
    const inserted=await products.insertOne(doc);
    return json({success:true,message:"Thêm sản phẩm thành công",product:{...doc,_id:inserted.insertedId}},201,headers);
  }
  if(path==="/api/products"&&request.method==="PATCH") {
    const body=await request.json().catch(()=>null),updates=Array.isArray(body)?body:[body];
    if(!body||!updates.length||updates.some(x=>!x||typeof x!=="object"||Array.isArray(x)))return json({success:false,message:"Không có dữ liệu cập nhật"},400,headers);
    const allowed=["title","images","detail","price","thumbnail","rating","shopeeItemId","shopeeShopId","originalPrice","categoryId","stock","brand","description","type","isVisible","compatibleVehicles"];
    const results=[];
    for(const item of updates) {
      const id=String(item._id||item.id||"");if(!ObjectId.isValid(id))return json({success:false,message:"ID sản phẩm không hợp lệ."},400,headers);
      const product=await products.findOne({_id:new ObjectId(id)});if(!product)return json({success:false,message:"Không tìm thấy sản phẩm: "+id},404,headers);
      if(item.type!==undefined&&!["1","2","3"].includes(String(item.type)))return json({success:false,message:"Loại sản phẩm không hợp lệ"},400,headers);
      const set={updated_at:new Date()};
      for(const field of allowed)if(Object.prototype.hasOwnProperty.call(item,field)) {
        if(field==="compatibleVehicles")set[field]=workerNormalizeCompatibleVehicles(item[field]);
        else if(field==="categoryId")set[field]=ObjectId.isValid(String(item[field]||""))?new ObjectId(String(item[field])):null;
        else set[field]=item[field];
      }
      if(Array.isArray(item.variants)) {
        const oldVariants=product.variants||[],incoming=item.variants,used=new Set(),next=[];
        const getText=v=>String(v??"").trim();
        for(let index=0;index<incoming.length;index++) {
          const v=incoming[index]||{},idValue=getText(v._id),code=getText(v.variantCode),sku=getText(v.sku),name=getText(v.name);
          let oldIndex=-1;
          if(idValue)oldIndex=oldVariants.findIndex((old,i)=>!used.has(i)&&getText(old._id)===idValue);
          if(oldIndex<0&&code)oldIndex=oldVariants.findIndex((old,i)=>!used.has(i)&&getText(old.variantCode)===code);
          if(oldIndex<0&&sku)oldIndex=oldVariants.findIndex((old,i)=>!used.has(i)&&getText(old.sku)===sku);
          if(oldIndex<0&&name)oldIndex=oldVariants.findIndex((old,i)=>!used.has(i)&&getText(old.name)===name);
          if(oldIndex<0&&oldVariants.length===incoming.length&&oldVariants[index]&&!used.has(index))oldIndex=index;
          const old=oldIndex>=0?oldVariants[oldIndex]:null;if(oldIndex>=0)used.add(oldIndex);
          const qty=workerNormalizeVariantNumber(v.qty,old?.qty??0),reservedQty=Number(old?.reservedQty||0);
          if(qty<reservedQty)return json({success:false,message:"Variant "+String(v.name||old?.name||"")+" có "+reservedQty+" sản phẩm đang giữ chỗ. Không thể cập nhật tồn kho xuống "+qty+"."},409,headers);
          let codes={};
          if(old)codes={variantCode:old.variantCode||"",sku:old.sku||""};
          else codes=await workerNextVariantCode(db);
          if(codes.variantCode&&!codes.sku){const suffix=codes.variantCode.match(/(\d+)$/)?.[1];if(suffix)codes.sku="SKU-"+suffix;}
          if(!codes.variantCode&&codes.sku){const suffix=codes.sku.match(/(\d+)$/)?.[1];if(suffix)codes.variantCode="NK-"+suffix;}
          next.push({name:v.name??old?.name??"",...codes,price:v.price??old?.price??"0",defaultPrice:v.defaultPrice??old?.defaultPrice??"0",unitCost:workerNormalizeVariantNumber(v.unitCost,old?.unitCost??0),qty,reservedQty,weight:workerNormalizeVariantNumber(v.weight,old?.weight??0),packageQuantity:workerNormalizePackageQuantity(v.packageQuantity??old?.packageQuantity),thumbnail:v.thumbnail??old?.thumbnail??"",image:v.image??old?.image??""});
        }
        for(let i=0;i<oldVariants.length;i++)if(!used.has(i)&&Number(oldVariants[i].reservedQty||0)>0)return json({success:false,message:"Không thể xóa variant "+String(oldVariants[i].name||"")+" vì đang có "+oldVariants[i].reservedQty+" sản phẩm được giữ chỗ."},409,headers);
        set.variants=next;set.qty=next.reduce((s,v)=>s+(Number(v.qty)||0),0);set.stock=String(set.qty);
      }
      const filter={_id:new ObjectId(id)};if(product.updated_at)filter.updated_at=product.updated_at;
      const updated=await products.findOneAndUpdate(filter,{$set:set},{returnDocument:"after"});
      if(!updated)return json({success:false,message:"Sản phẩm vừa được thay đổi ở nơi khác. Tải lại dữ liệu rồi thử lại."},409,headers);
      results.push(updated);
    }
    return json({success:true,message:"Cập nhật sản phẩm thành công",products:results},200,headers);
  }
  const detail=path.match(/^\/api\/products\/([^/]+)$/);
  if(detail&&request.method==="DELETE") {
    if(!ObjectId.isValid(detail[1]))return json({success:false,message:"ID sản phẩm không hợp lệ."},400,headers);
    const id=new ObjectId(detail[1]),product=await products.findOne({_id:id});
    if(!product)return json({message:"Không tìm thấy sản phẩm"},404,headers);
    const reserved=Number(product.reservedQty||0)+(product.variants||[]).reduce((s,v)=>s+(Number(v.reservedQty)||0),0);
    if(reserved>0)return json({success:false,message:"Không thể xóa sản phẩm vì còn "+reserved+" sản phẩm đang được giữ chỗ."},409,headers);
    await products.deleteOne({_id:id});
    return json({message:"Xóa sản phẩm thành công",productId:detail[1]},200,headers);
  }
  return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}




async function handleCustomerMutations(request,env,db,headers,url) {
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const col=db.collection("customers"),path=url.pathname.replace(/\/+$/,"")||"/",match=path.match(/^\/api\/customers\/([^/]+)(?:\/debt)?$/),body=await request.json().catch(()=>({}));
 const safe=x=>String(x??"").trim(),id=match?.[1];
 if(request.method==="POST"&&path==="/api/customers"){
  if(!safe(body.name))return json({success:false,message:"Tên khách hàng là bắt buộc"},400,headers);
  const username=safe(body.username).toLowerCase()||("customer"+crypto.randomUUID().replace(/-/g,"").slice(0,10));
  if(await col.findOne({username}))return json({success:false,message:"Username đã được sử dụng"},409,headers);
  const pass=safe(body.password)||"nhatkhangbike";if(pass.length<6)return json({success:false,message:"Mật khẩu phải có ít nhất 6 ký tự"},400,headers);
  const doc={name:safe(body.name),phone:safe(body.phone),address:safe(body.address),email:safe(body.email).toLowerCase(),username,password:await bcrypt.hash(pass,12),status:body.status||"pending",note:safe(body.note),totalOrders:0,totalSpent:0,totalPurchased:0,totalPaid:0,debt:0,created_at:new Date(),updated_at:new Date()};
  const r=await col.insertOne(doc);delete doc.password;return json({success:true,message:"Thêm khách hàng thành công",customer:{...doc,_id:r.insertedId},passwordDefault:!body.password},201,headers);
 }
 if(match&&request.method==="PUT"){
  if(!ObjectId.isValid(id))return json({success:false,message:"ID khách hàng không hợp lệ"},400,headers);
  const set={updated_at:new Date()};for(const k of ["name","phone","address","email","username","status","note"])if(body[k]!==undefined)set[k]=k==="email"||k==="username"?safe(body[k]).toLowerCase():safe(body[k]);
  if(set.name==="")return json({success:false,message:"Tên khách hàng không được để trống"},400,headers);
  if(set.username&&await col.findOne({username:set.username,_id:{$ne:new ObjectId(id)}}))return json({success:false,message:"Username đã được sử dụng"},409,headers);
  const r=await col.findOneAndUpdate({_id:new ObjectId(id)},{$set:set},{returnDocument:"after"});if(!r)return json({success:false,message:"Không tìm thấy khách hàng"},404,headers);delete r.password;return json({success:true,message:"Cập nhật khách hàng thành công",customer:r},200,headers);
 }
 if(match&&request.method==="DELETE"){
  if(!ObjectId.isValid(id))return json({success:false,message:"ID khách hàng không hợp lệ"},400,headers);
  const r=await col.deleteOne({_id:new ObjectId(id)});return r.deletedCount?json({success:true,message:"Xóa khách hàng thành công"},200,headers):json({success:false,message:"Không tìm thấy khách hàng"},404,headers);
 }
 if(match&&request.method==="PATCH"&&path.endsWith("/debt")){
  const debt=Math.max(0,Number(body.debt)||0);const r=await col.findOneAndUpdate({_id:new ObjectId(id)},{$set:{debt,updated_at:new Date()}},{returnDocument:"after"});if(!r)return json({success:false,message:"Không tìm thấy khách hàng"},404,headers);delete r.password;return json({success:true,customer:r},200,headers);
 }
 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}

async function handleVehicleMutations(request,env,db,headers,url) {
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const col=db.collection("vehicles"),path=url.pathname.replace(/\/+$/,"")||"/",match=path.match(/^\/api\/vehicles\/([^/]+)$/),body=await request.json().catch(()=>({}));
 const safe=x=>String(x??"").trim();
 if(request.method==="POST"&&path==="/api/vehicles"){
  if(!safe(body.name)||!["1","2","3"].includes(String(body.type)))return json({success:false,message:"Tên xe và loại xe 1/2/3 là bắt buộc"},400,headers);
  const doc={name:safe(body.name),brand:safe(body.brand),type:String(body.type),image:safe(body.image),description:String(body.description||""),isVisible:body.isVisible!==false,created_at:new Date(),updated_at:new Date()};
  const dupe=await col.findOne({name:{$regex:"^"+escapeRegex(doc.name)+"$",$options:"i"},brand:doc.brand||"",type:doc.type});if(dupe)return json({success:false,message:"Xe này đã tồn tại",vehicle:dupe},409,headers);
  const r=await col.insertOne(doc);return json({success:true,message:"Tạo xe thành công",vehicle:{...doc,_id:r.insertedId}},201,headers);
 }
 if(match&&request.method==="PUT"){
  if(!ObjectId.isValid(match[1]))return json({success:false,message:"ID xe không hợp lệ"},400,headers);
  const set={updated_at:new Date()};for(const k of ["name","brand","type","image","description","isVisible"])if(body[k]!==undefined)set[k]=k==="isVisible"?Boolean(body[k]):k==="type"?String(body[k]):k==="description"?String(body[k]):safe(body[k]);
  if(set.type&&!["1","2","3"].includes(set.type))return json({success:false,message:"Loại xe không hợp lệ"},400,headers);
  if(set.name==="")return json({success:false,message:"Tên xe không được để trống"},400,headers);
  const old=await col.findOne({_id:new ObjectId(match[1])});if(!old)return json({success:false,message:"Không tìm thấy xe"},404,headers);
  const name=set.name??old.name,brand=set.brand??old.brand,type=set.type??old.type;
  const dupe=await col.findOne({_id:{$ne:old._id},name:{$regex:"^"+escapeRegex(name)+"$",$options:"i"},brand:brand||"",type});if(dupe)return json({success:false,message:"Xe này đã tồn tại"},409,headers);
  const r=await col.findOneAndUpdate({_id:old._id},{$set:set},{returnDocument:"after"});return json({success:true,message:"Cập nhật xe thành công",vehicle:r},200,headers);
 }
 if(match&&request.method==="DELETE"){
  if(!ObjectId.isValid(match[1]))return json({success:false,message:"ID xe không hợp lệ"},400,headers);
  const oid=new ObjectId(match[1]),count=await db.collection("products").countDocuments({compatibleVehicles:{$in:[oid,match[1]]}});
  if(count)return json({success:false,message:"Không thể xóa xe vì đang có sản phẩm liên kết",productCount:count},409,headers);
  const r=await col.deleteOne({_id:oid});return r.deletedCount?json({success:true,message:"Xóa xe thành công"},200,headers):json({success:false,message:"Không tìm thấy xe"},404,headers);
 }
 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}


async function handleUserMutations(request,env,db,headers,url) {
 const auth=await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const users=db.collection("users"),path=url.pathname.replace(/\/+$/,"")||"/",m=path.match(/^\/api\/user\/([^/]+)\/admin$/),body=await request.json().catch(()=>({}));
 if(m&&request.method==="DELETE"){
  if(!ObjectId.isValid(m[1]))return json({success:false,message:"ID người dùng không hợp lệ"},400,headers);
  if(String(auth.user._id)===m[1])return json({success:false,message:"Không thể tự xóa tài khoản đang đăng nhập"},409,headers);
  const r=await users.deleteOne({_id:new ObjectId(m[1])});return r.deletedCount?json({success:true,message:"User removed"},200,headers):json({success:false,message:"Không tìm thấy user"},404,headers);
 }
 if(m&&request.method==="PATCH"){
  if(!ObjectId.isValid(m[1]))return json({success:false,message:"ID người dùng không hợp lệ"},400,headers);
  const allowed=["name","surname","username","email","address1","address2","country","city","role","memberShip","language","contactNum","status"];
  const set={updatedAt:new Date()};for(const k of allowed)if(body[k]!==undefined)set[k]=body[k];
  const r=await users.findOneAndUpdate({_id:new ObjectId(m[1])},{$set:set},{returnDocument:"after"});if(!r)return json({success:false,message:"Không tìm thấy user"},404,headers);delete r.password;delete r.tokens;delete r.location;return json(r,200,headers);
 }
 if(path==="/api/admin/change-password"&&request.method==="PUT"){
  const current=String(body.currentPassword||body.oldPassword||""),next=String(body.newPassword||body.password||"");
  if(next.length<8)return json({success:false,message:"Mật khẩu mới phải có ít nhất 8 ký tự"},400,headers);
  if(!await bcrypt.compare(current,auth.user.password||""))return json({success:false,message:"Mật khẩu hiện tại không đúng"},401,headers);
  const hash=await bcrypt.hash(next,12);await users.updateOne({_id:auth.user._id},{$set:{password:hash,tokens:[],updatedAt:new Date()}});
  return json({success:true,message:"Đổi mật khẩu thành công. Hãy đăng nhập lại."},200,headers);
 }
 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}


async function workerShopeeFetch(env, targetUrl, init = {}) {
 const proxyUrl=String(env.SHOPEE_EGRESS_PROXY_URL||"").trim();
 if(!proxyUrl) throw new Error("Thiếu SHOPEE_EGRESS_PROXY_URL trên Worker đang thực thi; đã chặn gọi Shopee trực tiếp để tránh lỗi IP whitelist.");
 const proxyToken=String(env.SHOPEE_EGRESS_PROXY_TOKEN||"").trim();
 if(!proxyToken) throw new Error("Đã cấu hình SHOPEE_EGRESS_PROXY_URL nhưng thiếu SHOPEE_EGRESS_PROXY_TOKEN.");
 const target=new URL(String(targetUrl));
 if(target.protocol!=="https:"||target.hostname!=="partner.shopeemobile.com") throw new Error("Shopee egress proxy chỉ cho phép partner.shopeemobile.com qua HTTPS.");
 const headers=new Headers({
  "Authorization":"Bearer "+proxyToken,
  "X-Target-Url":target.toString(),
  "X-Target-Method":String(init.method||"GET").toUpperCase(),
  "Content-Type":String(new Headers(init.headers||{}).get("content-type")||"application/json"),
 });
 const body=init.body===undefined||init.body===null?undefined:init.body;
 return fetch(proxyUrl,{method:"POST",headers,body,signal:init.signal||AbortSignal.timeout(35000)});
}

async function workerShopeeSign(message,key) {
 const bytes=new TextEncoder().encode(String(key)),data=new TextEncoder().encode(String(message));
 const cryptoKey=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sig=new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,data));
 return [...sig].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function workerShopeeConfig(env) {
 const partnerId=String(env.SHOPEE_PARTNER_ID||""),partnerKey=String(env.SHOPEE_PARTNER_KEY||"");
 if(!partnerId||!partnerKey)throw new Error("Worker thiếu SHOPEE_PARTNER_ID hoặc SHOPEE_PARTNER_KEY secrets.");
 const baseUrl="https://partner.shopeemobile.com";
 return {partnerId,partnerKey,baseUrl,redirectUri:String(env.SHOPEE_REDIRECT_URI||""),frontend:String(env.SHOPEE_FRONTEND_URL||"https://nk-admin.onrender.com/admin")};
}
async function workerShopeePublicUrl(env,path) {
 const cfg=workerShopeeConfig(env);if(!cfg.redirectUri)throw new Error("Thiếu SHOPEE_REDIRECT_URI Worker secret.");
 const ts=Math.floor(Date.now()/1000),sign=await workerShopeeSign(cfg.partnerId+path+ts,cfg.partnerKey);
 const u=new URL(cfg.baseUrl+path);u.searchParams.set("partner_id",cfg.partnerId);u.searchParams.set("timestamp",String(ts));u.searchParams.set("sign",sign);u.searchParams.set("redirect",cfg.redirectUri);return u.toString();
}
async function workerShopeeReplyComment(env,shop,commentList) {
  const cfg=workerShopeeConfig(env),path="/api/v2/product/reply_comment",ts=Math.floor(Date.now()/1000),token=String(shop.accessToken||""),shopId=String(shop.shopId||"");
  if(!token||!shopId)throw new Error("Shop Shopee chưa có access token.");
  if(!Array.isArray(commentList)||!commentList.length)throw new Error("comment_list không được để trống.");
  const sign=await workerShopeeSign(cfg.partnerId+path+ts+token+shopId,cfg.partnerKey),payload={comment_list:commentList};
  const u=new URL(cfg.baseUrl+path);
  for(const [k,v] of Object.entries({partner_id:cfg.partnerId,timestamp:ts,access_token:token,shop_id:shopId,sign}))u.searchParams.set(k,String(v));
   // Shopee v2.product.reply_comment expects comment_list in the JSON request body,
   // while only partner/authentication fields belong in the query string.
  const res=await workerShopeeFetch(env,u.toString(),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(35000)});
  const data=await res.json().catch(()=>({}));
  if(!res.ok||data.error||data.message==="There is no any param in query."){
    const requestId=String(data.request_id||data.requestId||"");
    const queryKeys=[...u.searchParams.keys()].filter(k=>!["access_token","sign"].includes(k)).join(",");
    throw new Error(String(data.message||data.msg||data.error||"Shopee reply_comment failed")+" [endpoint="+path+"; method=POST; HTTP="+res.status+"; request_id="+(requestId||"n/a")+"; query_keys="+queryKeys+"; body_keys="+Object.keys(payload).join(",")+"]");
  }
  return data;
}
async function workerShopeeShopCall(env,shop,path,method="GET",body={}) {
 const cfg=workerShopeeConfig(env),ts=Math.floor(Date.now()/1000),token=String(shop.accessToken||""),shopId=String(shop.shopId||"");
 if(!token||!shopId)throw new Error("Shop Shopee chưa có access token.");
 const sign=await workerShopeeSign(cfg.partnerId+path+ts+token+shopId,cfg.partnerKey);
 const u=new URL(cfg.baseUrl+path);
 for(const [k,v] of Object.entries({partner_id:cfg.partnerId,timestamp:ts,access_token:token,shop_id:shopId,sign}))u.searchParams.set(k,String(v));
 if(method==="GET")for(const [k,v] of Object.entries(body||{})){
   if(v===undefined||v===null||v==="")continue;
   u.searchParams.set(k,Array.isArray(v)?v.join(","):String(v));
 }
 const res=await workerShopeeFetch(env,u.toString(),{method,headers:{"content-type":"application/json"},body:method==="GET"?undefined:JSON.stringify(body),signal:AbortSignal.timeout(35000)});
 const responseText=await res.text().catch(()=> "");
 let data={};
 try { data=responseText?JSON.parse(responseText):{}; } catch { data={}; }
 if(!res.ok||data.error){
   const message=String(data.message||data.msg||data.error||"Shopee API request failed");
   const requestId=String(data.request_id||data.requestId||res.headers.get("x-request-id")||res.headers.get("cf-ray")||"");
   // Keep a short diagnostic excerpt so we can distinguish Shopee errors from
   // Cloudflare/tunnel/proxy errors. Never include request URL, access token or signature.
   const preview=String(responseText||"").replace(/Bearer\\s+[^\\s"'<>]+/gi,"Bearer [REDACTED]").replace(/(access_token|refresh_token|sign|partner_key)\\s*[:=]\\s*["']?[^"',\\s&}<>]+/gi,"$1=[REDACTED]").replace(/\\s+/g," ").slice(0,1200);
   throw new Error(message+" [endpoint="+path+"; method="+method+"; HTTP="+res.status+"; request_id="+(requestId||"n/a")+"; response_type="+String(res.headers.get("content-type")||"unknown")+"; query_keys="+[...u.searchParams.keys()].filter(k=>!["access_token","sign"].includes(k)).join(",")+"; response_preview="+(preview||"[empty]")+"]");
 }
 return data;
}
async function workerShopeeRefresh(env,db,shopId) {
  const cfg=workerShopeeConfig(env),shop=await db.collection("shopeeshops").findOne({shopId:String(shopId)});
  if(!shop||!shop.refreshToken)throw new Error("Không tìm thấy shop hoặc refresh token.");
  const path="/api/v2/auth/access_token/get",ts=Math.floor(Date.now()/1000),sign=await workerShopeeSign(cfg.partnerId+path+ts,cfg.partnerKey);
  // Shopee requires partner_id in the query string and in the refresh-token JSON body.
  const url=new URL(cfg.baseUrl+path);
  url.searchParams.set("partner_id",cfg.partnerId);
  url.searchParams.set("timestamp",String(ts));
  url.searchParams.set("sign",sign);
  const response=await workerShopeeFetch(env,url.toString(),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({partner_id:Number(cfg.partnerId),shop_id:Number(shop.shopId),refresh_token:shop.refreshToken}),signal:AbortSignal.timeout(35000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.error||data.access_token===undefined){
    const requestId=String(data.request_id||data.requestId||"");
    const partnerIdText=String(cfg.partnerId),partnerIdMasked=partnerIdText.length>4?partnerIdText.slice(0,2)+"***"+partnerIdText.slice(-2):"***";
    throw new Error(String(data.message||data.msg||data.error||"Shopee refresh token failed")+" [endpoint="+path+"; method=POST; HTTP="+response.status+"; request_id="+(requestId||"n/a")+"; api_host="+new URL(cfg.baseUrl).host+"; partner_id_masked="+partnerIdMasked+"; query_keys="+[...url.searchParams.keys()].join(",")+"]");
  }
  const update={accessToken:data.access_token,refreshToken:data.refresh_token||shop.refreshToken,accessTokenExpiresAt:new Date(Date.now()+Number(data.expire_in||14400)*1000),lastRefreshedAt:new Date(),status:"connected",updatedAt:new Date()};
  await db.collection("shopeeshops").updateOne({shopId:String(shopId)},{$set:update});return {...shop,...update};
}
async function workerShopeeCallback(request,env,db,headers,url) {
 const cfg=workerShopeeConfig(env),code=url.searchParams.get("code"),shopId=url.searchParams.get("shop_id")||url.searchParams.get("shopid");
 const redirect=new URL(cfg.frontend);if(!code||!shopId){redirect.searchParams.set("shopee","error");redirect.searchParams.set("message","Callback Shopee thiếu code/shop_id.");return Response.redirect(redirect.toString(),302);}
 try{
  const path="/api/v2/auth/token/get",ts=Math.floor(Date.now()/1000),sign=await workerShopeeSign(cfg.partnerId+path+ts+code+shopId,cfg.partnerKey);
  const response=await workerShopeeFetch(env,cfg.baseUrl+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({partner_id:Number(cfg.partnerId),shop_id:Number(shopId),code,timestamp:ts,sign}),signal:AbortSignal.timeout(35000)});
  const data=await response.json().catch(()=>({}));if(!response.ok||data.error)throw new Error(data.message||data.error||"Shopee authorization exchange failed");
  const doc={shopId:String(shopId),accessToken:data.access_token,refreshToken:data.refresh_token,accessTokenExpiresAt:new Date(Date.now()+Number(data.expire_in||14400)*1000),status:"connected",lastConnectedAt:new Date(),updatedAt:new Date(),rawData:data};
  await db.collection("shopeeshops").updateOne({shopId:String(shopId)},{$set:doc,$setOnInsert:{createdAt:new Date()}},{upsert:true});
  redirect.searchParams.set("shopee","success");redirect.searchParams.set("shopId",String(shopId));return Response.redirect(redirect.toString(),302);
 }catch(e){redirect.searchParams.set("shopee","error");redirect.searchParams.set("message",e.message);return Response.redirect(redirect.toString(),302);}
}

function workerParseMoney(value) {
  let s = String(value ?? "").trim().replace(/[₫đ\s]/gi, "");
  if (!s || s === "-" || s === "--") return null;
  if (/^\(.*\)$/.test(s)) s = "-" + s.slice(1, -1);
  s = s.replace(/[^0-9,.-]/g, "");
  if (!s || !/[0-9]/.test(s)) return null;
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(/,/g, "");
  else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function workerExtractRevenueFromText(text, periodKey) {
  const blocks = String(text || "").split(/\n\s*\n/), candidates = [];
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    let headerIndex = -1, amountIndex = -1, score = 0;
    for (let i = 0; i < Math.min(lines.length, 30); i++) {
      const cells = lines[i].split("\t").map(x => x.trim().toLowerCase());
      const idx = cells.findIndex(x => /(order income|gross sales|sales amount|order amount|buyer paid|doanh thu|tiền hàng|giá trị đơn hàng|tổng tiền hàng)/i.test(x) && !/(refund|hoàn|fee|phí|commission|payout|settlement|đối soát)/i.test(x));
      if (idx >= 0 && cells.length >= 2) { headerIndex = i; amountIndex = idx; score = 10 + cells.length; break; }
    }
    if (headerIndex < 0) continue;
    let total = 0, count = 0;
    for (const line of lines.slice(headerIndex + 1)) {
      const value = workerParseMoney(line.split("\t")[amountIndex]);
      if (value === null || /\b(total|subtotal|tổng cộng|tổng doanh thu)\b/.test(line.toLowerCase())) continue;
      total += value; count++;
    }
    if (count) candidates.push({ periodKey, total, count, score });
  }
  return candidates.sort((a,b) => b.score-a.score)[0] || null;
}
function workerExtractStatementRevenue(text, periodKey) {
  const raw = String(text || "").replace(/\u00a0/g, " ").replace(/[\t ]+/g, " ").trim();
  if (!raw) return null;
  const findAmountAfter = label => {
    const escaped = label.replace(/[.*+?^$()|[\]\\]/g, match => "\\" + match);
    const match = raw.match(new RegExp(escaped + "[\\s:：]*([−–-]?\\s*₫?\\s*\\(?\\d[\\d.,\\s]*\\)?)", "i"));
    if (!match) return null;
    const value = workerParseMoney(match[1].replace(/[−–]/g, "-"));
    return value === null ? null : value;
  };
  for (const label of ["Tổng tiền sản phẩm", "Total product amount", "Total product sales"]) {
    const value = findAmountAfter(label);
    if (value !== null) return { periodKey, total: value, count: 1, label, priority: 10 };
  }
  const productPrice = findAmountAfter("Giá sản phẩm"), refunded = findAmountAfter("Số tiền hoàn lại");
  if (productPrice !== null) return { periodKey, total: productPrice - Math.abs(refunded || 0), count: 1, label: "Giá sản phẩm - Số tiền hoàn lại", priority: 5 };
  for (const label of ["Gross order income", "Gross sales", "Total sales", "Order income"]) {
    const value = findAmountAfter(label);
    if (value !== null) return { periodKey, total: value, count: 1, label, priority: 3 };
  }
  return null;
}
async function handleShopeeCoreWrites(request,env,db,headers,url,client) {
 const internalCron=Boolean(env.JWT_SECRET)&&request.headers.get("x-worker-internal-cron")===env.JWT_SECRET;const auth=internalCron?{user:null}:await requireAdmin(request,env,db.collection("users"));if(auth.error)return auth.error;
 const path=pathname(url),q=url.searchParams,body=await request.json().catch(()=>({}));
 if(path==="/api/shopee/auth"&&["GET","POST"].includes(request.method))return json({success:true,authUrl:await workerShopeePublicUrl(env,"/api/v2/shop/auth_partner")},200,headers);
 if(path==="/api/shopee/refresh-token"&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim();if(!shopId)return json({success:false,message:"Vui lòng cung cấp shopId."},400,headers);
  const shop=await workerShopeeRefresh(env,db,shopId);return json({success:true,message:"Làm mới token thành công.",data:{shopId:shop.shopId,status:shop.status,accessTokenExpiresAt:shop.accessTokenExpiresAt}},200,headers);
 }
 const disconnect=path.match(/^\/api\/shopee\/shops\/([^/]+)$/);
 if(disconnect&&request.method==="DELETE"){const shopId=decodeURIComponent(disconnect[1]);const r=await db.collection("shopeeshops").deleteOne({shopId});return r.deletedCount?json({success:true,message:"Đã ngắt kết nối shop Shopee."},200,headers):json({success:false,message:"Không tìm thấy shop Shopee."},404,headers);}

 if(path==="/api/shopee/sync-runs/run"&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),now=Math.floor(Date.now()/1000),from=Number(body.timeFrom)||now-15*86400,to=Number(body.timeTo)||now;
  const shops=shopId?[await db.collection("shopeeshops").findOne({shopId})]:await db.collection("shopeeshops").find({status:"connected"}).toArray();const runId=new ObjectId(),startedAt=new Date(),run={_id:runId,status:"running",trigger:"manual",startedAt,orders:[],shopResults:[],message:"Worker Shopee order sync started"};
  await db.collection("shopeeordersyncruns").insertOne(run);let fetched=0,saved=0,errors=[];
  for(let shop of shops.filter(Boolean)){try{
   const sid=String(shop.shopId);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,sid);
   let cursor="",more=true,shopFetched=0,shopSaved=0,iterations=0;
   while(more&&iterations++<50){
    const list=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_list","GET",{time_range_field:"create_time",time_from:from,time_to:to,page_size:100,cursor});
    const response=list.response||list,rows=response.order_list||[];if(!rows.length)break;
    const sns=rows.map(x=>String(x.order_sn||"")).filter(Boolean);
    const orders=[];
    for(let offset=0;offset<sns.length;offset+=50){
     const detail=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_detail","GET",{order_sn_list:sns.slice(offset,offset+50).join(","),response_optional_fields:"buyer_user_id,buyer_username,recipient_address,item_list,pay_time,shipping_carrier,package_list,invoice_data"});
     orders.push(...(detail.response?.order_list||detail.order_list||[]));
    }
    for(const o of orders){
     const orderSn=String(o.order_sn||""),items=(o.item_list||[]).map(item=>({itemId:String(item.item_id||""),modelId:String(item.model_id||"0"),itemName:String(item.item_name||""),modelName:String(item.model_name||""),itemSku:String(item.item_sku||""),variationSku:String(item.model_sku||""),quantity:Number(item.model_quantity_purchased??item.quantity_purchased)||0,unitPrice:Number(item.model_discounted_price??item.discounted_price??item.model_original_price??0),totalPrice:Number(item.model_discounted_price??item.discounted_price??0)*(Number(item.model_quantity_purchased??item.quantity_purchased)||0),productId:null,variantCode:"",variantName:"",quantityMultiplier:1,mappingStatus:"unmapped",allowStockDeduction:false}));
     const itemKeys=[...new Set(items.map(x=>x.itemId))];const maps=itemKeys.length?await db.collection("shopeeskumappings").find({shopId:sid,itemId:{$in:itemKeys},isActive:true}).toArray():[];
     const map=new Map(maps.map(x=>[x.itemId+"_"+String(x.modelId||"0"),x]));for(const it of items){const m=map.get(it.itemId+"_"+it.modelId);if(m){it.productId=m.productId||null;it.variantCode=String(m.variantCode||"");it.variantName=String(m.variantName||"");it.quantityMultiplier=Math.max(1,Number(m.quantityMultiplier)||1);it.mappingStatus=it.productId&&it.variantCode?"mapped":"unmapped";it.allowStockDeduction=it.mappingStatus==="mapped"&&m.allowStockDeduction===true;}}
     const doc={shopId:sid,orderSn,orderStatus:String(o.order_status||"").toUpperCase(),buyerUsername:String(o.buyer_username||""),buyerUserId:String(o.buyer_user_id||""),customerName:String(o.recipient_address?.name||o.buyer_username||"Khách Shopee"),recipientName:String(o.recipient_address?.name||""),recipientPhone:String(o.recipient_address?.phone||""),recipientAddress:String(o.recipient_address?.full_address||""),shippingCarrier:String(o.shipping_carrier||""),paymentMethod:String(o.payment_method||""),totalAmount:Number(o.total_amount||0),currency:String(o.currency||"VND"),createTime:o.create_time?new Date(Number(o.create_time)*1000):new Date(),updateTime:o.update_time?new Date(Number(o.update_time)*1000):new Date(),payTime:o.pay_time?new Date(Number(o.pay_time)*1000):null,items,rawData:o,stockStatus:"pending",stockDeducted:false,updatedAt:new Date()};
     await db.collection("shopeeorders").updateOne({shopId:sid,orderSn},{$set:doc,$setOnInsert:{createdAt:new Date()}},{upsert:true});shopSaved++;shopFetched++;
    }
    cursor=String(response.next_cursor||"");more=Boolean(response.more&&cursor);if(!more)break;
   }
   fetched+=shopFetched;saved+=shopSaved;run.shopResults.push({shopId:sid,fetched:shopFetched,saved:shopSaved,status:"success"});
  }catch(e){errors.push({shopId:String(shop.shopId),error:e.message});run.shopResults.push({shopId:String(shop.shopId),status:"failed",error:e.message});}}
  const status=errors.length?"partial":"completed",finishedAt=new Date();await db.collection("shopeeordersyncruns").updateOne({_id:runId},{$set:{status,finishedAt,fetched,saved,errorCount:errors.length,shopResults:run.shopResults,errors,message:errors.length?"Shopee sync completed with errors":"Shopee orders synced"}});return json({success:!errors.length,status,runId:String(runId),fetched,saved,errors},errors.length?207:200,headers);
 }


 if(path==="/api/shopee/rawdata-backfill/status"&&request.method==="GET"){const shopId=String(q.get("shopId")||"");if(!shopId)return json({success:false,message:"Thiếu shopId."},400,headers);return json({success:true,progress:await db.collection("shopeerawdatabackfills").findOne({shopId})},200,headers);}
 if(path==="/api/shopee/rawdata-backfill/start"&&request.method==="POST"){
  const shopId=String(body.shopId||""),fromDate=String(body.fromDate||""),toDate=String(body.toDate||"");if(!shopId||! /^\d{4}-\d{2}-\d{2}$/.test(fromDate)||! /^\d{4}-\d{2}-\d{2}$/.test(toDate))return json({success:false,message:"Vui lòng chọn shop và khoảng ngày hợp lệ."},400,headers);const fromTime=Math.floor(new Date(fromDate+"T00:00:00+07:00").getTime()/1000),toTime=Math.floor(new Date(toDate+"T23:59:59+07:00").getTime()/1000);if(!Number.isFinite(fromTime)||!Number.isFinite(toTime)||fromTime<=0||fromTime>toTime)return json({success:false,message:"Khoảng ngày không hợp lệ."},400,headers);const shop=await db.collection("shopeeshops").findOne({shopId,status:"connected"});if(!shop)return json({success:false,message:"Shop chưa kết nối hoặc không tồn tại."},404,headers);const old=await db.collection("shopeerawdatabackfills").findOne({shopId});if(old?.status==="running")return json({success:false,message:"Đang có tiến trình đồng bộ.",progress:old},409,headers);const now=new Date(),progress={shopId,status:"running",fromTime,toTime,windowFrom:fromTime,windowTo:Math.min(fromTime+15*86400-1,toTime),cursor:"",totalPages:0,scannedOrders:0,updatedOrders:0,createdOrders:0,missingDetails:0,lastError:"",startedAt:now,completedAt:null,lastRunAt:null,processingAt:null};await db.collection("shopeerawdatabackfills").updateOne({shopId},{$set:progress,$setOnInsert:{createdAt:now}},{upsert:true});return json({success:true,progress:await db.collection("shopeerawdatabackfills").findOne({shopId})},200,headers);
 }
 if(path==="/api/shopee/rawdata-backfill/run"&&request.method==="POST"){
  const shopId=String(body.shopId||q.get("shopId")||""),col=db.collection("shopeerawdatabackfills");if(!shopId)return json({success:false,message:"Thiếu shopId."},400,headers);let progress=await col.findOne({shopId});if(!progress)return json({success:false,message:"Chưa khởi tạo backfill."},404,headers);if(progress.status==="completed")return json({success:true,done:true,progress},200,headers);if(progress.status!=="running")return json({success:false,message:"Tiến trình không chạy."},409,headers);const locked=await col.findOneAndUpdate({shopId,status:"running",$or:[{processingAt:null},{processingAt:{$lt:new Date(Date.now()-10*60000)}}]},{$set:{processingAt:new Date()}},{returnDocument:"after"});if(!locked)return json({success:false,message:"Đang xử lý trang cho shop này."},409,headers);
  try{let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)throw new Error("Không tìm thấy shop.");if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);const list=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_list","GET",{time_range_field:"create_time",time_from:progress.windowFrom,time_to:progress.windowTo,page_size:50,cursor:String(progress.cursor||"")}),response=list.response||list,rows=response.order_list||[],sns=rows.map(x=>String(x.order_sn||"")).filter(Boolean);let details=[];if(sns.length){const detail=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_detail","GET",{order_sn_list:sns.slice(0,50).join(","),response_optional_fields:"buyer_user_id,buyer_username,recipient_address,item_list,pay_time,shipping_carrier,package_list"});details=detail.response?.order_list||detail.order_list||[];}
   const bySn=new Map(rows.map(x=>[String(x.order_sn),x]));let updated=0,created=0;for(const d of details){const orderSn=String(d.order_sn||"");if(!orderSn)continue;const summary=bySn.get(orderSn)||d,recipient=d.recipient_address||{},items=(d.item_list||[]).map(item=>({itemId:String(item.item_id||""),modelId:String(item.model_id||"0"),itemName:String(item.item_name||""),modelName:String(item.model_name||""),itemSku:String(item.item_sku||""),variationSku:String(item.model_sku||item.variation_sku||""),quantity:Math.max(1,Number(item.model_quantity_purchased||item.quantity_purchased||1)),unitPrice:Number(item.model_discounted_price||item.discounted_price||0),totalPrice:Number(item.model_discounted_price||item.discounted_price||0)*Math.max(1,Number(item.model_quantity_purchased||item.quantity_purchased||1))})),set={rawData:d,lastSyncedAt:new Date(),orderStatus:String(d.order_status||summary.order_status||""),createTime:d.create_time?new Date(Number(d.create_time)*1000):null,updateTime:d.update_time?new Date(Number(d.update_time)*1000):null,totalAmount:Number(d.total_amount||summary.total_amount||0),paymentMethod:String(d.payment_method||""),shippingCarrier:String(d.shipping_carrier||""),items};for(const [k,v] of Object.entries({buyerUserId:String(d.buyer_user_id||""),buyerUsername:String(d.buyer_username||""),recipientName:String(recipient.name||""),recipientPhone:String(recipient.phone||""),recipientAddress:String(recipient.full_address||""),recipientProvince:String(recipient.state||recipient.province||recipient.province_name||"")}))if(v)set[k]=v;const oldOrder=await db.collection("shopeeorders").findOne({shopId,orderSn});await db.collection("shopeeorders").updateOne({shopId,orderSn},{$set:set,$setOnInsert:{shopId,orderSn,stockStatus:"pending",stockDeducted:false,stockReserved:false,returnReceived:false,createdAt:new Date()}},{upsert:true});if(oldOrder)updated++;else created++;}
   const next={processingAt:null,cursor:response.more?String(response.next_cursor||""):"",totalPages:Number(progress.totalPages||0)+1,scannedOrders:Number(progress.scannedOrders||0)+rows.length,updatedOrders:Number(progress.updatedOrders||0)+updated,createdOrders:Number(progress.createdOrders||0)+created,missingDetails:Number(progress.missingDetails||0)+Math.max(0,rows.length-details.length),lastRunAt:new Date(),lastError:""};if(response.more&&!next.cursor)throw new Error("Shopee báo còn trang nhưng thiếu cursor.");if(!response.more){if(progress.windowTo>=progress.toTime){next.status="completed";next.completedAt=new Date();}else{next.windowFrom=progress.windowTo+1;next.windowTo=Math.min(next.windowFrom+15*86400-1,progress.toTime);next.cursor="";}}const saved=await col.findOneAndUpdate({shopId,status:"running"},{$set:next},{returnDocument:"after"});return json({success:true,done:saved?.status==="completed",progress:saved},200,headers);
  }catch(e){await col.updateOne({shopId},{$set:{processingAt:null,lastError:e.message,lastRunAt:new Date()}});return json({success:false,message:e.message},500,headers);}
 }


 if(path.startsWith("/api/shopee/orders/")&&path.endsWith("/waybill-data")&&request.method==="POST"){
  const m=path.match(/^\/api\/shopee\/orders\/([^/]+)\/waybill-data$/),shopId=String(body.shopId||q.get("shopId")||"").trim(),orderSn=decodeURIComponent(m?.[1]||"");if(!shopId||!orderSn)return json({success:false,message:"Thiếu shopId hoặc mã đơn."},400,headers);const order=await db.collection("shopeeorders").findOne({shopId,orderSn});if(!order)return json({success:false,message:"Không tìm thấy đơn."},404,headers);if(!["PROCESSED","SHIPPED","COMPLETED"].includes(String(order.orderStatus||"").toUpperCase()))return json({success:false,code:"ORDER_NOT_READY_FOR_WAYBILL",message:"Đơn chưa ở trạng thái được phép lấy vận đơn."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);const remote=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_detail","GET",{order_sn_list:orderSn,response_optional_fields:"package_list"}),rorder=(remote.response?.order_list||[]).find(x=>String(x.order_sn)===orderSn),packages=rorder?.package_list||[];if(!packages.length)throw new Error("Shopee chưa trả về thông tin kiện.");const requested=String(body.packageNumber||"");if(!requested&&packages.length>1)throw new Error("Đơn có nhiều kiện; cần chỉ định packageNumber.");const pkg=packages.find(x=>!requested||String(x.package_number)===requested);if(!pkg)throw new Error("Không tìm thấy packageNumber.");const packageNumber=String(pkg.package_number),pd=await workerShopeeShopCall(env,shop,"/api/v2/order/get_package_detail","GET",{package_number_list:packageNumber}),pinfo=(pd.response?.package_list||[]).find(x=>String(x.package_number)===packageNumber);if(!pinfo||pinfo.allow_self_design_awb!==true)throw new Error("Shopee không cho phép tự thiết kế vận đơn cho kiện này.");if(!pinfo.tracking_number)throw new Error("Kiện chưa có mã vận đơn.");const api=await workerShopeeShopCall(env,shop,"/api/v2/logistics/get_shipping_document_data_info","POST",{order_sn:orderSn,package_number}),data=api.response||api,info=data.shipping_document_info||data.shipping_document_info_list?.[0];if(!info)throw new Error(data.message||"Shopee không trả dữ liệu vận đơn.");return json({success:true,data:{orderSn,shopId,packageNumber,trackingNumber:String(info.tracking_number||pinfo.tracking_number),shopeeTrackingNumber:String(info.shopee_tracking_number||""),shippingCarrier:String(info.shipping_carrier||order.shippingCarrier||""),cod:Boolean(info.cod),codAmount:Number(info.cod_amount||0),orderWeight:Number(info.order_weight||0),deliverArea:String(info.deliver_area||""),createDate:String(info.create_date_ymd_sl||""),recipientSortCode:info.recipient_sort_code||{},senderSortCode:info.sender_sort_code||{},returnSortCode:info.return_sort_code||{},mutualCheck:info.mutual_check,preferredDeliveryOption:info.preferred_delivery_option,order:{orderSn,recipientName:order.recipientName,recipientPhone:order.recipientPhone,recipientAddress:order.recipientAddress,buyerUsername:order.buyerUsername,totalAmount:Number(order.totalAmount||0),paymentMethod:order.paymentMethod,shippingCarrier:order.shippingCarrier,items:(order.items||[]).map(x=>({itemName:x.itemName,variantName:x.variantName||x.modelName,sku:x.variationSku||x.itemSku,quantity:Number(x.quantity||0),unitPrice:Number(x.unitPrice||0)}))},senderAddressInfo:data.sender_address_info||info.sender_address_info||null,recipientAddressInfo:data.recipient_address_info||info.recipient_address_info||null},requestId:api.request_id||null},200,headers);
 }
 if(["/api/shopee/waybills/parameters","/api/shopee/waybills/create","/api/shopee/waybills/result","/api/shopee/waybills/download"].includes(path)&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),requested=Array.isArray(body.orderList)?body.orderList:[];if(!shopId||requested.length<1||requested.length>50)return json({success:false,message:"Chọn shop và từ 1 đến 50 kiện."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const resolved=[];for(const input of requested){const orderSn=String(input.orderSn||input.order_sn||""),packageNumber=String(input.packageNumber||input.package_number||"");if(!orderSn)throw new Error("Thiếu orderSn.");const local=await db.collection("shopeeorders").findOne({shopId,orderSn});if(!local)throw new Error("Không tìm thấy đơn "+orderSn+" trong shop.");if(!["PROCESSED","SHIPPED"].includes(String(local.orderStatus||"").toUpperCase()))throw new Error("Đơn "+orderSn+" chưa sẵn sàng in vận đơn.");const detail=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_detail","GET",{order_sn_list:orderSn,response_optional_fields:"package_list"}),remote=(detail.response?.order_list||[]).find(x=>String(x.order_sn)===orderSn),packs=remote?.package_list||[];if(!packs.length)throw new Error("Shopee chưa tạo kiện cho đơn "+orderSn);const selected=packageNumber?packs.filter(x=>String(x.package_number)===packageNumber):packs;if(!selected.length)throw new Error("Không tìm thấy packageNumber.");if(!packageNumber&&selected.length>1)throw new Error("Đơn "+orderSn+" có nhiều kiện, chỉ định packageNumber.");for(const pack of selected){const pn=String(pack.package_number),pd=await workerShopeeShopCall(env,shop,"/api/v2/order/get_package_detail","GET",{package_number_list:pn}),pinfo=(pd.response?.package_list||[]).find(x=>String(x.package_number)===pn),tracking=String(pinfo?.tracking_number||pack.tracking_number||"");if(!tracking)throw new Error("Kiện "+pn+" chưa có mã vận đơn.");resolved.push({order_sn:orderSn,package_number:pn,tracking_number:tracking,shippingDocumentType:String(input.shippingDocumentType||input.shipping_document_type||"")});}}
  const order_list=resolved.map(x=>({order_sn:x.order_sn,package_number:x.package_number}));if(path.endsWith("/parameters")){const result=await workerShopeeShopCall(env,shop,"/api/v2/logistics/get_shipping_document_parameter","POST",{order_list});const list=result.response?.result_list||[];return json({success:true,requestId:result.request_id||null,data:list.map(entry=>{const p=resolved.find(x=>x.order_sn===String(entry.order_sn)&&(!entry.package_number||x.package_number===String(entry.package_number)));return p?{...entry,tracking_number:p.tracking_number}:entry;})},200,headers);}
  if(path.endsWith("/create")){const param=await workerShopeeShopCall(env,shop,"/api/v2/logistics/get_shipping_document_parameter","POST",{order_list}),list=param.response?.result_list||[],payload=resolved.map(pkg=>{const p=list.find(x=>String(x.order_sn)===pkg.order_sn&&(!x.package_number||String(x.package_number)===pkg.package_number));if(p?.fail_error)throw new Error(p.fail_message||p.fail_error);const type=pkg.shippingDocumentType||p?.suggest_shipping_document_type,choices=p?.selectable_shipping_document_type||[];if(!type||choices.length&&!choices.includes(type))throw new Error("Loại vận đơn không hợp lệ cho đơn "+pkg.order_sn);return {...pkg,shipping_document_type:type};});const result=await workerShopeeShopCall(env,shop,"/api/v2/logistics/create_shipping_document","POST",{order_list:payload});return json({success:true,requestId:result.request_id||null,data:result.response?.result_list||[]},200,headers);}
  if(path.endsWith("/result")){const result=await workerShopeeShopCall(env,shop,"/api/v2/logistics/get_shipping_document_result","POST",{order_list});return json({success:true,requestId:result.request_id||null,data:result.response?.result_list||[]},200,headers);}
  const types=[...new Set(resolved.map(x=>x.shippingDocumentType).filter(Boolean))];if(types.length>1)throw new Error("Tải riêng các nhóm có loại vận đơn khác nhau.");const cfg=workerShopeeConfig(env),apiPath="/api/v2/logistics/download_shipping_document",ts=Math.floor(Date.now()/1000),sign=await workerShopeeSign(cfg.partnerId+apiPath+ts+shop.accessToken+shop.shopId,cfg.partnerKey),u=new URL(cfg.baseUrl+apiPath);for(const [k,v] of Object.entries({partner_id:cfg.partnerId,timestamp:ts,access_token:shop.accessToken,shop_id:shop.shopId,sign}))u.searchParams.set(k,String(v));const response=await workerShopeeFetch(env,u.toString(),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({order_list, ...(types[0]?{shipping_document_type:types[0]}:{})}),signal:AbortSignal.timeout(35000)}),type=response.headers.get("content-type")||"application/pdf";if(type.includes("application/json")){const error=await response.json().catch(()=>({}));return json({success:false,message:error.message||error.msg||error.error||"Shopee không tạo được vận đơn.",code:error.error||null,requestId:error.request_id||null},400,headers);}if(!response.ok)return json({success:false,message:"Tải vận đơn Shopee thất bại ("+response.status+")"},400,headers);const outHeaders=new Headers(headers);outHeaders.set("Content-Type",type);outHeaders.set("Content-Disposition","attachment; filename=shopee-waybills.pdf");return new Response(response.body,{status:200,headers:outHeaders});
 }


 if(path==="/api/shopee/revenue/overview"&&request.method==="GET"){const shopId=String(q.get("shopId")||q.get("shop_id")||"");if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);const params={};if(q.get("incomeStatus")!==null)params.income_status=Number(q.get("incomeStatus"));const result=await workerShopeeShopCall(env,shop,"/api/v2/payment/get_income_overview","GET",params);return json({success:true,shopId,data:result.response||result,syncedAt:new Date()},200,headers);}
 if(path==="/api/shopee/revenue/report"&&request.method==="GET"){
  const shopId=String(q.get("shopId")||q.get("shop_id")||""),from=String(q.get("from")||""),to=String(q.get("to")||"");if(!shopId||! /^\d{4}-\d{2}-\d{2}$/.test(from)||! /^\d{4}-\d{2}-\d{2}$/.test(to))return json({success:false,message:"shopId, from, to dạng YYYY-MM-DD là bắt buộc."},400,headers);const start=new Date(from+"T00:00:00Z"),end=new Date(to+"T00:00:00Z");if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||start>end||end-start>366*86400000)return json({success:false,message:"Khoảng ngày không hợp lệ hoặc vượt 366 ngày."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  async function incomePages(status,fromDate,toDate){let cursor="",list=[],loops=0;while(loops++<100){const params={income_status:status,page_size:100,cursor};if(status===1){params.date_from=fromDate;params.date_to=toDate;}const raw=await workerShopeeShopCall(env,shop,"/api/v2/payment/get_income_detail","GET",params),response=raw.response||raw,rows=response.list||[];list.push(...rows);const next=String(response.next_page?.cursor||"");if(!next||next===cursor)break;cursor=next;}return list;}
  const released=[];for(let d=new Date(start);d<=end;){const chunkEnd=new Date(Math.min(d.getTime()+13*86400000,end.getTime())),a=d.toISOString().slice(0,10),b=chunkEnd.toISOString().slice(0,10);released.push(...await incomePages(1,a,b));d=new Date(chunkEnd.getTime()+86400000);}const pending=await incomePages(2),merged=new Map();for(const row of [...pending,...released]){const sn=String(row.order_sn||"");if(sn&&(!merged.has(sn)||Number(row.income_status||0)===1))merged.set(sn,row);}const incomes=[...merged.values()],sns=incomes.map(x=>String(x.order_sn)),orders=sns.length?await db.collection("shopeeorders").find({shopId,orderSn:{$in:sns}}).toArray():[],orderMap=new Map(orders.map(x=>[x.orderSn,x])),transactions=sns.length?await db.collection("shopeestocktransactions").find({shopId,orderSn:{$in:sns},kind:{$in:["order_export","return_import"]},status:"completed"}).toArray():[],costMap=new Map();for(const tx of transactions){const current=costMap.get(tx.orderSn)||{exportedCostCny:0,returnedCostCny:0,hasExport:false,hasReturn:false};for(const a of tx.allocations||[]){const amount=Math.max(0,Number(a.qty||0))*Math.max(0,Number(a.unitCost||0));if(tx.kind==="order_export"){current.exportedCostCny+=amount;current.hasExport=true;}else{current.returnedCostCny+=amount;current.hasReturn=true;}}costMap.set(tx.orderSn,current);}
  const rows=[],escrowErrors=[];for(const income of incomes){const orderSn=String(income.order_sn),order=orderMap.get(orderSn),cost=costMap.get(orderSn)||{},incomeStatus=Number(income.income_status||0);let escrow={};try{const e=await workerShopeeShopCall(env,shop,"/api/v2/payment/get_escrow_detail","GET",{order_sn:orderSn});escrow=e.response||e;}catch(e){escrowErrors.push({orderSn,message:e.message});}const orderIncome=escrow.order_income||{},payout=Number(income.released_amount??income.estimated_escrow_amount??orderIncome.escrow_amount_after_adjustment??orderIncome.escrow_amount??0),netCost=Math.max(0,Number(cost.exportedCostCny||0)-Number(cost.returnedCostCny||0)),rate=Math.max(0,Number(env.CNY_VND_RATE||3650)),costVnd=netCost*rate,hasReturn=Boolean(cost.hasReturn||escrow.return_order_sn_list?.length),profitStatus=!cost.hasExport?"missing_stock_cost":hasReturn?"needs_return_reconciliation":incomeStatus===2?"pending_estimate":"calculated",profitVnd=cost.hasExport&&!hasReturn?payout-costVnd:null,fees=Object.fromEntries(Object.entries(orderIncome).filter(([k,v])=>/(fee|commission)/i.test(k)&&Number.isFinite(Number(v))).map(([k,v])=>[k,Number(v)])),row={shopId,orderSn,orderStatus:order?.orderStatus||"",orderDate:order?.createTime||null,buyerUsername:order?.buyerUsername||"",incomeStatus,currency:String(income.currency||"VND"),payoutAmount:payout,actualPayoutTime:income.actual_payout_time?new Date(Number(income.actual_payout_time)*1000):null,exportedCostCny:Number(cost.exportedCostCny||0),returnedCostCny:Number(cost.returnedCostCny||0),netCostCny:netCost,exchangeRate:rate,costVnd,profitVnd,profitStatus,feeBreakdown:fees,rawIncome:income,rawEscrow:escrow,syncedAt:new Date()};rows.push(row);await db.collection("shopeerevenuesnapshots").updateOne({shopId,orderSn},{$set:row,$setOnInsert:{createdAt:new Date()}},{upsert:true});}
  const summary={totalOrders:rows.length,payoutAmount:rows.reduce((s,x)=>s+x.payoutAmount,0),costVnd:rows.reduce((s,x)=>s+x.costVnd,0),profitVnd:rows.filter(x=>x.profitVnd!==null).reduce((s,x)=>s+x.profitVnd,0),calculated:rows.filter(x=>x.profitStatus==="calculated").length,pendingEstimate:rows.filter(x=>x.profitStatus==="pending_estimate").length,missingStockCost:rows.filter(x=>x.profitStatus==="missing_stock_cost").length,needsReturnReconciliation:rows.filter(x=>x.profitStatus==="needs_return_reconciliation").length};return json({success:true,shopId,period:{from,to},summary,exchangeRate:Number(env.CNY_VND_RATE||3650),pendingScope:"current",pendingNote:"Pending là trạng thái hiện tại của Shopee, không phải lịch sử Pending theo ngày.",escrowErrorCount:escrowErrors.length,escrowErrors,syncedAt:new Date(),items:rows},200,headers);
 }
 if(path==="/api/shopee/revenue/orders"&&request.method==="GET"){const shopId=String(q.get("shopId")||q.get("shop_id")||"");if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||50)),filter={shopId};if(q.get("status")!=="")filter.incomeStatus=Number(q.get("status"));if(q.get("profitStatus"))filter.profitStatus=String(q.get("profitStatus"));if(q.get("from")||q.get("to")){filter.actualPayoutTime={};if(q.get("from"))filter.actualPayoutTime.$gte=new Date(String(q.get("from"))+"T00:00:00Z");if(q.get("to"))filter.actualPayoutTime.$lte=new Date(String(q.get("to"))+"T23:59:59Z");}const [items,total]=await Promise.all([db.collection("shopeerevenuesnapshots").find(filter).sort({actualPayoutTime:-1,updatedAt:-1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("shopeerevenuesnapshots").countDocuments(filter)]);return json({success:true,items,total,page,limit,totalPages:Math.ceil(total/limit)},200,headers);}


 if(path==="/api/shopee/documents/revenue-chart"&&request.method==="GET"){
  const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  const [documentCount,detailed,statements]=await Promise.all([
    db.collection("shopeedocuments").countDocuments({shopId,status:{$in:["ready","downloaded"]}}),
    db.collection("shopeedocuments").find({shopId,kind:"income_report",status:{$in:["ready","downloaded"]}}).project({kind:1,periodKey:1,fileName:1,extractedText:1,conversionError:1}).sort({periodKey:1}).limit(120).toArray(),
    db.collection("shopeedocuments").find({shopId,kind:"income_statement",status:{$in:["ready","downloaded"]}}).project({kind:1,periodKey:1,fileName:1,extractedText:1,conversionError:1}).sort({periodKey:1}).limit(120).toArray()
  ]);
  const detailedParsed=detailed.map(doc=>({doc,result:workerExtractRevenueFromText(doc.extractedText,doc.periodKey)}));
  const statementParsed=statements.map(doc=>({doc,result:workerExtractStatementRevenue(doc.extractedText,doc.periodKey)}));
  const byMonth=new Map();
  const add=(month,key,result)=>{if(!result)return;const current=byMonth.get(month)||{month,detailedRevenue:0,statementRevenue:null,transactions:0,detailedFiles:0,statementFiles:0,difference:null};if(key==="detailed"){current.detailedRevenue+=result.total;current.transactions+=result.count;current.detailedFiles++;}else{current.statementRevenue=result.total;current.statementFiles++;}byMonth.set(month,current);};
  detailedParsed.forEach(x=>add(x.doc.periodKey,"detailed",x.result));statementParsed.forEach(x=>add(x.doc.periodKey,"statement",x.result));
  const months=[...byMonth.values()].sort((a,b)=>a.month.localeCompare(b.month)).map(x=>({...x,difference:x.statementRevenue===null?null:x.detailedFiles?x.detailedRevenue-x.statementRevenue:null}));
  const totalDetailedRevenue=months.reduce((sum,x)=>sum+x.detailedRevenue,0),totalStatementRevenue=months.filter(x=>x.statementRevenue!==null).reduce((sum,x)=>sum+x.statementRevenue,0);
  return json({success:true,data:{totalRevenue:totalDetailedRevenue,totalDetailedRevenue,totalStatementRevenue,months,documents:documentCount,detailedFiles:detailed.length,statementFiles:statements.length,parsedFiles:detailedParsed.filter(x=>x.result).length,parsedStatementFiles:statementParsed.filter(x=>x.result).length,unparsedFiles:[...detailedParsed.filter(x=>!x.result).map(x=>({kind:"income_report",periodKey:x.doc.periodKey,fileName:x.doc.fileName,reason:x.doc.conversionError||"Không nhận diện được cột doanh thu trong Excel."})),...statementParsed.filter(x=>!x.result).map(x=>({kind:"income_statement",periodKey:x.doc.periodKey,fileName:x.doc.fileName,reason:x.doc.conversionError||"Không nhận diện được dòng tổng doanh thu trong PDF; có thể PDF là bản scan hoặc cách trình bày khác."}))],source:"income_report+income_statement"}},200,headers);
 }

 if(path==="/api/shopee/documents"&&request.method==="GET"){const shopId=String(q.get("shopId")||q.get("shop_id")||"");if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);const filter={shopId};if(q.get("month"))filter.periodKey=String(q.get("month"));const data=await db.collection("shopeedocuments").find(filter).project({htmlContent:0,extractedText:0}).sort({periodKey:-1,kind:1}).limit(200).toArray();return json({success:true,data:data.map(x=>({...x,htmlAvailable:Boolean(x.htmlGeneratedAt&&!x.conversionError)}))},200,headers);}
 if(path==="/api/shopee/documents/sync"&&request.method==="POST"){const shopId=String(body.shopId||body.shop_id||""),month=String(body.month||"");if(!shopId||! /^\d{4}-(0[1-9]|1[0-2])$/.test(month))return json({success:false,message:"Chọn shop và tháng YYYY-MM hợp lệ."},400,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);const [year,m]=month.split("-").map(Number),from=Math.floor(Date.UTC(year,m-1,1)/1000-25200),to=Math.floor(Date.UTC(year,m,1)/1000-25200-1),range={from,to,periodFrom:new Date(from*1000),periodTo:new Date(to*1000)},results=[];for(const kind of ["income_statement","income_report"]){try{const old=await db.collection("shopeedocuments").findOne({shopId,kind,periodKey:month});if(old&&["ready","downloaded","requested","processing"].includes(old.status)){results.push({id:old._id,kind,status:old.status,remoteId:old.remoteId});continue;}const path=kind==="income_statement"?"/api/v2/payment/generate_income_statement":"/api/v2/payment/generate_income_report",params={release_time_from:from,release_time_to:to,...(kind==="income_statement"?{statement_type:2}:{})},raw=await workerShopeeShopCall(env,shop,path,"GET",params),data=raw.response||raw,id=data.id||data.income_statement_id||data.income_report_id;if(!id)throw new Error("Shopee không trả mã báo cáo.");const doc={shopId,kind,periodKey:month,periodFrom:range.periodFrom,periodTo:range.periodTo,remoteId:String(id),requestId:raw.request_id||"",status:"requested",remoteStatus:null,error:"",fileName:"",filePublicId:"",remoteFileLink:"",createdBy:String(auth.user._id||""),updatedAt:new Date()};await db.collection("shopeedocuments").updateOne({shopId,kind,periodKey:month},{$set:doc,$setOnInsert:{createdAt:new Date()}},{upsert:true});const saved=await db.collection("shopeedocuments").findOne({shopId,kind,periodKey:month});results.push({id:saved._id,kind,status:saved.status,remoteId:saved.remoteId});}catch(e){results.push({kind,status:"failed",error:e.message});}}
  const success=results.some(x=>x.status!=="failed");return json({success,message:success?"Đã gửi yêu cầu tạo báo cáo Shopee.":"Không tạo được báo cáo; kiểm tra quyền Finance/Payment.",data:results},success?202:400,headers);
 }
 const documentPoll=path.match(/^\/api\/shopee\/documents\/([^/]+)\/poll$/);if(documentPoll&&request.method==="POST"){const shopId=String(body.shopId||q.get("shopId")||"");if(!ObjectId.isValid(documentPoll[1]))return json({success:false,message:"ID chứng từ không hợp lệ."},400,headers);const doc=await db.collection("shopeedocuments").findOne({_id:new ObjectId(documentPoll[1]),shopId});if(!doc)return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);if(doc.filePublicId&&doc.htmlContent&&["ready","downloaded"].includes(doc.status))return json({success:true,data:doc},200,headers);let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);const statement=doc.kind==="income_statement",apiPath=statement?"/api/v2/payment/get_income_statement":"/api/v2/payment/get_income_report",params=statement?{income_statement_id:Number(doc.remoteId)}:{income_report_id:Number(doc.remoteId)},raw=await workerShopeeShopCall(env,shop,apiPath,"GET",params),data=raw.response||raw,status=Number(data.status),set={remoteStatus:Number.isFinite(status)?status:null,requestId:raw.request_id||doc.requestId,lastCheckedAt:new Date(),updatedAt:new Date()};if((status===2||status===3)&&data.file_link){set.status="ready";set.remoteFileLink=String(data.file_link);set.fileName=String(data.file_name||doc.kind+"_"+doc.periodKey+".zip");set.error="";}else if(status===1)set.status="processing";else if(status===4||status===0||data.error){set.status="failed";set.error=String(data.message||data.error||"Shopee báo trạng thái "+status);}else if(status===3){set.status="failed";set.error="Shopee báo hoàn tất nhưng thiếu file_link.";}else set.status="processing";await db.collection("shopeedocuments").updateOne({_id:doc._id},{$set:set});return json({success:true,data:await db.collection("shopeedocuments").findOne({_id:doc._id})},200,headers);}
 const documentDownload=path.match(/^\/api\/shopee\/documents\/([^/]+)\/download$/);if(documentDownload&&request.method==="GET"){if(!ObjectId.isValid(documentDownload[1]))return json({success:false,message:"ID chứng từ không hợp lệ."},400,headers);const shopId=String(q.get("shopId")||q.get("shop_id")||""),doc=await db.collection("shopeedocuments").findOne({_id:new ObjectId(documentDownload[1]),shopId});if(!doc)return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);if(!doc.remoteFileLink&&!doc.filePublicId)return json({success:false,message:"Chứng từ chưa tải hoàn tất từ Shopee."},409,headers);if(doc.remoteFileLink)return json({success:true,url:doc.remoteFileLink,fileName:doc.fileName},200,headers);return json({success:false,message:"File Cloudinary cũ chưa được hỗ trợ tải qua Worker."},501,headers);}
 const documentView=path.match(/^\/api\/shopee\/documents\/([^/]+)\/view$/);if(documentView&&request.method==="GET"){if(!ObjectId.isValid(documentView[1]))return json({success:false,message:"ID chứng từ không hợp lệ."},400,headers);const shopId=String(q.get("shopId")||q.get("shop_id")||""),doc=await db.collection("shopeedocuments").findOne({_id:new ObjectId(documentView[1]),shopId});if(!doc)return json({success:false,message:"Không tìm thấy chứng từ."},404,headers);if(doc.htmlContent&&["ready","downloaded"].includes(doc.status))return json({success:true,data:{kind:doc.kind,periodKey:doc.periodKey,fileName:doc.fileName,htmlContent:doc.htmlContent,extractedText:doc.extractedText,htmlGeneratedAt:doc.htmlGeneratedAt}},200,headers);return json({success:false,message:"Worker chưa có bộ chuyển đổi PDF/Excel/ZIP sang HTML preview. Có thể tải file gốc từ Shopee."},422,headers);}

 if(path==="/api/shopee/orders/sync"&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),from=Number(body.timeFrom),to=Number(body.timeTo);if(!shopId||!Number.isFinite(from)||!Number.isFinite(to)||from<=0||to<from)return json({success:false,message:"Vui lòng cung cấp shopId và khoảng thời gian hợp lệ."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop Shopee."},404,headers);
  if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const p="/api/v2/order/get_order_list",pageSize=Math.min(100,Math.max(1,Number(body.pageSize)||50)),params={time_range_field:String(body.timeRangeField||"create_time"),time_from:from,time_to:to,page_size:pageSize,cursor:String(body.cursor||""),order_status:body.orderStatus||undefined};
  const result=await workerShopeeShopCall(env,shop,p,"GET",params);return json({success:true,data:result},200,headers);
 }
 if(path==="/api/shopee/orders/:detail"||/^\/api\/shopee\/orders\/[^/]+$/.test(path)&&request.method==="GET"){
  const m=path.match(/^\/api\/shopee\/orders\/([^/]+)$/);if(!m)return json({success:false,message:"Đường dẫn không hợp lệ"},400,headers);
  const shopId=String(q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId"},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);
  if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const data=await workerShopeeShopCall(env,shop,"/api/v2/order/get_order_detail","GET",{order_sn_list:decodeURIComponent(m[1]),response_optional_fields:"buyer_user_id,buyer_username,recipient_address,item_list,pay_time,shipping_carrier,package_list,invoice_data"});
  return json({success:true,data},200,headers);
 }

 if(path==="/api/shopee/management/products"&&request.method==="GET"){
  const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop Shopee."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const page=Math.max(1,Number(q.get("page"))||1),pageSize=Math.min(100,Math.max(1,Number(q.get("pageSize"))||20)),status=String(q.get("status")||"NORMAL");
  const list=await workerShopeeShopCall(env,shop,"/api/v2/product/get_item_list","GET",{offset:String((page-1)*pageSize),page_size:pageSize,item_status:[status]});
  const response=list.response||list,ids=(response.item||response.item_list||[]).map(x=>x.item_id).filter(Boolean);
  let details=[];if(ids.length) {const base=await workerShopeeShopCall(env,shop,"/api/v2/product/get_item_base_info","GET",{item_id_list:ids.join(","),response_optional_fields:"item_sku,price_info,stock_info_v2,model,has_model,category_id,image"});details=base.response?.item_list||base.item_list||[];}
  const keyword=String(q.get("keyword")||"").toLowerCase(),data=details.map(item=>({itemId:String(item.item_id),itemName:item.item_name||"",itemSku:item.item_sku||"",itemStatus:item.item_status||status,categoryId:String(item.category_id||""),hasModel:Boolean(item.has_model),image:item.image?.image_url_list?.[0]||"",images:item.image?.image_url_list||[],originalPrice:Number(item.price_info?.[0]?.original_price||0),currentPrice:Number(item.price_info?.[0]?.current_price||0),stock:Number(item.stock_info_v2?.summary_info?.total_available_stock||0),reservedStock:Number(item.stock_info_v2?.summary_info?.total_reserved_stock||0),models:item.model||[]}));
  const filtered=keyword?data.filter(x=>x.itemName.toLowerCase().includes(keyword)||x.itemSku.toLowerCase().includes(keyword)||x.itemId.includes(keyword)):data;
  return json({success:true,source:"shopee_live",data:filtered,pagination:{page,pageSize,total:Number(response.total||data.length),totalPages:Math.ceil(Number(response.total||data.length)/pageSize),hasMore:Boolean(response.has_next_page),nextOffset:response.next_offset||""},requestId:list.request_id||null},200,headers);
 }
 const liveProduct=path.match(/^\/api\/shopee\/management\/products\/([^/]+)(?:\/(prices|stock))?$/);
 if(liveProduct&&!liveProduct[2]&&request.method==="GET"){
  const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const data=await workerShopeeShopCall(env,shop,"/api/v2/product/get_item_base_info","GET",{item_id_list:liveProduct[1],response_optional_fields:"item_sku,price_info,stock_info_v2,model,has_model,category_id,image,description,weight,dimension"});
  const item=data.response?.item_list?.[0]||data.item_list?.[0];if(!item)return json({success:false,message:"Không tìm thấy sản phẩm Shopee."},404,headers);
  if(item.has_model){const models=await workerShopeeShopCall(env,shop,"/api/v2/product/get_model_list","GET",{item_id:Number(liveProduct[1])});item.models=models.response?.model||models.model||[];}
  return json({success:true,source:"shopee_live",data:item},200,headers);
 }
 if(liveProduct&&request.method==="PUT"){
  const shopId=String(body.shopId||q.get("shopId")||"").trim();if(!shopId)return json({success:false,message:"Thiếu shopId."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  let apiPath,payload;
  if(path.endsWith("/prices")){apiPath="/api/v2/product/update_price";payload={item_id:Number(liveProduct[1]),price_list:body.priceList};if(!Array.isArray(payload.price_list)||!payload.price_list.length)return json({success:false,message:"priceList phải là mảng có dữ liệu."},400,headers);}
  else if(path.endsWith("/stock")){apiPath="/api/v2/product/update_stock";payload={item_id:Number(liveProduct[1]),stock_list:body.stockList};if(!Array.isArray(payload.stock_list)||!payload.stock_list.length)return json({success:false,message:"stockList phải là mảng có dữ liệu."},400,headers);for(const s of payload.stock_list)for(const seller of s.seller_stock||[])if(!Number.isInteger(Number(seller.stock))||Number(seller.stock)<0)return json({success:false,message:"Tồn kho phải là số nguyên không âm."},400,headers);}
  else {apiPath="/api/v2/product/update_item";payload={item_id:Number(liveProduct[1])};for(const k of ["item_name","description","weight","dimension"])if(body[k]!==undefined)payload[k]=body[k];if(!Object.keys(payload).some(k=>k!=="item_id"))return json({success:false,message:"Không có trường cập nhật."},400,headers);}
  const result=await workerShopeeShopCall(env,shop,apiPath,"POST",payload);return json({success:true,message:"Đã gửi cập nhật lên Shopee.",data:result},200,headers);
 }

 if(path==="/api/shopee/stock-sync/status"&&request.method==="GET"){const settings=await db.collection("shopeestocksyncsettings").findOne({_id:"global"})||{_id:"global",enabled:false,intervalMinutes:5,maxRetries:3,retryDelayMs:2000,safetyBuffer:0},latestLog=await db.collection("shopeestocksynclogs").find({}).sort({createdAt:-1}).limit(1).next();return json({success:true,data:{settings,isRunning:false,latestLog}},200,headers);}
 if(path==="/api/shopee/stock-sync/run"&&request.method==="POST"||path==="/api/shopee/stock-sync/run-selected"&&request.method==="POST"){
  const selected=path.endsWith("run-selected"),shopId=String(body.shopId||"").trim(),itemIds=Array.isArray(body.itemIds)?[...new Set(body.itemIds.map(String))]:[];if(selected&&(!shopId||!itemIds.length||itemIds.length>100))return json({success:false,message:"Chọn shop và từ 1 đến 100 sản phẩm."},400,headers);
  const setting=await db.collection("shopeestocksyncsettings").findOne({_id:"global"})||{safetyBuffer:0,maxRetries:3,retryDelayMs:2000},filter={isActive:true};if(shopId)filter.shopId=shopId;if(selected)filter.itemId={$in:itemIds};if(selected)filter.allowStockDeduction=true;
  const mappings=await db.collection("shopeeskumappings").find(filter).toArray();if(!mappings.length)return json({success:false,message:shopId?"Shop này chưa có SKU mapping đang hoạt động để đồng bộ.":"Chưa có SKU mapping đang hoạt động để đồng bộ tồn kho."},409,headers);const logId=new ObjectId(),startedAt=new Date(),results=[];await db.collection("shopeestocksynclogs").insertOne({_id:logId,trigger:selected?"manual_selected":"manual",status:"running",startedAt,createdAt:startedAt,totalCount:mappings.length,results:[]});
  let successCount=0,unchangedCount=0,failedCount=0;for(const mapping of mappings){const result={shopId:String(mapping.shopId),itemId:String(mapping.itemId),modelId:String(mapping.modelId||"0"),status:"pending",processedAt:new Date()};try{const shop=await db.collection("shopeeshops").findOne({shopId:String(mapping.shopId)});if(!shop)throw new Error("Không tìm thấy shop Shopee.");const productId=ObjectId.isValid(String(mapping.productId))?new ObjectId(String(mapping.productId)):mapping.productId,product=await db.collection("products").findOne({_id:productId});if(!product)throw new Error("Không tìm thấy sản phẩm nội bộ.");const variant=(product.variants||[]).find(v=>String(v.variantCode||"")===String(mapping.variantCode||""));if(!variant)throw new Error("Không tìm thấy variantCode trong sản phẩm.");const shopeeSku=String(mapping.variationSku||mapping.itemSku||"").trim().toUpperCase(),localSku=String(variant.sku||"").trim().toUpperCase();if(!shopeeSku||!localSku||shopeeSku!==localSku)throw new Error("SKU không khớp Shopee/nội bộ; bỏ qua đồng bộ tồn an toàn.");let liveShop=shop;if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)liveShop=await workerShopeeRefresh(env,db,String(mapping.shopId));const base=await workerShopeeShopCall(env,liveShop,"/api/v2/product/get_item_base_info","GET",{item_id_list:String(mapping.itemId),response_optional_fields:"item_sku,model,has_model,stock_info_v2"}),item=base.response?.item_list?.[0];if(!item)throw new Error("Không tìm thấy sản phẩm live Shopee.");const hasModel=Boolean(item.has_model);if(hasModel){const models=await workerShopeeShopCall(env,liveShop,"/api/v2/product/get_model_list","GET",{item_id:Number(mapping.itemId)}),list=models.response?.model||[],found=list.find(x=>String(x.model_id)===String(mapping.modelId||"0"));if(!found)throw new Error("modelId không tồn tại ở Shopee.");}
    const buffer=Math.max(0,Math.floor(Number(setting.safetyBuffer)||0)),multiplier=Math.max(1,Math.floor(Number(mapping.quantityMultiplier)||1)),available=Math.max(0,Math.floor(Number(variant.qty||0)-Number(variant.reservedQty||0)-buffer)),targetQty=Math.floor(available/multiplier),payload={item_id:Number(mapping.itemId),stock_list:[{model_id:hasModel?Number(mapping.modelId||"0"):0,seller_stock:[{stock:targetQty}]}]},updated=await workerShopeeShopCall(env,liveShop,"/api/v2/product/update_stock","POST",payload),failure=updated.response?.failure_list?.[0]||updated.failure_list?.[0];if(failure)throw new Error(failure.failed_reason||failure.fail_message||"Shopee từ chối cập nhật tồn.");result.status="success";result.targetQty=targetQty;result.requestId=updated.request_id||null;successCount++;
   }catch(e){result.status="failed";result.message=e.message;failedCount++;}results.push(result);}
  const status=failedCount===0?"success":successCount?"partial":"failed",finishedAt=new Date();await db.collection("shopeestocksynclogs").updateOne({_id:logId},{$set:{status,finishedAt,durationMs:finishedAt-startedAt,totalCount:mappings.length,successCount,unchangedCount,failedCount,results}});await db.collection("shopeestocksyncsettings").updateOne({_id:"global"},{$set:{lastRunAt:startedAt,lastRunStatus:status,lastError:failedCount?failedCount+"/"+mappings.length+" mapping thất bại.":"",updatedAt:finishedAt},$setOnInsert:{_id:"global"}},{upsert:true});return json({success:failedCount===0,status,logId:String(logId),totalCount:mappings.length,successCount,unchangedCount,failedCount,results},failedCount?207:200,headers);
 }
 if(path==="/api/shopee/auto-stock/run"&&request.method==="POST"||path==="/api/shopee/auto-stock/process-selected"&&request.method==="POST"){
  const selected=path.endsWith("process-selected"),internalCron=Boolean(env.JWT_SECRET)&&request.headers.get("x-worker-internal-cron")===env.JWT_SECRET,orderSns=Array.isArray(body.orderSns)?[...new Set(body.orderSns.map(String))]:[];
  if(selected&&(!orderSns.length||orderSns.length>100))return json({success:false,message:"Chọn từ 1 đến 100 mã đơn."},400,headers);
  const settings=await db.collection("shopeeautostocksettings").findOne({_id:"SHOPEE_AUTO_STOCK"})||{batchSize:100};
  const filter={orderStatus:{$in:["READY_TO_SHIP","PROCESSED","COMPLETED","CANCELLED"]}};
  if(selected)filter.orderSn={$in:orderSns};
  const candidates=await db.collection("shopeeorders").find(filter).sort({createTime:1}).limit(Math.min(500,Math.max(1,Number(settings.batchSize)||100))).toArray();
  const orders=candidates.filter(order=>{
   const status=String(order.orderStatus||"").toUpperCase();
   if(status==="COMPLETED")return order.stockDeducted!==true;
   if(status==="CANCELLED")return order.stockReserved===true&&order.stockDeducted!==true;
   return order.stockReserved!==true&&order.stockDeducted!==true;
  });
  const results=[];
  for(const order of orders){
   const status=String(order.orderStatus||"").toUpperCase();
   const action=status==="COMPLETED"?"deduct":status==="CANCELLED"?"release":"reserve";
   const actionRequest=new Request(new URL("/api/shopee/orders/"+encodeURIComponent(order.orderSn)+"/stock/"+action,url.origin).toString(),{
    method:"POST",
    headers:{authorization:request.headers.get("authorization")||"","x-worker-internal-cron":request.headers.get("x-worker-internal-cron")||"","content-type":"application/json"},
    body:JSON.stringify({shopId:order.shopId})
   });
   try{
    const response=await handleShopeeStockActions(actionRequest,env,db,headers,new URL(actionRequest.url),client);
    const data=await response.json().catch(()=>({success:false,message:"Không đọc được phản hồi Worker"}));
    results.push({shopId:order.shopId,orderSn:order.orderSn,orderStatus:status,action,success:response.ok&&data.success===true,message:data.message||data.error||"",errors:data.errors||[]});
   }catch(error){results.push({shopId:order.shopId,orderSn:order.orderSn,orderStatus:status,action,success:false,message:error?.message||String(error)});}
  }
  const succeeded=results.filter(x=>x.success).length,failed=results.length-succeeded,counts={reserved:results.filter(x=>x.action==="reserve"&&x.success).length,deducted:results.filter(x=>x.action==="deduct"&&x.success).length,released:results.filter(x=>x.action==="release"&&x.success).length};
  const finishedAt=new Date(),log={startedAt:finishedAt,finishedAt,trigger:selected?"manual_selected":internalCron?"worker_cron":"manual",status:failed?(succeeded?"partial":"failed"):"success",totalCount:results.length,successCount:succeeded,failedCount:failed,...counts,results};
  await db.collection("shopeeautostockjoblogs").insertOne(log);
  await db.collection("shopeeautostocksettings").updateOne({_id:"SHOPEE_AUTO_STOCK"},{$set:{lastRunAt:finishedAt,lastRunStatus:log.status,lastStats:{total:results.length,success:succeeded,failed,...counts},lastError:failed?results.filter(x=>!x.success).slice(0,20).map(x=>x.orderSn+": "+x.message).join(" | "):""}},{upsert:true});
  return json({success:failed===0,...log},failed?207:200,headers);
 }

 if(path==="/api/shopee/stock-sync/settings"&&request.method==="GET"){
  let setting=await db.collection("shopeestocksyncsettings").findOne({_id:"global"});if(!setting){const doc={_id:"global",enabled:false,intervalMinutes:5,maxRetries:3,retryDelayMs:2000,safetyBuffer:0};await db.collection("shopeestocksyncsettings").updateOne({_id:"global"},{$setOnInsert:doc},{upsert:true});setting=await db.collection("shopeestocksyncsettings").findOne({_id:"global"});}return json({success:true,data:setting},200,headers);
 }
 if(path==="/api/shopee/stock-sync/settings"&&request.method==="PUT"){
  const set={updatedAt:new Date()};for(const k of ["enabled","intervalMinutes","maxRetries","retryDelayMs","safetyBuffer"])if(body[k]!==undefined)set[k]=body[k];if(set.enabled!==undefined&&typeof set.enabled!=="boolean")return json({success:false,message:"enabled phải là boolean."},400,headers);if(set.intervalMinutes!==undefined&&![5,10,15,30,60].includes(Number(set.intervalMinutes)))return json({success:false,message:"Chu kỳ phải từ 5 đến 60 phút."},400,headers);for(const k of ["maxRetries","retryDelayMs","safetyBuffer"])if(set[k]!==undefined&&(!Number.isFinite(Number(set[k]))||Number(set[k])<0))return json({success:false,message:k+" không hợp lệ."},400,headers);const r=await db.collection("shopeestocksyncsettings").findOneAndUpdate({_id:"global"},{$set:set,$setOnInsert:{_id:"global"}},{upsert:true,returnDocument:"after"});return json({success:true,data:r},200,headers);
 }
 if(path==="/api/shopee/stock-sync/history"&&request.method==="GET"){const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={};if(q.get("status"))filter.status=String(q.get("status"));const [data,total]=await Promise.all([db.collection("shopeestocksynclogs").find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("shopeestocksynclogs").countDocuments(filter)]);return json({success:true,data:{data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}}},200,headers);}
 if(path==="/api/shopee/notifications"&&request.method==="GET"){const limit=Math.min(100,Math.max(1,Number(q.get("limit"))||50)),data=await db.collection("shopeeordernotifications").find({}).sort({notifiedAt:-1}).limit(limit).toArray(),unreadCount=await db.collection("shopeeordernotifications").countDocuments({read:false});return json({success:true,notifications:data,unreadCount},200,headers);}
 const notificationRead=path.match(/^\/api\/shopee\/notifications\/([^/]+)\/read$/);if(notificationRead&&request.method==="PATCH"){if(!ObjectId.isValid(notificationRead[1]))return json({success:false,message:"ID thông báo không hợp lệ."},400,headers);const r=await db.collection("shopeeordernotifications").findOneAndUpdate({_id:new ObjectId(notificationRead[1])},{$set:{read:true}},{returnDocument:"after"});return r?json({success:true,notification:r},200,headers):json({success:false,message:"Không tìm thấy thông báo."},404,headers);}
 if(path==="/api/shopee/notifications/read-all"&&request.method==="PATCH"){await db.collection("shopeeordernotifications").updateMany({read:false},{$set:{read:true}});return json({success:true},200,headers);}


 if(path==="/api/shopee/reviews/all"&&request.method==="GET"){const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);const filter={shopId};if(q.get("rating"))filter.rating=Number(q.get("rating"));if(q.get("itemId"))filter.itemId=String(q.get("itemId"));if(q.get("keyword"))filter.$or=[{content:{$regex:workerEscapeRegex(q.get("keyword")),$options:"i"}},{customerName:{$regex:workerEscapeRegex(q.get("keyword")),$options:"i"}}];const data=await db.collection("shopeereviews").find(filter).sort({createdAt:-1}).limit(5000).toArray();return json({success:true,data,total:data.length,source:"saved_reviews"},200,headers);}
 if(path==="/api/shopee/reviews/suggest"&&request.method==="POST"){const shopId=String(body.shopId||"").trim(),rating=Number(body.rating),review=body.review||{},templates=await db.collection("shopeereviewtemplates").find({shopId,rating,isActive:true}).sort({isDefault:-1,createdAt:-1}).toArray();if(!shopId||!Number.isInteger(rating)||rating<1||rating>5)return json({success:false,message:"shopId và rating 1–5 hợp lệ là bắt buộc."},400,headers);const t=templates.find(x=>x.isDefault)||templates[0];if(!t)return json({success:true,content:"",templateId:null,message:"Chưa có mẫu đang bật cho đánh giá "+rating+" sao."},200,headers);let content=String(t.content||"");for(const [k,v] of Object.entries({"{shopName}":String(body.shopName||"Nhật Khang Bike"),"{productName}":String(review.productName||review.itemName||"sản phẩm"),"{customerName}":String(review.customerName||"bạn")}))content=content.split(k).join(v);return json({success:true,content,templateId:String(t._id),templateName:t.name},200,headers);}

 if(path==="/api/shopee/reviews"&&request.method==="GET"){
  const shopId=String(q.get("shopId")||q.get("shop_id")||"").trim();if(!shopId)return json({success:false,message:"Vui lòng chọn gian hàng Shopee."},400,headers);
  const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||100)),filter={shopId};if(q.get("itemId"))filter.itemId=String(q.get("itemId"));if(q.get("rating"))filter.rating=Number(q.get("rating"));if(q.get("replyStatus")==="unanswered")filter.hasReply={$ne:true};
  const [data,total]=await Promise.all([db.collection("shopeereviews").find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("shopeereviews").countDocuments(filter)]);return json({success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}},200,headers);
 }
 if(path==="/api/shopee/reviews/templates"&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim(),rating=Number(body.rating),name=String(body.name||"").trim(),content=String(body.content||"").trim();if(!shopId||!name||!content||!Number.isInteger(rating)||rating<1||rating>5)return json({success:false,message:"Nhập shopId, rating 1–5, tên và nội dung mẫu."},400,headers);
  const col=db.collection("shopeereviewtemplates"),now=new Date();if(body.isDefault)await col.updateMany({shopId,rating},{$set:{isDefault:false,updatedAt:now}});const doc={shopId,rating,name,content,isDefault:Boolean(body.isDefault),isActive:body.isActive!==false,createdAt:now,updatedAt:now};const r=await col.insertOne(doc);return json({success:true,data:{...doc,_id:r.insertedId}},201,headers);
 }
 const reviewTemplate=path.match(/^\/api\/shopee\/reviews\/templates\/([^/]+)$/);if(reviewTemplate&&["PUT","DELETE"].includes(request.method)){
  if(!ObjectId.isValid(reviewTemplate[1]))return json({success:false,message:"ID mẫu không hợp lệ."},400,headers);const id=new ObjectId(reviewTemplate[1]),col=db.collection("shopeereviewtemplates");if(request.method==="DELETE"){const r=await col.deleteOne({_id:id});return r.deletedCount?json({success:true},200,headers):json({success:false,message:"Không tìm thấy mẫu."},404,headers);}
  const old=await col.findOne({_id:id});if(!old)return json({success:false,message:"Không tìm thấy mẫu."},404,headers);const set={updatedAt:new Date()};for(const k of ["name","content","isDefault","isActive","rating"])if(body[k]!==undefined)set[k]=body[k];if(set.rating!==undefined&&(!Number.isInteger(Number(set.rating))||Number(set.rating)<1||Number(set.rating)>5))return json({success:false,message:"rating phải từ 1 đến 5."},400,headers);if(set.isDefault)await col.updateMany({shopId:old.shopId,rating:Number(set.rating??old.rating),_id:{$ne:id}},{$set:{isDefault:false,updatedAt:new Date()}});const r=await col.findOneAndUpdate({_id:id},{$set:set},{returnDocument:"after"});return json({success:true,data:r},200,headers);
 }
 if(path==="/api/shopee/reviews/auto-reply/settings"&&request.method==="PUT"){
  const set={updatedAt:new Date()};for(const k of ["enabled","intervalMinutes","maxRepliesPerRun","delayBetweenRepliesMs"])if(body[k]!==undefined)set[k]=body[k];if(set.enabled!==undefined&&typeof set.enabled!=="boolean")return json({success:false,message:"enabled phải là boolean."},400,headers);if(set.intervalMinutes!==undefined&&(!Number.isFinite(Number(set.intervalMinutes))||Number(set.intervalMinutes)<1||Number(set.intervalMinutes)>1440))return json({success:false,message:"intervalMinutes từ 1 đến 1440."},400,headers);if(set.maxRepliesPerRun!==undefined&&(!Number.isInteger(Number(set.maxRepliesPerRun))||Number(set.maxRepliesPerRun)<1||Number(set.maxRepliesPerRun)>100))return json({success:false,message:"maxRepliesPerRun từ 1 đến 100."},400,headers);if(set.delayBetweenRepliesMs!==undefined&&(!Number.isFinite(Number(set.delayBetweenRepliesMs))||Number(set.delayBetweenRepliesMs)<1000))return json({success:false,message:"delayBetweenRepliesMs tối thiểu 1000."},400,headers);const r=await db.collection("shopeeautoreviewsettings").findOneAndUpdate({_id:"global"},{$set:set,$setOnInsert:{_id:"global",enabled:false,intervalMinutes:15,maxRepliesPerRun:10,delayBetweenRepliesMs:3000,lastStatus:"idle"}},{upsert:true,returnDocument:"after"});return json({success:true,data:r},200,headers);
 }
 if(["/api/shopee/reviews/auto-reply/enable","/api/shopee/reviews/auto-reply/disable"].includes(path)&&request.method==="POST"){const enabled=path.endsWith("/enable"),r=await db.collection("shopeeautoreviewsettings").findOneAndUpdate({_id:"global"},{$set:{enabled,updatedAt:new Date()},$setOnInsert:{_id:"global",intervalMinutes:15,maxRepliesPerRun:10,delayBetweenRepliesMs:3000}},{upsert:true,returnDocument:"after"});return json({success:true,message:enabled?"Đã bật tự động trả lời đánh giá Shopee.":"Đã tắt tự động trả lời đánh giá Shopee.",data:r},200,headers);}
 if(path==="/api/shopee/reviews/auto-reply/history"&&request.method==="GET"){const page=Math.max(1,Number(q.get("page"))||1),limit=Math.min(100,Math.max(1,Number(q.get("limit"))||20)),filter={};if(q.get("shopId"))filter.shopId=String(q.get("shopId"));if(q.get("status"))filter.status=String(q.get("status"));const [data,total]=await Promise.all([db.collection("shopeereviewreplylogs").find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray(),db.collection("shopeereviewreplylogs").countDocuments(filter)]);return json({success:true,data,pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}},200,headers);}

 if(path==="/api/shopee/reviews/reply"&&request.method==="POST"){
  const shopId=String(body.shopId||body.shop_id||"").trim(),commentId=String(body.commentId||body.comment_id||"").trim(),comment=String(body.comment||"").trim();if(!shopId||!commentId||!comment)return json({success:false,message:"Thiếu shopId, commentId hoặc nội dung trả lời."},400,headers);if(comment.length>500)return json({success:false,message:"Nội dung trả lời tối đa 500 ký tự."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId});if(!shop)return json({success:false,message:"Không tìm thấy shop."},404,headers);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const result=await workerShopeeReplyComment(env,shop,[{comment_id:Number(commentId),comment}]);const list=result.response?.result_list||result.result_list||[],item=list.find(x=>String(x.comment_id)===commentId)||list[0];if(item?.fail_error||item?.fail_message)return json({success:false,message:item.fail_message||item.fail_error},400,headers);
  const now=new Date();await db.collection("shopeereviews").updateOne({shopId,commentId},{$set:{hasReply:true,reply:comment,replyAt:now,updatedAt:now}});await db.collection("shopeereviewreplylogs").insertOne({shopId,commentId,comment,reply:comment,status:"sent",createdAt:now,updatedAt:now,source:"manual",rawData:result});return json({success:true,message:"Đã gửi phản hồi lên Shopee.",data:result},200,headers);
 }
 if(path==="/api/shopee/reviews/auto-reply/run"&&request.method==="POST"){
  const setting=await db.collection("shopeeautoreviewsettings").findOne({_id:"global"});if(!setting?.enabled)return json({success:false,message:"Vui lòng bật tự động trả lời trước."},400,headers);
  const shopFilter=body.shopId?{shopId:String(body.shopId)}:{},shops=await db.collection("shopeeshops").find(shopFilter).toArray(),max=Math.min(100,Math.max(1,Number(setting.maxRepliesPerRun)||10)),delay=Math.max(1000,Number(setting.delayBetweenRepliesMs)||3000),results=[];let replied=0,failed=0,scanned=0;
  for(let shop of shops){try{const sid=String(shop.shopId);if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,sid);const reviews=await db.collection("shopeereviews").find({shopId:sid,hasReply:{$ne:true},reply:{$in:[null,""]}}).sort({createdAt:1}).limit(max-replied).toArray();for(const review of reviews){if(replied>=max)break;scanned++;const rating=Number(review.rating)||5,templates=await db.collection("shopeereviewtemplates").find({shopId:sid,rating,isActive:true}).sort({isDefault:-1,createdAt:-1}).toArray(),template=templates.find(x=>x.isDefault)||templates[0];if(!template){results.push({shopId:sid,commentId:String(review.commentId||review.comment_id||""),status:"skipped",message:"Không có template đang bật"});continue;}
    let content=String(template.content||"");const values={"{customerName}":String(review.customerName||review.buyerUsername||"Quý khách"),"{rating}":String(rating),"{productName}":String(review.itemName||review.productName||""),"{shopName}":String(shop.shopName||shop.shop_name||sid),"{orderSn}":String(review.orderSn||"")};for(const [k,v] of Object.entries(values))content=content.split(k).join(v);content=content.trim();if(!content||content.length>500){failed++;results.push({shopId:sid,commentId:String(review.commentId||""),status:"failed",message:"Template trống hoặc vượt 500 ký tự"});continue;}
    try{const commentId=String(review.commentId||review.comment_id||"");const api=await workerShopeeReplyComment(env,shop,[{comment_id:Number(commentId),comment:content}]);const list=api.response?.result_list||api.result_list||[],item=list.find(x=>String(x.comment_id)===commentId)||list[0];if(item?.fail_error||item?.fail_message)throw new Error(item.fail_message||item.fail_error);const now=new Date();await db.collection("shopeereviews").updateOne({_id:review._id},{$set:{hasReply:true,reply:content,replyAt:now,updatedAt:now}});await db.collection("shopeereviewreplylogs").insertOne({shopId:sid,commentId,comment:content,reply:content,status:"sent",createdAt:now,updatedAt:now,source:"auto",templateId:template._id,rawData:api});replied++;results.push({shopId:sid,commentId,status:"sent"});await new Promise(resolve=>setTimeout(resolve,delay));}catch(e){failed++;await db.collection("shopeereviewreplylogs").insertOne({shopId:sid,commentId:String(review.commentId||""),status:"failed",error:e.message,createdAt:new Date(),source:"auto"});results.push({shopId:sid,commentId:String(review.commentId||""),status:"failed",message:e.message});}
   }}catch(e){failed++;results.push({shopId:String(shop.shopId),status:"failed",message:e.message});}}
  await db.collection("shopeeautoreviewsettings").updateOne({_id:"global"},{$set:{lastRunAt:new Date(),lastStatus:failed?"partial":"success",lastError:"",lastStats:{total:scanned,replied,failed,skipped:scanned-replied-failed},updatedAt:new Date()}});return json({success:failed===0,scanned,replied,failed,results},failed?207:200,headers);
 }

 if(path==="/api/shopee/auto-stock/settings"&&request.method==="PUT"){const set={updatedAt:new Date()};for(const k of ["enabled","intervalMinutes","batchSize"])if(body[k]!==undefined)set[k]=body[k];if(set.enabled!==undefined&&typeof set.enabled!=="boolean")return json({success:false,message:"enabled phải là boolean."},400,headers);if(set.intervalMinutes!==undefined&&![1,5,10,15,30,60].includes(Number(set.intervalMinutes)))return json({success:false,message:"Chu kỳ không hợp lệ."},400,headers);if(set.batchSize!==undefined&&(!Number.isInteger(Number(set.batchSize))||Number(set.batchSize)<1||Number(set.batchSize)>500))return json({success:false,message:"batchSize phải từ 1 đến 500."},400,headers);const r=await db.collection("shopeeautostocksettings").findOneAndUpdate({_id:"SHOPEE_AUTO_STOCK"},{$set:set,$setOnInsert:{_id:"SHOPEE_AUTO_STOCK",enabled:false,intervalMinutes:5,batchSize:100,lastRunAt:null}},{upsert:true,returnDocument:"after"});return json({success:true,settings:r},200,headers);}

 if(path==="/api/shopee/management/sku-mappings/auto-match"&&request.method==="POST"){
  const shopId=String(body.shopId||"").trim();
  if(!shopId)return json({success:false,message:"Vui lòng chọn shop Shopee."},400,headers);
  let shop=await db.collection("shopeeshops").findOne({shopId,status:"connected"});
  if(!shop)return json({success:false,message:"Không tìm thấy shop Shopee đã kết nối."},404,headers);
  if(!shop.accessTokenExpiresAt||new Date(shop.accessTokenExpiresAt).getTime()<Date.now()+60000)shop=await workerShopeeRefresh(env,db,shopId);
  const itemIds=new Set();let offset=0;
  for(let page=0;page<100;page++){
    const raw=await workerShopeeShopCall(env,shop,"/api/v2/product/get_item_list","GET",{offset,page_size:100,item_status:"NORMAL"}),data=raw.response||raw;
    for(const item of (data.item||data.item_list||[]))if(item.item_id)itemIds.add(String(item.item_id));
    if(!data.has_next_page)break;
    const next=Number(data.next_offset);if(!Number.isFinite(next)||next===offset)throw new Error("Shopee phân trang sản phẩm không hợp lệ.");offset=next;
  }
  const shopeeSkus=[],ids=[...itemIds];
  for(let i=0;i<ids.length;i+=50){
    const chunk=ids.slice(i,i+50),base=await workerShopeeShopCall(env,shop,"/api/v2/product/get_item_base_info","GET",{item_id_list:chunk.join(","),response_optional_fields:"item_sku,model,has_model"});
    for(const item of (base.response?.item_list||base.item_list||[])){
      const itemId=String(item.item_id||""),itemSku=String(item.item_sku||"");
      if(item.has_model){
        const modelResult=await workerShopeeShopCall(env,shop,"/api/v2/product/get_model_list","GET",{item_id:Number(itemId)});
        const models=modelResult.response?.model||modelResult.model||[];
        for(const model of models)shopeeSkus.push({itemId,modelId:String(model.model_id||"0"),itemSku,variationSku:String(model.model_sku||""),itemName:String(item.item_name||""),modelName:String(model.model_name||"")});
      }else shopeeSkus.push({itemId,modelId:"0",itemSku,variationSku:"",itemName:String(item.item_name||""),modelName:""});
    }
  }
  const existing=await db.collection("shopeeskumappings").find({shopId}).project({itemId:1,modelId:1}).toArray();
  const existingKeys=new Set(existing.map(x=>String(x.itemId)+"_"+String(x.modelId||"0")));
  const products=await db.collection("products").find({variants:{$exists:true,$ne:[]}}).project({title:1,name:1,variants:1,type:1}).toArray();
  const internals=[];
  for(const product of products)for(const variant of (Array.isArray(product.variants)?product.variants:[])){
    const variantCode=String(variant.variantCode||variant.code||variant.sku||"").trim(),variantName=String(variant.variantName||variant.name||variant.title||"").trim();
    if(!variantCode)continue;
    internals.push({product,variant,variantCode,variantName,codes:[variant.variantCode,variant.code,variant.sku].map(x=>String(x||"").trim().toUpperCase()).filter(Boolean)});
  }
  const created=[],skipped=[],errors=[];
  for(const item of shopeeSkus){
    const key=item.itemId+"_"+(item.modelId||"0");
    if(existingKeys.has(key)){skipped.push({itemId:item.itemId,modelId:item.modelId,reason:"Mapping đã tồn tại."});continue;}
    const targetSku=String(item.variationSku||item.itemSku||"").trim().toUpperCase();
    let matches=[],matchType="";
    if(targetSku){matches=internals.filter(x=>x.codes.includes(targetSku));matchType="SKU";}
    else if(item.modelName){matches=internals.filter(x=>x.variantName.toLowerCase()===item.modelName.toLowerCase());matchType="NAME";}
    if(matches.length!==1){skipped.push({itemId:item.itemId,modelId:item.modelId,itemName:item.itemName,modelName:item.modelName,shopeeSku:targetSku,reason:matches.length>1?"Mã hoặc tên trùng nhiều biến thể nội bộ.":"Không tìm được biến thể khớp duy nhất."});continue;}
    const match=matches[0],now=new Date(),mapping={shopId,itemId:item.itemId,modelId:item.modelId||"0",itemSku:item.itemSku,variationSku:item.variationSku,itemName:item.itemName,modelName:item.modelName,productId:match.product._id,variantCode:match.variantCode,variantName:match.variantName,quantityMultiplier:1,isActive:true,allowStockDeduction:false,note:"Tự động ghép SKU theo "+matchType+".",createdAt:now,updatedAt:now};
    try{const result=await db.collection("shopeeskumappings").insertOne(mapping);existingKeys.add(key);created.push({mappingId:result.insertedId,itemId:item.itemId,modelId:item.modelId,itemName:item.itemName,modelName:item.modelName,shopeeSku:targetSku,productId:String(match.product._id),productName:match.product.title||match.product.name||"",variantCode:match.variantCode,variantName:match.variantName,matchType,allowStockDeduction:false});}
    catch(error){if(error?.code===11000){existingKeys.add(key);skipped.push({itemId:item.itemId,modelId:item.modelId,reason:"Mapping đã được tạo trước đó."});}else errors.push({itemId:item.itemId,modelId:item.modelId,message:error?.message||String(error)});}
  }
  const activeMappings=await db.collection("shopeeskumappings").find({shopId,isActive:true}).project({productId:1,itemId:1,modelId:1,itemSku:1,variationSku:1,variantCode:1,variantName:1}).toArray();
  const mappedProductIds=[...new Set(activeMappings.map(x=>String(x.productId||"")).filter(Boolean))];
  const productIdValues=mappedProductIds.map(id=>ObjectId.isValid(id)?new ObjectId(id):id);
  const mappedProducts=productIdValues.length?await db.collection("products").find({_id:{$in:productIdValues}}).project({title:1,thumbnail:1}).toArray():[];
  const mappedProductMap=new Map(mappedProducts.map(x=>[String(x._id),x]));
  const reviewOps=[],mappingsByItem=new Map();
  for(const mapping of activeMappings){
    const itemId=String(mapping.itemId||"");
    if(!itemId)continue;
    if(!mappingsByItem.has(itemId))mappingsByItem.set(itemId,[]);
    mappingsByItem.get(itemId).push(mapping);
  }
  for(const mapping of activeMappings){
    const itemId=String(mapping.itemId||""),modelId=String(mapping.modelId||"0"),product=mappedProductMap.get(String(mapping.productId||""));
    if(!itemId||!product)continue;
    const set={productId:String(product._id),productName:product.title||"",productImage:product.thumbnail||"",itemSku:String(mapping.itemSku||""),variationSku:String(mapping.variationSku||""),variantCode:String(mapping.variantCode||""),variantName:String(mapping.variantName||""),mappingStatus:"mapped"};
    reviewOps.push({updateMany:{filter:{shopId,itemId,modelId},update:{$set:set}}});
  }
  let ambiguous=0;
  for(const [itemId,itemMappings] of mappingsByItem.entries()){
    if(itemMappings.length===1){
      const mapping=itemMappings[0],product=mappedProductMap.get(String(mapping.productId||""));
      if(!product)continue;
      const set={productId:String(product._id),productName:product.title||"",productImage:product.thumbnail||"",itemSku:String(mapping.itemSku||""),variationSku:String(mapping.variationSku||""),variantCode:String(mapping.variantCode||""),variantName:String(mapping.variantName||""),mappingStatus:"mapped"};
      reviewOps.push({updateMany:{filter:{shopId,itemId,$or:[{modelId:""},{modelId:{$exists:false}}]},update:{$set:set}}});
    }else{
      reviewOps.push({updateMany:{filter:{shopId,itemId,$or:[{modelId:""},{modelId:{$exists:false}}]},update:{$set:{productId:"",productName:"",productImage:"",variantCode:"",variantName:"",mappingStatus:"ambiguous"}}}});
      ambiguous++;
    }
  }
  const reviewBackfill=reviewOps.length?await db.collection("shopeereviews").bulkWrite(reviewOps,{ordered:false}):{modifiedCount:0};
  const byProduct=new Map(mappedProductIds.map(id=>[id,new Map()]));
  for(const mapping of activeMappings){const pid=String(mapping.productId||""),sid=String(mapping.shopId||""),iid=String(mapping.itemId||"");if(pid&&sid&&iid)byProduct.get(pid)?.set(sid+":"+iid,{shopId:sid,itemId:iid});}
  const productOps=[],conflicts=[];
  for(const [productId,pairs] of byProduct.entries()){
    if(pairs.size>1){conflicts.push({productId,mappings:[...pairs.values()]});continue;}
    const pair=[...pairs.values()][0]||{shopId:"",itemId:""};
    productOps.push({updateOne:{filter:{_id:ObjectId.isValid(productId)?new ObjectId(productId):productId},update:{$set:{shopeeShopId:pair.shopId,shopeeItemId:pair.itemId,updated_at:new Date()}}}});
  }
  const productSyncResult=productOps.length?await db.collection("products").bulkWrite(productOps,{ordered:false}):{modifiedCount:0};
  const productSync={updated:Number(productSyncResult.modifiedCount||0),skipped:conflicts.length,conflicts};
  const reviewBackfillResult={mappings:activeMappings.length,linked:Number(reviewBackfill.modifiedCount||0),ambiguous};
  return json({success:true,message:"Đã hoàn tất tự động ghép SKU Shopee.",data:{totalProducts:products.length,totalShopeeProducts:itemIds.size,totalShopeeSkus:shopeeSkus.length,created,skipped,errors},productSync,reviewBackfill:reviewBackfillResult,summary:{totalShopeeProducts:itemIds.size,totalShopeeSkus:shopeeSkus.length,created:created.length,skipped:skipped.length,errors:errors.length}},200,headers);
 }

 if(path==="/api/shopee/management/sku-mappings"&&request.method==="POST"){
  const shopId=String(body.shopId||""),itemId=String(body.itemId||""),modelId=String(body.modelId||"0"),productId=String(body.productId||""),variantCode=String(body.variantCode||"");
  if(!shopId||!itemId||!productId||!variantCode||!ObjectId.isValid(productId))return json({success:false,message:"Thiếu shopId/itemId/productId/variantCode hợp lệ."},400,headers);
  const product=await db.collection("products").findOne({_id:new ObjectId(productId)});if(!product)return json({success:false,message:"Không tìm thấy sản phẩm nội bộ."},404,headers);
  const variant=(product.variants||[]).find(v=>String(v.variantCode||v.code||v.sku||"").toUpperCase()===variantCode.toUpperCase());if(!variant)return json({success:false,message:"Không tìm thấy biến thể theo variantCode."},400,headers);
  const filter={shopId,itemId,modelId},now=new Date(),doc={...body,...filter,productId:new ObjectId(productId),variantCode:String(variant.variantCode||variant.code||variant.sku),variantName:String(variant.name||variant.variantName||variant.title||""),quantityMultiplier:Math.max(1,Number(body.quantityMultiplier)||1),isActive:body.isActive!==false,allowStockDeduction:Boolean(body.allowStockDeduction),updatedAt:now};
  const r=await db.collection("shopeeskumappings").findOneAndUpdate(filter,{$set:doc,$setOnInsert:{createdAt:now}},{upsert:true,returnDocument:"after"});return json({success:true,data:r},200,headers);
 }
 const mappingDisable=path.match(/^\/api\/shopee\/management\/sku-mappings\/([^/]+)\/disable$/);
 if(mappingDisable&&request.method==="PATCH"){
  if(!ObjectId.isValid(mappingDisable[1]))return json({success:false,message:"ID ánh xạ không hợp lệ."},400,headers);
  const result=await db.collection("shopeeskumappings").findOneAndUpdate({_id:new ObjectId(mappingDisable[1])},{$set:{isActive:false,updatedAt:new Date()}},{returnDocument:"after"});
  return result?json({success:true,message:"Đã tắt ánh xạ SKU.",data:result},200,headers):json({success:false,message:"Không tìm thấy ánh xạ SKU."},404,headers);
 }
 const mappingId=path.match(/^\/api\/shopee\/management\/sku-mappings\/([^/]+)$/);
 if(mappingId&&["PUT","PATCH","DELETE"].includes(request.method)){
  if(!ObjectId.isValid(mappingId[1]))return json({success:false,message:"ID ánh xạ không hợp lệ."},400,headers);
  const id=new ObjectId(mappingId[1]),col=db.collection("shopeeskumappings");
  if(request.method==="DELETE"){const r=await col.deleteOne({_id:id});return r.deletedCount?json({success:true},200,headers):json({success:false,message:"Không tìm thấy mapping."},404,headers);}
  const set={updatedAt:new Date()};for(const k of ["itemSku","variationSku","itemName","modelName","productId","variantCode","variantName","quantityMultiplier","note","isActive","allowStockDeduction"])if(body[k]!==undefined)set[k]=body[k];
  if(set.productId){if(!ObjectId.isValid(String(set.productId)))return json({success:false,message:"productId không hợp lệ."},400,headers);set.productId=new ObjectId(String(set.productId));}
  const r=await col.findOneAndUpdate({_id:id},{$set:set},{returnDocument:"after"});return r?json({success:true,data:r},200,headers):json({success:false,message:"Không tìm thấy mapping."},404,headers);
 }
 return json({success:false,error:"API_NOT_MIGRATED",path},501,headers);
}

async function runWorkerShopeeOrderSync(env, db, scheduledTime) {
  const lockId = "SHOPEE_ORDER_SYNC";
  const now = new Date();
  const lock = await db.collection("worker_cron_locks").findOneAndUpdate(
    { _id: lockId, $or: [{ lockedUntil: null }, { lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + 25 * 60 * 1000), startedAt: now, owner: "cloudflare-worker" }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  ).catch(async (error) => {
    if (error?.code === 11000) return null;
    throw error;
  });
  if (!lock) return { success: true, skipped: true, reason: "job_locked" };
  // The dispatcher has already claimed this run and inserted status=running.
  // Do not treat that same dispatcher-owned record as a duplicate execution.
  const runId = "shopee-order-sync:" + new Date(scheduledTime).toISOString().slice(0, 16);
  const runs = db.collection("worker_cron_runs");
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "shopee_order_sync", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  const from = Math.floor(Date.now() / 1000) - 15 * 86400;
  const to = Math.floor(Date.now() / 1000);
  let fetched = 0, saved = 0;
  const errors = [];
  try {
    const shops = await db.collection("shopeeshops").find({ status: "connected" }).toArray();
    for (let shop of shops) {
      const sid = String(shop.shopId);
      try {
        if (!shop.accessTokenExpiresAt || new Date(shop.accessTokenExpiresAt).getTime() < Date.now() + 60000) shop = await workerShopeeRefresh(env, db, sid);
        let cursor = "", more = true, iterations = 0, shopFetched = 0, shopSaved = 0;
        while (more && iterations++ < 50) {
          const list = await workerShopeeShopCall(env, shop, "/api/v2/order/get_order_list", "GET", { time_range_field: "update_time", time_from: from, time_to: to, page_size: 100, cursor });
          const response = list.response || list, rows = response.order_list || [];
          if (!rows.length) break;
          const sns = rows.map(x => String(x.order_sn || "")).filter(Boolean);
          // Shopee order detail accepts at most 50 order_sn values per request.
          for (let offset = 0; offset < sns.length; offset += 50) {
            const detail = await workerShopeeShopCall(env, shop, "/api/v2/order/get_order_detail", "GET", { order_sn_list: sns.slice(offset, offset + 50).join(","), response_optional_fields: "buyer_user_id,buyer_username,recipient_address,item_list,pay_time,shipping_carrier,package_list,invoice_data" });
            const orders = detail.response?.order_list || detail.order_list || [];
            for (const o of orders) {
              const orderSn = String(o.order_sn || "");
              if (!orderSn) continue;
              const previous = await db.collection("shopeeorders").findOne({ shopId: sid, orderSn });
              const previousItems = new Map((previous?.items || []).map(item => [String(item.itemId || "") + "_" + String(item.modelId || "0"), item]));
              const items = (o.item_list || []).map(item => {
                const itemId = String(item.item_id || ""), modelId = String(item.model_id || "0");
                const oldItem = previousItems.get(itemId + "_" + modelId) || {};
                return { ...oldItem, itemId, modelId, itemName: String(item.item_name || ""), modelName: String(item.model_name || ""), itemSku: String(item.item_sku || ""), variationSku: String(item.model_sku || ""), quantity: Number(item.model_quantity_purchased ?? item.quantity_purchased) || 0, unitPrice: Number(item.model_discounted_price ?? item.discounted_price ?? item.model_original_price ?? 0), totalPrice: Number(item.model_discounted_price ?? item.discounted_price ?? 0) * (Number(item.model_quantity_purchased ?? item.quantity_purchased) || 0), productId: oldItem.productId || null, variantCode: String(oldItem.variantCode || ""), variantName: String(oldItem.variantName || ""), quantityMultiplier: Math.max(1, Number(oldItem.quantityMultiplier) || 1), mappingStatus: oldItem.mappingStatus || "unmapped", allowStockDeduction: oldItem.allowStockDeduction === true };
              });
              const itemKeys = [...new Set(items.map(x => x.itemId))];
              const maps = itemKeys.length ? await db.collection("shopeeskumappings").find({ shopId: sid, itemId: { $in: itemKeys }, isActive: true }).toArray() : [];
              const map = new Map(maps.map(x => [x.itemId + "_" + String(x.modelId || "0"), x]));
              for (const it of items) {
                const m = map.get(it.itemId + "_" + it.modelId);
                if (m) {
                  it.productId = m.productId || null;
                  it.variantCode = String(m.variantCode || "");
                  it.variantName = String(m.variantName || "");
                  it.quantityMultiplier = Math.max(1, Number(m.quantityMultiplier) || 1);
                  it.mappingStatus = it.productId && it.variantCode ? "mapped" : "unmapped";
                  it.allowStockDeduction = it.mappingStatus === "mapped" && m.allowStockDeduction === true;
                }
              }
              const doc = { shopId: sid, orderSn, orderStatus: String(o.order_status || "").toUpperCase(), buyerUsername: String(o.buyer_username || ""), buyerUserId: String(o.buyer_user_id || ""), customerName: String(o.recipient_address?.name || o.buyer_username || "Khách Shopee"), recipientName: String(o.recipient_address?.name || ""), recipientPhone: String(o.recipient_address?.phone || ""), recipientAddress: String(o.recipient_address?.full_address || ""), shippingCarrier: String(o.shipping_carrier || ""), paymentMethod: String(o.payment_method || ""), totalAmount: Number(o.total_amount || 0), currency: String(o.currency || "VND"), createTime: o.create_time ? new Date(Number(o.create_time) * 1000) : new Date(), updateTime: o.update_time ? new Date(Number(o.update_time) * 1000) : new Date(), payTime: o.pay_time ? new Date(Number(o.pay_time) * 1000) : null, items, rawData: o, updatedAt: new Date() };
              await db.collection("shopeeorders").updateOne(
                { shopId: sid, orderSn },
                { $set: doc, $setOnInsert: { createdAt: new Date(), stockStatus: "pending", stockDeducted: false, stockReserved: false, returnReceived: false } },
                { upsert: true },
              );
              shopSaved++; shopFetched++;
            }
          }
          cursor = String(response.next_cursor || "");
          more = Boolean(response.more && cursor);
        }
        fetched += shopFetched; saved += shopSaved;
      } catch (error) { errors.push({ shopId: sid, error: error?.message || String(error) }); }
    }
    const result = { success: errors.length === 0, shops: shops.length, fetched, saved, errors };
    await runs.updateOne({ _id: runId }, { $set: { status: errors.length ? "partial" : "success", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  } finally {
    await db.collection("worker_cron_locks").updateOne({ _id: lockId, owner: "cloudflare-worker" }, { $set: { lockedUntil: null, owner: "" } }).catch(() => {});
  }
}

async function runWorkerShopeeStockSync(env, db, scheduledTime) {
  const settings = await db.collection("shopeestocksyncsettings").findOne({ _id: "global" }) || { enabled: false, safetyBuffer: 0, maxRetries: 3, retryDelayMs: 2000 };
  if (settings.enabled !== true) return { success: true, skipped: true, reason: "stock_sync_disabled" };
  const lockId = "SHOPEE_STOCK_SYNC";
  const now = new Date();
  const lock = await db.collection("worker_cron_locks").findOneAndUpdate(
    { _id: lockId, $or: [{ lockedUntil: null }, { lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + 25 * 60 * 1000), startedAt: now, owner: "cloudflare-worker" }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  ).catch(async error => { if (error?.code === 11000) return null; throw error; });
  if (!lock) return { success: true, skipped: true, reason: "job_locked" };
  const runId = "shopee-stock-sync:" + new Date(scheduledTime).toISOString().slice(0, 16);
  const runs = db.collection("worker_cron_runs");
  if (await runs.findOne({ _id: runId, status: { $in: ["success", "running"] } })) {
    await db.collection("worker_cron_locks").updateOne({ _id: lockId }, { $set: { lockedUntil: null, owner: "" } });
    return { success: true, skipped: true, reason: "already_run" };
  }
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "shopee_stock_sync", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  const mappings = await db.collection("shopeeskumappings").find({ isActive: true, allowStockDeduction: true }).toArray();
  let successCount = 0, failedCount = 0; const results = [];
  try {
    for (const mapping of mappings) {
      const result = { shopId: String(mapping.shopId), itemId: String(mapping.itemId), modelId: String(mapping.modelId || "0"), status: "pending" };
      try {
        const shop = await db.collection("shopeeshops").findOne({ shopId: String(mapping.shopId) });
        if (!shop) throw new Error("Không tìm thấy shop Shopee.");
        const productId = ObjectId.isValid(String(mapping.productId)) ? new ObjectId(String(mapping.productId)) : mapping.productId;
        const product = await db.collection("products").findOne({ _id: productId });
        if (!product) throw new Error("Không tìm thấy sản phẩm nội bộ.");
        const variant = (product.variants || []).find(v => String(v.variantCode || "") === String(mapping.variantCode || ""));
        if (!variant) throw new Error("Không tìm thấy variantCode trong sản phẩm.");
        const shopeeSku = String(mapping.variationSku || mapping.itemSku || "").trim().toUpperCase(), localSku = String(variant.sku || "").trim().toUpperCase();
        if (!shopeeSku || !localSku || shopeeSku !== localSku) throw new Error("SKU không khớp; bỏ qua đồng bộ tồn an toàn.");
        let liveShop = shop;
        if (!shop.accessTokenExpiresAt || new Date(shop.accessTokenExpiresAt).getTime() < Date.now() + 60000) liveShop = await workerShopeeRefresh(env, db, String(mapping.shopId));
        const base = await workerShopeeShopCall(env, liveShop, "/api/v2/product/get_item_base_info", "GET", { item_id_list: String(mapping.itemId), response_optional_fields: "item_sku,model,has_model,stock_info_v2" }), item = base.response?.item_list?.[0];
        if (!item) throw new Error("Không tìm thấy sản phẩm live Shopee.");
        const hasModel = Boolean(item.has_model);
        if (hasModel) {
          const models = await workerShopeeShopCall(env, liveShop, "/api/v2/product/get_model_list", "GET", { item_id: Number(mapping.itemId) });
          if (!(models.response?.model || []).some(x => String(x.model_id) === String(mapping.modelId || "0"))) throw new Error("modelId không tồn tại ở Shopee.");
        }
        const buffer = Math.max(0, Math.floor(Number(settings.safetyBuffer) || 0)), multiplier = Math.max(1, Math.floor(Number(mapping.quantityMultiplier) || 1)), available = Math.max(0, Math.floor(Number(variant.qty || 0) - Number(variant.reservedQty || 0) - buffer)), targetQty = Math.floor(available / multiplier);
        const updated = await workerShopeeShopCall(env, liveShop, "/api/v2/product/update_stock", "POST", { item_id: Number(mapping.itemId), stock_list: [{ model_id: hasModel ? Number(mapping.modelId || "0") : 0, seller_stock: [{ stock: targetQty }] }] }), failure = updated.response?.failure_list?.[0] || updated.failure_list?.[0];
        if (failure) throw new Error(failure.failed_reason || failure.fail_message || "Shopee từ chối cập nhật tồn.");
        result.status = "success"; result.targetQty = targetQty; successCount++;
      } catch (error) { result.status = "failed"; result.message = error?.message || String(error); failedCount++; }
      results.push(result);
    }
    const status = failedCount === 0 ? "success" : successCount ? "partial" : "failed", finishedAt = new Date();
    const result = { success: failedCount === 0, status, totalCount: mappings.length, successCount, failedCount, results };
    await db.collection("shopeestocksynclogs").insertOne({ trigger: "worker_cron", status, startedAt, finishedAt, totalCount: mappings.length, successCount, failedCount, results, createdAt: finishedAt });
    await db.collection("shopeestocksyncsettings").updateOne({ _id: "global" }, { $set: { lastRunAt: startedAt, lastRunStatus: status, lastError: failedCount ? failedCount + "/" + mappings.length + " mapping thất bại." : "", updatedAt: finishedAt }, $setOnInsert: { _id: "global" } }, { upsert: true });
    await runs.updateOne({ _id: runId }, { $set: { status: failedCount ? "partial" : "success", finishedAt, durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  } finally {
    await db.collection("worker_cron_locks").updateOne({ _id: lockId, owner: "cloudflare-worker" }, { $set: { lockedUntil: null, owner: "" } }).catch(() => {});
  }
}


async function runWorkerShopeeReviewSync(env, db, scheduledTime) {
  const runId = "shopee-review-sync:" + new Date(scheduledTime).toISOString().slice(0, 13);
  const runs = db.collection("worker_cron_runs");
  const existing = await runs.findOne({ _id: runId, status: { $in: ["success", "running"] } });
  if (existing) return { success: true, skipped: true, reason: "already_run", runId };
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "shopee_review_sync", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  let fetched = 0, saved = 0, failedShops = 0;
  const results = [];
  try {
    const shops = await db.collection("shopeeshops").find({ status: "connected" }).toArray();
    for (let shop of shops) {
      const shopId = String(shop.shopId);
      try {
        if (!shop.accessTokenExpiresAt || new Date(shop.accessTokenExpiresAt).getTime() < Date.now() + 60000) shop = await workerShopeeRefresh(env, db, shopId);
        const itemIds = new Set();
        for (const status of ["NORMAL", "UNLIST", "BANNED", "REVIEWING", "SELLER_DELETE", "SHOPEE_DELETE"]) {
          let offset = 0;
          for (let page = 0; page < 100; page++) {
            const raw = await workerShopeeShopCall(env, shop, "/api/v2/product/get_item_list", "GET", { offset, page_size: 100, item_status: status });
            const data = raw.response || raw;
            for (const item of (data.item || data.item_list || [])) if (item.item_id) itemIds.add(String(item.item_id));
            if (!data.has_next_page) break;
            const next = Number(data.next_offset);
            if (!Number.isFinite(next) || next === offset) throw new Error("Shopee item pagination returned an invalid offset.");
            offset = next;
          }
        }
        const mappings = itemIds.size ? await db.collection("shopeeskumappings").find({ shopId, itemId: { $in: [...itemIds] }, isActive: true }).toArray() : [];
        const mappingByKey = new Map(mappings.map(m => [String(m.itemId) + "_" + String(m.modelId || "0"), m]));
        let shopFetched = 0, shopSaved = 0, itemErrors = 0;
        for (const itemId of itemIds) {
          let cursor = "";
          const visited = new Set();
          for (let page = 0; page < 1000; page++) {
            const raw = await workerShopeeShopCall(env, shop, "/api/v2/product/get_comment", "GET", { item_id: itemId, page_size: 100, ...(cursor ? { cursor } : {}) });
            const data = raw.response || raw;
            const reviews = data.item_comment_list || [];
            const ops = [];
            for (const review of reviews) {
              const commentId = String(review.comment_id || "");
              if (!commentId) continue;
              const reviewItemId = String(review.item_id || itemId);
              const modelId = String(review.model_id || "");
              const mapping = mappingByKey.get(reviewItemId + "_" + (modelId || "0")) || null;
              const product = mapping && mapping.productId ? await db.collection("products").findOne({ _id: ObjectId.isValid(String(mapping.productId)) ? new ObjectId(String(mapping.productId)) : mapping.productId }, { projection: { title: 1, thumbnail: 1 } }) : null;
              const reply = review.comment_reply || {};
              const media = review.media || {};
              const set = {
                shopId, commentId, orderSn: String(review.order_sn || ""), itemId: reviewItemId, modelId,
                productId: mapping ? String(mapping.productId || "") : "",
                productName: product?.title || "", productImage: product?.thumbnail || "",
                itemSku: String(mapping?.itemSku || ""), variationSku: String(mapping?.variationSku || ""),
                variantCode: String(mapping?.variantCode || ""), variantName: String(mapping?.variantName || ""),
                mappingStatus: mapping ? "mapped" : "unmapped",
                customerName: String(review.buyer_username || ""), customerUsername: String(review.buyer_username || ""),
                rating: Number(review.rating_star || 0), content: String(review.comment || ""),
                hidden: Boolean(review.hidden), images: media.image_url_list || [], videos: media.video_url_list || [],
                reviewCreatedAt: review.create_time ? new Date(Number(review.create_time) * 1000) : null,
                shopeeReply: String(reply.reply || ""), shopeeRepliedAt: reply.create_time ? new Date(Number(reply.create_time) * 1000) : null,
                lastSyncedAt: new Date(), updatedAt: new Date()
              };
              if (set.rating < 1 || set.rating > 5) continue;
              ops.push({ updateOne: { filter: { shopId, commentId }, update: { $set: set, $setOnInsert: { status: set.shopeeReply ? "replied" : "pending", createdAt: new Date() } }, upsert: true } });
            }
            if (ops.length) {
              const result = await db.collection("shopeereviews").bulkWrite(ops, { ordered: false });
              shopSaved += Number(result.upsertedCount || 0) + Number(result.modifiedCount || 0);
            }
            shopFetched += reviews.length;
            if (!data.more) break;
            const nextCursor = String(data.next_cursor || "");
            if (!nextCursor || visited.has(nextCursor)) { itemErrors++; break; }
            visited.add(nextCursor); cursor = nextCursor;
          }
        }
        fetched += shopFetched; saved += shopSaved;
        results.push({ shopId, itemCount: itemIds.size, fetched: shopFetched, saved: shopSaved, errors: itemErrors });
      } catch (error) {
        failedShops++;
        results.push({ shopId, status: "failed", error: error?.message || String(error) });
      }
    }
    const result = { success: failedShops === 0, shops: shops.length, fetched, saved, failedShops, results };
    await runs.updateOne({ _id: runId }, { $set: { status: failedShops ? "partial" : "success", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  }
}

async function runWorkerShopeeDocumentPoll(env, db, scheduledTime) {
  const runId = "shopee-document-poll:" + new Date(scheduledTime).toISOString().slice(0, 16);
  const runs = db.collection("worker_cron_runs");
  if (await runs.findOne({ _id: runId, status: { $in: ["success", "running"] } })) return { success: true, skipped: true, reason: "already_run" };
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "shopee_document_poll", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  let checked = 0, ready = 0, failed = 0;
  const errors = [];
  try {
    const docs = await db.collection("shopeedocuments").find({ status: { $in: ["requested", "processing"] }, remoteId: { $nin: ["", null] } }).sort({ createdAt: 1 }).limit(30).toArray();
    for (const doc of docs) {
      try {
        let shop = await db.collection("shopeeshops").findOne({ shopId: String(doc.shopId), status: "connected" });
        if (!shop) throw new Error("Shopee shop is disconnected or missing.");
        if (!shop.accessTokenExpiresAt || new Date(shop.accessTokenExpiresAt).getTime() < Date.now() + 60000) shop = await workerShopeeRefresh(env, db, String(doc.shopId));
        const statement = doc.kind === "income_statement";
        const path = statement ? "/api/v2/payment/get_income_statement" : "/api/v2/payment/get_income_report";
        const params = statement ? { income_statement_id: Number(doc.remoteId) } : { income_report_id: Number(doc.remoteId) };
        const raw = await workerShopeeShopCall(env, shop, path, "GET", params);
        const data = raw.response || raw, status = Number(data.status), now = new Date();
        const set = { remoteStatus: Number.isFinite(status) ? status : null, requestId: raw.request_id || doc.requestId || "", lastCheckedAt: now, updatedAt: now };
        if ((status === 2 || status === 3) && data.file_link) {
          set.status = "ready"; set.remoteFileUrl = String(data.file_link); set.fileName = String(data.file_name || doc.fileName || (doc.kind + "-" + doc.periodKey));
          ready++;
        } else if (status === 0 || status === 4 || data.error || status === 3) {
          set.status = "failed"; set.error = String(data.message || data.error || ("Shopee document status " + status)); failed++;
        } else set.status = "processing";
        await db.collection("shopeedocuments").updateOne({ _id: doc._id }, { $set: set });
        checked++;
      } catch (error) { failed++; errors.push({ documentId: String(doc._id), error: error?.message || String(error) }); await db.collection("shopeedocuments").updateOne({ _id: doc._id }, { $set: { lastCheckedAt: new Date(), error: error?.message || String(error) } }); }
    }
    const result = { success: failed === 0, checked, ready, failed, errors };
    await runs.updateOne({ _id: runId }, { $set: { status: failed ? "partial" : "success", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  }
}

async function runWorkerShopeeMonthlyDocuments(env, db, scheduledTime) {
  const now = new Date(scheduledTime);
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const first = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() - 1, 1));
  const month = first.getUTCFullYear() + "-" + String(first.getUTCMonth() + 1).padStart(2, "0");
  const from = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1) / 1000 - 25200;
  const to = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1) / 1000 - 25200 - 1;
  const runId = "shopee-monthly-documents:" + month;
  const runs = db.collection("worker_cron_runs");
  if (await runs.findOne({ _id: runId, status: { $in: ["success", "running"] } })) return { success: true, skipped: true, reason: "already_run", month };
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "shopee_monthly_documents", status: "running", startedAt, scheduledTime: now, month }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  const results = [];
  try {
    const shops = await db.collection("shopeeshops").find({ status: "connected" }).toArray();
    for (let shop of shops) {
      const shopId = String(shop.shopId);
      for (const kind of ["income_statement", "income_report"]) {
        try {
          const old = await db.collection("shopeedocuments").findOne({ shopId, kind, periodKey: month });
          if (old && ["requested", "processing", "ready", "downloaded"].includes(old.status)) { results.push({ shopId, kind, status: old.status, reused: true }); continue; }
          if (!shop.accessTokenExpiresAt || new Date(shop.accessTokenExpiresAt).getTime() < Date.now() + 60000) shop = await workerShopeeRefresh(env, db, shopId);
          const statement = kind === "income_statement";
          const raw = await workerShopeeShopCall(env, shop, statement ? "/api/v2/payment/generate_income_statement" : "/api/v2/payment/generate_income_report", "GET", { release_time_from: from, release_time_to: to, ...(statement ? { statement_type: 2 } : {}) });
          const data = raw.response || raw;
          const remoteId = data.id || data.income_statement_id || data.income_report_id;
          if (!remoteId) throw new Error(data.message || "Shopee did not return a document request ID.");
          const doc = { shopId, kind, periodKey: month, periodFrom: new Date(from * 1000), periodTo: new Date(to * 1000), remoteId: String(remoteId), requestId: raw.request_id || "", status: "requested", remoteStatus: null, fileName: "", filePublicId: "", htmlContent: "", extractedText: "", htmlGeneratedAt: null, conversionError: "", error: "", lastCheckedAt: null, createdBy: "worker-cron", updatedAt: new Date() };
          await db.collection("shopeedocuments").updateOne({ shopId, kind, periodKey: month }, { $set: doc, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
          results.push({ shopId, kind, status: "requested", remoteId: String(remoteId) });
        } catch (error) { results.push({ shopId, kind, status: "failed", error: error?.message || String(error) }); }
      }
    }
    const failed = results.filter(x => x.status === "failed").length;
    const result = { success: failed === 0, month, shops: shops.length, results };
    await runs.updateOne({ _id: runId }, { $set: { status: failed ? "partial" : "success", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  }
}

async function runWorkerLowStockAlert(env, db, scheduledTime) {
  const runId = "low-stock-alert:" + new Date(scheduledTime).toISOString().slice(0, 10);
  const runs = db.collection("worker_cron_runs");
  if (await runs.findOne({ _id: runId, status: { $in: ["success", "running"] } })) return { success: true, skipped: true, reason: "already_run" };
  const startedAt = new Date();
  await runs.updateOne({ _id: runId }, { $set: { job: "low_stock_alert", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } }, { upsert: true });
  try {
    const seedProducts = await db.collection("products").find({}, { projection: { _id: 1, variants: 1 } }).toArray();
    const seedOps = [];
    for (const product of seedProducts) {
      const variants = Array.isArray(product.variants) && product.variants.length ? product.variants : [null];
      for (const variant of variants) {
        const variantCode = variant ? String(variant.variantCode || variant.sku || variant._id || variant.name || "PRODUCT") : "PRODUCT";
        seedOps.push({ updateOne: { filter: { productId: product._id, variantCode }, update: { $setOnInsert: { threshold: 50, enabled: true, belowThreshold: false } }, upsert: true } });
      }
    }
    if (seedOps.length) await db.collection("stockalertconfigs").bulkWrite(seedOps, { ordered: false });
    const configs = await db.collection("stockalertconfigs").find({ enabled: true }).toArray();
    const productIds = [...new Set(configs.map(x => x.productId).filter(Boolean))];
    const ids = productIds.map(id => ObjectId.isValid(String(id)) ? new ObjectId(String(id)) : id);
    const products = ids.length ? await db.collection("products").find({ _id: { $in: ids } }, { projection: { title: 1, code: 1, type: 1, qty: 1, reservedQty: 1, variants: 1 } }).toArray() : [];
    const productMap = new Map(products.map(p => [String(p._id), p]));
    const low = [];
    for (const config of configs) {
      const product = productMap.get(String(config.productId));
      if (!product) continue;
      const variant = config.variantCode === "PRODUCT" ? null : (product.variants || []).find(v => String(v.variantCode || v.sku || v._id || v.name) === String(config.variantCode));
      if (config.variantCode !== "PRODUCT" && !variant) continue;
      const physicalQty = variant ? Number(variant.qty || 0) : Number(product.qty || 0);
      const reservedQty = variant ? Number(variant.reservedQty || 0) : Number(product.reservedQty || 0);
      const available = Math.max(0, physicalQty - reservedQty);
      const threshold = Math.max(0, Number(config.threshold) || 0);
      const below = available <= threshold;
      await db.collection("stockalertconfigs").updateOne({ _id: config._id }, { $set: { belowThreshold: below, lastCheckedQty: available, ...(below ? { lastTriggeredAt: new Date() } : {}) } });
      if (below) low.push({ product, variant, available, threshold });
    }
    low.sort((a, b) => a.available - b.available);
    const date = new Date(scheduledTime).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const lines = ["NHAT KHANG BIKE - BAO CAO TON KHO", "Ngay: " + date, "San pham/ bien the can chu y: " + low.length, ""];
    if (!low.length) lines.push("Ton kho on dinh.");
    else low.slice(0, 60).forEach((x, i) => lines.push((i + 1) + ". " + (x.product.title || "San pham") + " | " + (x.variant?.name || x.variant?.variantCode || x.product.code || "") + " | Con " + x.available + " (nguong " + x.threshold + ")"));
    const token = String(env.ZALO_OA_ACCESS_TOKEN || "").trim(), userId = String(env.ZALO_USER_ID || "").trim();
    let delivery = { status: "pending_setup", error: "Missing ZALO_OA_ACCESS_TOKEN or ZALO_USER_ID." };
    if (token && userId) {
      const response = await fetch("https://openapi.zalo.me/v3.0/oa/message/cs", { method: "POST", headers: { "access_token": token, "content-type": "application/json" }, body: JSON.stringify({ recipient: { user_id: userId }, message: { text: lines.join("\n").slice(0, 1950) } }) });
      const data = await response.json().catch(() => ({}));
      delivery = Number(data.error) === 0 ? { status: "sent" } : { status: "failed", error: data.message || ("Zalo API error " + data.error) };
    }
    const result = { success: delivery.status === "sent", checked: configs.length, low: low.length, delivery };
    const runStatus = delivery.status === "pending_setup" ? "blocked" : delivery.status === "failed" ? "partial" : "success";
    await runs.updateOne({ _id: runId }, { $set: { status: runStatus, finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } });
    return result;
  } catch (error) {
    await runs.updateOne({ _id: runId }, { $set: { status: "failed", finishedAt: new Date(), error: error?.message || String(error) } });
    throw error;
  }
}

async function ensureWorkerCronRun(db, job, id, scheduledTime, result) {
  const now = new Date();
  const status = result?.skipped ? "skipped" : result?.success === false ? "partial" : "success";
  await db.collection("worker_cron_runs").updateOne(
    { _id: id },
    { $setOnInsert: { job, status, scheduledTime: new Date(scheduledTime), startedAt: new Date(scheduledTime), finishedAt: now, result: result || {}, createdAt: now } },
    { upsert: true },
  );
}

async function runWorkerCronTask(db, job, runId, scheduledTime, task) {
  const runs = db.collection("worker_cron_runs");
  const startedAt = new Date();
  // Atomically claim this scheduled minute. A deterministic _id plus insertOne
  // prevents overlapping Cloudflare invocations from executing the same task twice.
  try {
    await runs.insertOne({ _id: runId, job, status: "running", startedAt, scheduledTime: new Date(scheduledTime), error: null, errorMessage: null, createdAt: startedAt });
  } catch (error) {
    if (error?.code === 11000 || error?.codeName === "DuplicateKey") {
      console.log("[Worker Cron] " + job + " skipped: already claimed", runId);
      return { success: true, skipped: true, reason: "already_claimed" };
    }
    throw error;
  }
  try {
    const result = await task();
    const errors = [];
    if (result?.error) errors.push(String(result.error));
    if (result?.message && result?.success === false) errors.push(String(result.message));
    if (Array.isArray(result?.errors)) errors.push(...result.errors.map(x => typeof x === "string" ? x : (x.error || x.message || JSON.stringify(x))));
    if (Array.isArray(result?.unmatched)) errors.push(...result.unmatched.map(x => x.reason || x.message || JSON.stringify(x)));
    if (Array.isArray(result?.results)) {
      for (const item of result.results) if (item?.status === "failed" || item?.error || item?.message) errors.push(item.error || item.message || (item.shopId ? "Shop " + item.shopId + " thất bại" : JSON.stringify(item)));
    }
    if (result?.delivery?.error) errors.push(String(result.delivery.error));
    const status = result?.skipped ? "skipped" : result?.blocked ? "blocked" : result?.success === false ? (errors.length ? "partial" : "failed") : "success";
    await runs.updateOne({ _id: runId }, { $set: {
      job, status, finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(),
      result: result || {}, error: errors.length ? errors.slice(0, 30).join(" | ") : null,
      errorMessage: errors.length ? errors.slice(0, 30).join(" | ") : null,
      errorDetails: errors.slice(0, 100),
    } });
    console.log("[Worker Cron] " + job + " " + status + ":", JSON.stringify({ result, errors }));
    return result;
  } catch (error) {
    const message = error?.message || String(error);
    const detail = { name: error?.name || "Error", message, stack: String(error?.stack || "").split("\n").slice(0, 8).join("\n") };
    await runs.updateOne({ _id: runId }, { $set: {
      job, status: "failed", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(),
      error: message, errorMessage: message, errorDetails: [detail],
    } });
    console.error("[Worker Cron] " + job + " failed:", detail);
    return { success: false, error: message, errorDetails: [detail] };
  }
}

async function applyFiveMinuteCronRollout(db) {
  const settings = db.collection("worker_cron_settings");
  const marker = await settings.findOne({ _id: "__five_minute_rollout" });
  if (marker?.applied === true) return;
  const jobIds = ["shopee_order_sync","shopee_auto_stock","shopee_stock_sync","shopee_auto_review","shopee_review_sync","shopee_document_poll","shopee_monthly_documents","low_stock_alert","inventory_reservation_reconciliation"];
  await settings.bulkWrite(jobIds.map(jobId => ({ updateOne: { filter: { _id: jobId }, update: { $set: { jobId, intervalMinutes: 5, updatedAt: new Date(), rollout: "five-minute-test" } }, upsert: true } })));
  await Promise.all([
    db.collection("shopeeautostocksettings").updateOne({ _id: "SHOPEE_AUTO_STOCK" }, { $set: { intervalMinutes: 5 } }),
    db.collection("shopeestocksyncsettings").updateOne({ _id: "global" }, { $set: { intervalMinutes: 5 } }),
    db.collection("shopeeautoreviewsettings").updateOne({ _id: "global" }, { $set: { intervalMinutes: 5 } }),
  ]);
  await settings.updateOne({ _id: "__five_minute_rollout" }, { $set: { applied: true, appliedAt: new Date(), jobIds } }, { upsert: true });
}
async function workerCronIntervalDue(db, jobId, scheduledTime, fallbackMinutes) {
  const setting = await db.collection("worker_cron_settings").findOne({ _id: jobId });
  const intervalMinutes = Math.max(5, Number(setting?.intervalMinutes) || fallbackMinutes);
  const latest = await db.collection("worker_cron_runs").find({ job: jobId, status: { $in: ["success", "partial", "failed", "blocked"] } }).sort({ finishedAt: -1, scheduledTime: -1 }).limit(1).next();
  const lastRunAt = latest?.finishedAt || latest?.scheduledTime || null;
  return { due: !lastRunAt || scheduledTime - new Date(lastRunAt).getTime() >= intervalMinutes * 60000, intervalMinutes };
}
async function runWorkerScheduledJob(env, cronExpression, scheduledTime) {
  if (!env.MONGODB_URI) throw new Error("Missing MONGODB_URI for scheduled Worker");
  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const db = client.db("nhatkhang");
    const time = new Date(scheduledTime);
    const minuteKey = time.toISOString().slice(0, 16);
    if (cronExpression === "*/5 * * * *") {
      await applyFiveMinuteCronRollout(db);
      // Run Shopee order sync on the five-minute Worker schedule.
      await runWorkerCronTask(db, "shopee_order_sync", "shopee-order-sync:" + minuteKey, scheduledTime, () => runWorkerShopeeOrderSync(env, db, scheduledTime));
      const stockSyncSettings = await db.collection("shopeestocksyncsettings").findOne({ _id: "global" });
      const stockSyncIntervalMinutes = Math.max(5, Number(stockSyncSettings?.intervalMinutes) || 5);
      const stockSyncLastRunAt = stockSyncSettings?.lastRunAt ? new Date(stockSyncSettings.lastRunAt).getTime() : 0;
      if (stockSyncSettings?.enabled === true && scheduledTime - stockSyncLastRunAt >= stockSyncIntervalMinutes * 60000) {
        await runWorkerCronTask(db, "shopee_stock_sync", "shopee-stock-sync:" + minuteKey, scheduledTime, () => runWorkerShopeeStockSync(env, db, scheduledTime));
      }

      // Read auto-stock settings first. Do not create noisy "skipped" history rows
      // while disabled or while the configured interval has not elapsed.
      const autoStockSettings = await db.collection("shopeeautostocksettings").findOne({ _id: "SHOPEE_AUTO_STOCK" });
      const autoStockIntervalMinutes = Math.max(5, Number(autoStockSettings?.intervalMinutes) || 5);
      const autoStockLastRunAt = autoStockSettings?.lastRunAt ? new Date(autoStockSettings.lastRunAt).getTime() : 0;
      if (autoStockSettings?.enabled === true && scheduledTime - autoStockLastRunAt >= autoStockIntervalMinutes * 60000) {
        await runWorkerCronTask(db, "shopee_auto_stock", "shopee-auto-stock:" + minuteKey, scheduledTime, async () => {
          const req = new Request("https://worker.internal/api/shopee/auto-stock/run", { method: "POST", headers: { "content-type": "application/json", "x-worker-internal-cron": env.JWT_SECRET || "" }, body: "{}" });
          const response = await handleShopeeCoreWrites(req, env, db, corsHeaders(req), new URL(req.url), client);
          const result = await response.json().catch(() => ({ success: false, message: "Auto-stock API returned invalid JSON" }));
          if (!response.ok && result.success !== false) return { ...result, success: false, error: "HTTP " + response.status };
          return result;
        });
      }

      // Auto-review only writes a run record when enabled and due.
      const autoReviewSettings = await db.collection("shopeeautoreviewsettings").findOne({ _id: "global" });
      const autoReviewIntervalMs = Math.max(5, Number(autoReviewSettings?.intervalMinutes) || 5) * 60000;
      const autoReviewLastRunAt = autoReviewSettings?.lastRunAt ? new Date(autoReviewSettings.lastRunAt).getTime() : 0;
      if (autoReviewSettings?.enabled === true && scheduledTime - autoReviewLastRunAt >= autoReviewIntervalMs) {
        await runWorkerCronTask(db, "shopee_auto_review", "shopee-auto-review:" + minuteKey, scheduledTime, async () => {
          const req = new Request("https://worker.internal/api/shopee/reviews/auto-reply/run", { method: "POST", headers: { "content-type": "application/json", "x-worker-internal-cron": env.JWT_SECRET || "" }, body: "{}" });
          const response = await handleShopeeCoreWrites(req, env, db, corsHeaders(req), new URL(req.url), client);
          const result = await response.json().catch(() => ({ success: false, message: "Auto-review API returned invalid JSON" }));
          if (!response.ok && result.success !== false) return { ...result, success: false, error: "HTTP " + response.status };
          return result;
        });
      }

      const documentPollDue = await workerCronIntervalDue(db, "shopee_document_poll", scheduledTime, 5);
      if (documentPollDue.due) await runWorkerCronTask(db, "shopee_document_poll", "shopee-document-poll:" + minuteKey, scheduledTime, () => runWorkerShopeeDocumentPoll(env, db, scheduledTime));
      const monthlyDue = await workerCronIntervalDue(db, "shopee_monthly_documents", scheduledTime, 5);
      if (monthlyDue.due) await runWorkerCronTask(db, "shopee_monthly_documents", "shopee-monthly-documents:" + minuteKey, scheduledTime, () => runWorkerShopeeMonthlyDocuments(env, db, scheduledTime));
      const reviewSyncDue = await workerCronIntervalDue(db, "shopee_review_sync", scheduledTime, 5);
      if (reviewSyncDue.due) await runWorkerCronTask(db, "shopee_review_sync", "shopee-review-sync:" + minuteKey, scheduledTime, () => runWorkerShopeeReviewSync(env, db, scheduledTime));
      const lowStockDue = await workerCronIntervalDue(db, "low_stock_alert", scheduledTime, 5);
      if (lowStockDue.due) await runWorkerCronTask(db, "low_stock_alert", "low-stock-alert:" + minuteKey, scheduledTime, () => runWorkerLowStockAlert(env, db, scheduledTime));
      const reservationDue = await workerCronIntervalDue(db, "inventory_reservation_reconciliation", scheduledTime, 5);
      if (reservationDue.due) await runWorkerCronTask(db, "inventory_reservation_reconciliation", "inventory-reservation:" + minuteKey, scheduledTime, () => reconcileWorkerInventoryReservations(db));
      return;
    }
    console.warn("[Worker Cron] No handler registered for cron:", cronExpression);
  } finally {
    await client.close().catch(() => {});
  }
}
async function recordWorkerCronDispatcherFailure(env, controller, error) {
  const scheduledAt = new Date(controller?.scheduledTime || Date.now());
  const cron = String(controller?.cron || "unknown");
  const detail = {
    cron,
    scheduledTime: scheduledAt.toISOString(),
    name: error?.name || "Error",
    message: error?.message || String(error),
    stack: String(error?.stack || "").split("\\n").slice(0, 8).join("\\n"),
  };
  console.error("[Worker Cron] Dispatcher failed:", JSON.stringify(detail));
  if (!env.MONGODB_URI) return;
  let client;
  try {
    client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
    await client.connect();
    const db = client.db("nhatkhang");
    const runId = "cron-dispatcher:" + cron.replace(/[^a-zA-Z0-9_-]/g, "_") + ":" + scheduledAt.toISOString();
    await db.collection("worker_cron_runs").updateOne(
      { _id: runId },
      { $set: {
        job: "cron_dispatcher",
        cron,
        status: "failed",
        scheduledTime: scheduledAt,
        startedAt: scheduledAt,
        finishedAt: new Date(),
        error: detail.message,
        errorMessage: detail.message,
        errorDetails: [detail],
      }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
  } catch (persistError) {
    console.error("[Worker Cron] Could not persist dispatcher failure:", persistError?.message || String(persistError));
  } finally {
    if (client) await client.close().catch(() => {});
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runWorkerScheduledJob(env, controller.cron, controller.scheduledTime).catch(error => recordWorkerCronDispatcherFailure(env, controller, error)));
  },
  async fetch(request, env) {
    const headers = corsHeaders(request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/__worker_health") {
      return json({ status: "ok", service: "nkbike-worker", mode: "standalone", timestamp: new Date().toISOString() }, 200, headers);
    }

    if (path === "/api/health") {
      if (!env.MONGODB_URI) return json({ status: "error", service: "nkbike-worker", message: "Missing MONGODB_URI secret" }, 503, headers);
      let client;
      try {
        client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
        await client.connect();
        await client.db("nhatkhang").command({ ping: 1 });
        return json({ status: "ok", service: "nkbike-worker", database: "nhatkhang", databaseStatus: "connected", timestamp: new Date().toISOString() }, 200, headers);
      } catch (error) {
        return json({ status: "error", service: "nkbike-worker", message: "MongoDB connection failed", detail: error?.message || "Unknown error" }, 503, headers);
      } finally {
        if (client) await client.close().catch(() => {});
      }
    }

    if (!env.MONGODB_URI) {
      return json({ success: false, error: "MISSING_MONGODB_URI", message: "Worker chưa được cấu hình secret MONGODB_URI" }, 503, headers);
    }

    let client;
    try {
      client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
      await client.connect();
      const db = client.db("nhatkhang");




      if (path === "/api/inventory" || path.startsWith("/api/inventory/") || path === "/api/inventory-batch" || path.startsWith("/api/inventory-batch/") || path === "/api/inventory-history" || path.startsWith("/api/inventory-history/")) {
        if (request.method === "GET" || (request.method === "POST" && path === "/api/inventory/reservations/reconcile")) return await handleInventoryRead(request, env, db, headers, url);
        return await handleInventoryMutations(request, env, db, client, headers, url);
      }


      if (path === "/api/categorys" || path.startsWith("/api/categorys/")) {
        return await handleCategories(request, env, db, headers, url);
      }
      if (path === "/api/admin/cost-management" || path.startsWith("/api/admin/cost-management/")) {
        if (["GET", "PATCH", "POST"].includes(request.method)) return await handleCostRead(request, env, db, headers, url);
      }

      if (path === "/api/customers" || path.startsWith("/api/customers/")) {
        if (request.method === "GET") return await handleCustomerRead(request, env, db, headers, url);
        if (["POST","PUT","PATCH","DELETE"].includes(request.method)) return await handleCustomerMutations(request,env,db,headers,url);
      }
      if (path === "/api/vehicles" || path.startsWith("/api/vehicles/")) {
        if (request.method === "GET") return await handleVehicleRead(request, env, db, headers, url);
        if (["POST","PUT","DELETE"].includes(request.method)) return await handleVehicleMutations(request,env,db,headers,url);
      }



      if (["/api/tiktok/shops","/api/tiktok/orders","/api/tiktok/products","/api/tiktok/returns","/api/tiktok/internal-products","/api/tiktok/sku-mappings","/api/tiktok/analytics"].includes(path) && request.method === "GET") {
        return await handleTikTokReads(request, env, db, headers, url);
      }
      if ((path.startsWith("/api/tiktok/shops/") && request.method === "DELETE") || (path === "/api/tiktok/sku-mappings" && request.method === "POST")) {
        return await handleTikTokWrites(request, env, db, headers, url);
      }

      if (path === "/api/shopee/orders" || path === "/api/shopee/sync/status") {
        if (request.method === "GET") return await handleShopeeOrderReads(request, env, db, headers, url);
      }
      if (path.startsWith("/api/shopee/stock/") || path.startsWith("/api/shopee/auto-stock/") || path === "/api/shopee/rawdata-backfill/status" || /^\/api\/shopee\/orders\/[^/]+\/stock$/.test(path) || /^\/api\/shopee\/orders\/[^/]+\/stock\/history$/.test(path)) {
        if (request.method === "GET") return await handleShopeeStockRead(request, env, db, headers, url);
      }
      if (path === "/api/shopee/cron/settings" && request.method === "PUT") {
        const body = await request.json().catch(() => ({}));
        const admin = await requireAdmin(request, env, db.collection("users"));
        if (admin.error) return admin.error;
        const jobId = String(body.jobId || "").trim();
        const allowed = new Set(["shopee_order_sync","shopee_auto_stock","shopee_stock_sync","shopee_auto_review","shopee_review_sync","shopee_document_poll","shopee_monthly_documents","low_stock_alert","inventory_reservation_reconciliation"]);
        const intervalMinutes = Number(body.intervalMinutes);
        if (!allowed.has(jobId)) return json({ success:false, message:"Cron không hợp lệ hoặc không cho phép chỉnh chu kỳ." },400,headers);
        if (!Number.isInteger(intervalMinutes) || ![5,10,15,30,60,1440,43200].includes(intervalMinutes)) return json({ success:false, message:"Chu kỳ không hợp lệ." },400,headers);
        const saved = { _id:jobId, jobId, intervalMinutes, updatedAt:new Date(), updatedBy:admin.user?._id || admin.user?.id || null };
        await db.collection("worker_cron_settings").updateOne({ _id:jobId }, { $set:saved }, { upsert:true });
        return json({ success:true, data:saved },200,headers);
      }
      if (path === "/api/shopee/cron/status" && request.method === "GET") {
        const admin = await requireAdmin(request, env, db.collection("users"));
        if (admin.error) return admin.error;
        const [runs, autoStockSettings, stockSyncSettings, autoReviewSettings, cronSettings] = await Promise.all([
          db.collection("worker_cron_runs").find({ job: { $in: ["cron_dispatcher", "shopee_order_sync", "shopee_auto_stock", "shopee_stock_sync", "shopee_auto_review", "shopee_review_sync", "shopee_document_poll", "shopee_monthly_documents", "low_stock_alert", "inventory_reservation_reconciliation"] } }).sort({ scheduledTime: -1 }).limit(100).toArray(),
          db.collection("shopeeautostocksettings").findOne({ _id: "SHOPEE_AUTO_STOCK" }),
          db.collection("shopeestocksyncsettings").findOne({ _id: "global" }),
          db.collection("shopeeautoreviewsettings").findOne({ _id: "global" }),
          db.collection("worker_cron_settings").find({}).toArray()
        ]);
        const configuredIntervals = Object.fromEntries(cronSettings.map(item => [item._id, Number(item.intervalMinutes)]));
        const intervalDefaults = { shopee_order_sync:5, shopee_auto_stock:5, shopee_stock_sync:5, shopee_auto_review:5, shopee_review_sync:5, shopee_document_poll:5, shopee_monthly_documents:5, low_stock_alert:5, inventory_reservation_reconciliation:5 };
        const jobs = [
          { id: "cron_dispatcher", name: "Bộ điều phối Cron", cron: "Theo lịch Worker", timezone: "UTC" },
          { id: "shopee_order_sync", name: "Đồng bộ đơn Shopee", cron: "Worker kiểm tra mỗi phút", timezone: "UTC", intervalMinutes: 5 },
          { id: "shopee_auto_stock", name: "Tự động xử lý đơn và tồn kho", cron: `Mỗi ${intervalDefaults.shopee_auto_stock} phút`, timezone: "UTC", enabled: autoStockSettings?.enabled === true, intervalMinutes: 5 },
          { id: "shopee_stock_sync", name: "Đồng bộ tồn kho lên Shopee", cron: `Mỗi ${intervalDefaults.shopee_stock_sync} phút`, timezone: "UTC", enabled: stockSyncSettings?.enabled === true, intervalMinutes: 5 },
          { id: "shopee_auto_review", name: "Tự động trả lời đánh giá", cron: `Mỗi ${intervalDefaults.shopee_auto_review} phút`, timezone: "UTC", enabled: autoReviewSettings?.enabled === true, intervalMinutes: 5 },
          { id: "shopee_review_sync", name: "Đồng bộ đánh giá", cron: "Worker kiểm tra mỗi phút", timezone: "UTC", intervalMinutes: 5 },
          { id: "shopee_document_poll", name: "Kiểm tra chứng từ", cron: "Worker kiểm tra mỗi phút", timezone: "UTC", intervalMinutes: 5 },
          { id: "shopee_monthly_documents", name: "Tạo chứng từ tháng trước (08:01 ngày 2 Việt Nam)", cron: "Lịch tháng · ngày 2", timezone: "UTC", intervalMinutes: 5 },
          { id: "low_stock_alert", name: "Cảnh báo tồn kho Zalo", cron: "Worker kiểm tra mỗi phút", timezone: "UTC", intervalMinutes: 5 },
          { id: "inventory_reservation_reconciliation", name: "Đối soát giữ hàng", cron: "Worker kiểm tra mỗi phút", timezone: "UTC", intervalMinutes: 5 }
        ];
        const latest = new Map();
        for (const run of runs) if (!latest.has(run.job)) latest.set(run.job, run);
        const enrichedJobs = jobs.map(job => {
          const run = latest.get(job.id) || null;
          const errorParts = [];
          if (run?.errorMessage || run?.error) errorParts.push(String(run.errorMessage || run.error));
          if (Array.isArray(run?.errorDetails)) errorParts.push(...run.errorDetails.map(item => typeof item === "string" ? item : (item.message || JSON.stringify(item))));
          if (Array.isArray(run?.result?.errors)) errorParts.push(...run.result.errors.map(item => typeof item === "string" ? item : (item.error || item.message || JSON.stringify(item))));
          if (run?.result?.delivery?.error) errorParts.push(String(run.result.delivery.error));
          if (Array.isArray(run?.result?.results)) for (const item of run.result.results) if (item?.status === "failed" || item?.error || item?.message) errorParts.push(item.error || item.message || JSON.stringify(item));
          return { enabled: true, ...job, intervalMinutes: configuredIntervals[job.id] || job.intervalMinutes, latest: run ? { ...run, errorMessage: [...new Set(errorParts)].join("\\n") || null } : null };
        });
        const failedRuns = runs.filter(run => ["failed", "partial", "blocked"].includes(run.status));
        return json({ success: true, worker: "nkbike-api-staging", timezone: "UTC", vietnamTimezone: "Asia/Ho_Chi_Minh", jobs: enrichedJobs, summary: { total: jobs.length, failed: failedRuns.filter(run => run.status === "failed").length, partial: failedRuns.filter(run => run.status === "partial").length, blocked: failedRuns.filter(run => run.status === "blocked").length, running: runs.filter(run => run.status === "running").length }, recentRuns: runs.slice(0, 50).map(run => ({ ...run, errorMessage: run.errorMessage || run.error || null })), checkedAt: new Date() }, 200, headers);
      }
      if (path === "/api/shopee/auth" && request.method === "GET") return await handleShopeeCoreWrites(request,env,db,headers,url,client);
      if (path === "/api/shopee/callback" && request.method === "GET") return await workerShopeeCallback(request,env,db,headers,url);
      if (path === "/api/shopee/chat/review-tasks" || /^\/api\/shopee\/chat\/review-tasks\/[^/]+$/.test(path)) return await handleShopeeReturns(request,env,db,headers,url,client);
      if (path.startsWith("/api/shopee/inventory/")) return await handleShopeeInventory(request,env,db,headers,url,client);
      if (path.startsWith("/api/shopee/chat/")) return await handleShopeeChat(request,env,db,headers,url);
      if (["/api/shopee/reviews","/api/shopee/reviews/all","/api/shopee/reviews/auto-reply/history"].includes(path) && request.method === "GET") return await handleShopeeCoreWrites(request,env,db,headers,url,client);
      if (path.startsWith("/api/shopee/returns/") || path === "/api/shopee/returns") return await handleShopeeReturns(request,env,db,headers,url,client);
      if ((path.startsWith("/api/shopee/management/") && !path.startsWith("/api/shopee/management/products")) || path.startsWith("/api/shopee/reviews/") || path.startsWith("/api/shopee/sync-runs/") || (path === "/api/shopee/shops" && request.method === "GET")) {
        if (request.method === "GET") return await handleShopeeReadManagement(request, env, db, headers, url);
      }
      if (/^\/api\/shopee\/orders\/[^/]+\/stock\/(preview|reserve|deduct|release)$/.test(path) && request.method === "POST") return await handleShopeeStockActions(request,env,db,headers,url,client);
      if (/^\/api\/shopee\/stock\/orders\/[^/]+\/(reserve|deduct|release)$/.test(path) && request.method === "POST") return await handleShopeeStockActions(request,env,db,headers,url,client);
      if (/^\/api\/shopee\/orders\/[^/]+\/returns\/receive$/.test(path) && request.method === "POST") return await handleShopeeOrderReturnReceive(request,env,db,headers,url,client);
      if (path.startsWith("/api/shopee/") && ["POST","PUT","PATCH","DELETE","GET"].includes(request.method)) {
        if (path === "/api/shopee/orders" && request.method === "GET") return await handleShopeeOrderReads(request,env,db,headers,url);
        if (path.startsWith("/api/shopee/management/products") || path.startsWith("/api/shopee/stock-sync/") || path.startsWith("/api/shopee/rawdata-backfill/") || path.startsWith("/api/shopee/revenue/") || path.startsWith("/api/shopee/documents") || ["POST","PUT","PATCH","DELETE"].includes(request.method) || path==="/api/shopee/orders/sync" || path==="/api/shopee/sync-runs/run" || /^\/api\/shopee\/orders\/[^/]+$/.test(path)) return await handleShopeeCoreWrites(request,env,db,headers,url,client);
      }

      if (path === "/api/orders" || path.startsWith("/api/orders/")) {
        if (request.method === "POST" && path === "/api/orders") {
          const admin = await requireAdmin(request, env, db.collection("users"));
          if (admin.error) return admin.error;
          return await handleOrderCreate(request, env, db, headers, client);
        }
        if (request.method === "GET") return await handleOrderReads(request, env, db, headers, url);
        const admin = await requireAdmin(request, env, db.collection("users"));
        if (admin.error) return admin.error;
        if (request.method === "PUT" || request.method === "POST") return await handleOrderLifecycle(request, env, db, headers, url, client);
      }

      if (path === "/api/admin/order-outcomes" || path.startsWith("/api/admin/order-outcomes/")) {
        if (request.method === "GET") return await handleOrderOutcome(request, env, db, headers, url);
      }

      if (path === "/api/admin/sku" || path.startsWith("/api/admin/sku/")) {
        if (request.method === "GET") return await handleSkuManagement(request, env, db, headers, url);
      }
      if (path === "/api/analytics/track" || path === "/api/analytics/dashboard") {
        if (["POST","GET"].includes(request.method)) return await handleAnalytics(request, env, db, headers, url);
      }

      if (path === "/api/tax/overview" || path.startsWith("/api/tax/")) return await handleTax(request, env, db, headers, url);
      if (path === "/api/stock-alerts" || path.startsWith("/api/stock-alerts/")) return await handleStockAlerts(request, env, db, headers, url);

      if ((path === "/api/users" || path.startsWith("/api/user/")) && request.method === "GET") {
        return await handleUsers(request, env, db, headers, url);
      }
      if (path.startsWith("/api/user/") && ["PATCH","DELETE"].includes(request.method) || path === "/api/admin/change-password" && request.method === "PUT") {
        return await handleUserMutations(request,env,db,headers,url);
      }

      if ((path === "/api/products" && ["POST","PATCH"].includes(request.method)) || (/^\/api\/products\/[^/]+$/.test(path) && request.method === "DELETE")) {
        return await handleProductMutations(request, env, db, headers, url);
      }

      if ((path === "/api/products" || path.startsWith("/api/products/") || path.startsWith("/api/product/")) && request.method === "GET") {
        const reviewMatch = path.match(/^\/api\/products\/([^/]+)\/reviews$/);
        if (reviewMatch) return await handleProductReviews(request, db, headers, url, reviewMatch[1]);
        return await handleProducts(request, env, db, headers, url);
      }

      if (path === "/api/signin" && request.method === "POST") {
        return await handleSignIn(request, env, db, headers);
      }

      if (path === "/api/signup" && request.method === "POST") {
        return await handleSignUp(request, db, headers);
      }

      if (path === "/api/signout" && request.method === "POST") {
        return await handleSignOut(request, env, db, headers);
      }

      if (path === "/api/categorys" || path.startsWith("/api/categorys/")) {
        if (["GET", "POST", "PATCH", "DELETE"].includes(request.method)) {
          return await handleCategories(request, env, db, headers, url);
        }
      }

      if (path === "/api/settings" || path === "/api/settings/reset") {
        if (["GET", "PUT"].includes(request.method) || (path.endsWith("/reset") && request.method === "POST")) {
          return await handleSettings(request, env, db, headers, url);
        }
      }

      return json({
        success: false,
        error: "API_NOT_MIGRATED",
        message: "This API route has not been migrated to the standalone Worker yet.",
        path,
      }, 501, headers);
    } catch (error) {
      return json({
        success: false,
        error: "WORKER_API_ERROR",
        message: "Worker API request failed",
        detail: error?.message || "Unknown error",
      }, 500, headers);
    } finally {
      if (client) await client.close().catch(() => {});
    }
  },
};
