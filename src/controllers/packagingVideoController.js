const cloudinary = require("cloudinary").v2;
const ShopeeOrder = require("../models/ShopeeOrder");
const TikTokOrder = require("../models/TikTokOrder");
const Order = require("../models/orders");
const PackagingVideo = require("../models/PackagingVideo");

const MAX_SECONDS = 180;
const MAX_BYTES = 100 * 1024 * 1024;
const FOLDER = "nhat-khang-bike/packaging-evidence";

function configureCloudinary() {
  const missing = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"].filter((key) => !process.env[key]);
  if (missing.length) { const error = new Error("Cloudinary chưa được cấu hình đầy đủ."); error.statusCode = 503; throw error; }
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
}

function trackingFilter(value) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = new RegExp("^" + escaped + "$", "i");
  return { $or: [
    { trackingNumber: exact }, { trackingNo: exact }, { tracking_number: exact },
    { logisticsTrackingNo: exact }, { logisticsTrackingNumber: exact },
    { "rawData.tracking_number": exact }, { "rawData.trackingNumber": exact },
    { "rawData.logistics_tracking_no": exact },
    { "rawData.shipping.tracking_number": exact },
    { "rawData.shipping_info.tracking_number": exact },
    { "rawData.shippingInfo.trackingNumber": exact },
    { "rawData.tracking_info.tracking_number": exact },
    { "rawData.package_list.tracking_number": exact },
    { "rawData.packages.tracking_number": exact },
    { "rawData.package_info.tracking_number": exact },
  ] };
}

function publicOrder(platform, row) {
  if (!row) return null;
  const id = String(platform === "shopee" ? row.orderSn : platform === "tiktok" ? row.orderId : row._id);
  const raw = row.rawData || {};
  const trackingNumber = String(row.trackingNumber || row.trackingNo || row.tracking_number || row.logisticsTrackingNo ||
    raw.tracking_number || raw.trackingNumber || raw.logistics_tracking_no || raw.shipping?.tracking_number ||
    raw.shipping_info?.tracking_number || raw.shippingInfo?.trackingNumber || raw.tracking_info?.tracking_number ||
    raw.package_list?.find((p) => p.tracking_number)?.tracking_number || raw.packages?.find((p) => p.tracking_number)?.tracking_number || raw.package_info?.tracking_number || "");
  const items = (row.items || []).map((item) => ({
    name: item.itemName || item.productName || item.productTitle || "Sản phẩm",
    variant: item.modelName || item.skuName || item.variantName || "",
    sku: item.variationSku || item.itemSku || item.sellerSku || item.variantCode || "",
    quantity: Number(item.quantity || item.qty || 0),
  }));
  return {
    platform, orderId: id, orderCode: id, trackingNumber,
    shopId: String(row.shopId || ""), status: row.orderStatus || row.status || row.status || "",
    createdAt: row.createTime || row.created_at || row.createdAt || null,
    items,
  };
}

exports.lookupOrder = async (req, res) => {
  try {
    const tracking = String(req.query.trackingNumber || "").trim().slice(0, 100);
    if (!tracking) return res.status(400).json({ success: false, message: "Vui lòng nhập mã vận đơn." });
    const filter = trackingFilter(tracking);
    const [shopee, tiktok, website] = await Promise.all([
      ShopeeOrder.find(filter).limit(2).lean(),
      TikTokOrder.find(filter).limit(2).lean(),
      Order.find({ $or: [
        { trackingNumber: tracking }, { trackingNo: tracking }, { tracking_number: tracking },
        { shippingTrackingNumber: tracking }, { "shipping.trackingNumber": tracking },
      ] }).limit(2).lean(),
    ]);
    const matches = [
      ...shopee.map((x) => publicOrder("shopee", x)),
      ...tiktok.map((x) => publicOrder("tiktok", x)),
      ...website.map((x) => publicOrder("website", x)),
    ];
    if (!matches.length) return res.status(404).json({ success: false, message: "Không tìm thấy đơn theo mã vận đơn. Kiểm tra đơn đã được đồng bộ và có lưu mã vận đơn chưa." });
    if (matches.length > 1) return res.status(409).json({ success: false, message: "Mã vận đơn khớp nhiều đơn hàng. Vui lòng đối chiếu trên sàn trước khi quay.", matches });
    const order = matches[0];
    order.videos = await PackagingVideo.find({ platform: order.platform, orderId: order.orderId, status: "ready" }).sort({ createdAt: -1 }).select("trackingNumber durationSeconds bytes recordedAt uploadedBy createdAt").lean();
    return res.json({ success: true, order });
  } catch (error) {
    console.error("[packaging-video] lookup:", error);
    return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Không thể tra cứu đơn hàng." });
  }
};

exports.createUploadSignature = async (req, res) => {
  try {
    configureCloudinary();
    const platform = String(req.body.platform || "");
    const orderId = String(req.body.orderId || "").trim();
    const trackingNumber = String(req.body.trackingNumber || "").trim();
    if (!["shopee", "tiktok", "website"].includes(platform) || !orderId || !trackingNumber) {
      return res.status(400).json({ success: false, message: "Thông tin đơn hàng không hợp lệ." });
    }
    const publicId = "pack-" + require("crypto").randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const context = `platform=${platform}|orderId=${orderId}|trackingNumber=${trackingNumber}`;
    const params = { access_mode: "authenticated", context, folder: FOLDER, public_id: publicId, timestamp };
    const signature = cloudinary.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);
    return res.json({
      success: true,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY,
      timestamp, signature, publicId, folder: FOLDER, context,
      resourceType: "video", accessMode: "authenticated",
      maxBytes: MAX_BYTES, maxDurationSeconds: MAX_SECONDS,
    });
  } catch (error) {
    console.error("[packaging-video] sign:", error);
    return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Không thể tạo chữ ký tải video." });
  }
};

exports.completeUpload = async (req, res) => {
  try {
    configureCloudinary();
    const { platform, orderId, trackingNumber, publicId } = req.body || {};
    if (!["shopee", "tiktok", "website"].includes(platform) || !orderId || !trackingNumber ||
        typeof publicId !== "string" || !publicId.startsWith(FOLDER + "/pack-")) {
      return res.status(400).json({ success: false, message: "Dữ liệu video không hợp lệ." });
    }
    const [orderRecord, result] = await Promise.all([
      platform === "shopee" ? ShopeeOrder.findOne({ shopId: String(req.body.shopId || ""), orderSn: String(orderId), trackingNumber: String(trackingNumber) }).lean()
        : platform === "tiktok" ? TikTokOrder.findOne({ shopId: String(req.body.shopId || ""), orderId: String(orderId), trackingNumber: String(trackingNumber) }).lean()
        : Order.findOne({ _id: String(orderId), trackingNumber: String(trackingNumber) }).lean(),
      cloudinary.api.resource(publicId, { resource_type: "video", type: "authenticated" }),
    ]);
    if (!orderRecord) return res.status(409).json({ success: false, message: "Không xác minh được mã vận đơn thuộc đơn hàng này. Video chưa được liên kết." });
    const customContext = result.context?.custom || {};
    if (customContext.platform !== platform || customContext.orderId !== String(orderId) || customContext.trackingNumber !== String(trackingNumber)) {
      return res.status(403).json({ success: false, message: "Thông tin video không khớp đơn hàng đã ký." });
    }
    const duration = Number(result.duration || 0);
    const bytes = Number(result.bytes || 0);
    if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SECONDS || bytes <= 0 || bytes > MAX_BYTES) {
      await cloudinary.uploader.destroy(publicId, { resource_type: "video", type: "authenticated" }).catch(() => {});
      return res.status(422).json({ success: false, message: "Video vượt quá giới hạn 180 giây hoặc 100 MB." });
    }
    const record = await PackagingVideo.create({
      platform, orderId: String(orderId), trackingNumber: String(trackingNumber),
      shopId: String(req.body.shopId || ""), orderCode: String(orderId),
      cloudinaryPublicId: publicId, durationSeconds: duration, bytes,
      format: result.format || "mp4", recordedAt: req.body.recordedAt ? new Date(req.body.recordedAt) : new Date(),
      uploadedBy: req.user?._id || null,
    });
    return res.status(201).json({ success: true, video: {
      id: record._id, trackingNumber: record.trackingNumber, durationSeconds: record.durationSeconds,
      bytes: record.bytes, createdAt: record.createdAt,
    } });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: "Video này đã được ghi nhận." });
    console.error("[packaging-video] complete:", error);
    return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Không thể xác nhận video." });
  }
};

exports.getPlaybackUrl = async (req, res) => {
  try {
    configureCloudinary();
    const record = await PackagingVideo.findOne({ _id: req.params.id, status: "ready" }).lean();
    if (!record) return res.status(404).json({ success: false, message: "Không tìm thấy video." });
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const url = cloudinary.url(record.cloudinaryPublicId, {
      resource_type: "video", type: "authenticated", sign_url: true, secure: true,
      expires_at: expiresAt, format: "mp4",
    });
    return res.json({ success: true, url, expiresAt });
  } catch (error) {
    console.error("[packaging-video] playback:", error);
    return res.status(error.statusCode || 500).json({ success: false, message: "Không thể tạo liên kết xem video." });
  }
};
