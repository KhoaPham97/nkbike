import { MongoClient, ObjectId } from "mongodb";
import bcrypt from "bcryptjs";

const ALLOWED_ORIGINS = new Set([
  "https://nk-admin.onrender.com",
  "https://nk-admin.phamdangkhoa0403.workers.dev",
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
    db.collection("orders").find({ "items.productId": { $in: ids }, status: { $in: ["pending", "confirmed", "shipping"] }, stockReserved: true }, { projection: { items: 1 } }).toArray(),
    db.collection("inventorybatches").find({ productId: { $in: ids }, isActive: true }, { projection: { productId: 1, variantCode: 1, variantName: 1, remainingQty: 1 } }).toArray(),
  ]) : [[], [], []];
  const batchCode = new Map(), batchName = new Map(), batchProduct = new Map();
  for (const b of batches) {
    const pid = String(b.productId), code = String(b.variantCode || "").trim(), name = String(b.variantName || "").trim().toLowerCase();
    const map = code ? batchCode : name ? batchName : batchProduct, key = code ? pid + ":" + code : name ? pid + ":" + name : pid;
    const v = map.get(key) || { physicalQty: 0 }; v.physicalQty += Math.max(0, Number(b.remainingQty) || 0); map.set(key, v);
  }
  const heldWebsiteCode = new Map(), heldWebsiteName = new Map(), heldWebsiteProduct = new Map();
  for (const order of websiteOrders) for (const item of order.items || []) {
    if (!item.productId) continue;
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

async function reconcileWorkerInventoryReservations(db) {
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

    const shouldApply = unmatched.length === 0;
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
      success: true, applied: shouldApply, blocked: unmatched.length > 0,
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

async function runWorkerScheduledJob(env, cronExpression, scheduledTime) {
  if (cronExpression !== "17 20 * * *") {
    console.warn("[Worker Cron] No handler registered for cron:", cronExpression);
    return;
  }
  if (!env.MONGODB_URI) throw new Error("Missing MONGODB_URI for scheduled Worker");
  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  const startedAt = new Date();
  const dayKey = new Date(scheduledTime).toISOString().slice(0, 10);
  const runId = "inventory-reservation:" + dayKey;
  try {
    await client.connect();
    const db = client.db("nhatkhang");
    const runs = db.collection("worker_cron_runs");
    await runs.updateOne(
      { _id: runId },
      { $set: { job: "inventory_reservation_reconciliation", status: "running", startedAt, scheduledTime: new Date(scheduledTime) }, $setOnInsert: { createdAt: startedAt } },
      { upsert: true },
    );
    const result = await reconcileWorkerInventoryReservations(db);
    await runs.updateOne(
      { _id: runId },
      { $set: { status: result.success ? (result.blocked ? "blocked" : "success") : "skipped", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), result } },
    );
    console.log("[Worker Cron] Inventory reservation reconciliation:", JSON.stringify(result.summary || result));
  } catch (error) {
    await client.db("nhatkhang").collection("worker_cron_runs").updateOne(
      { _id: runId },
      { $set: { status: "failed", finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), error: error?.message || String(error) } },
      { upsert: true },
    ).catch(() => {});
    console.error("[Worker Cron] Inventory reservation reconciliation failed:", error);
    throw error;
  } finally {
    await client.close().catch(() => {});
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runWorkerScheduledJob(env, controller.cron, controller.scheduledTime));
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


      if ((path === "/api/users" || path.startsWith("/api/user/")) && request.method === "GET") {
        return await handleUsers(request, env, db, headers, url);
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
