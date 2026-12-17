const getMissing = (keys) => keys.filter((key) => !process.env[key]);

exports.getStatus = (_req, res) => {
  const required = [
    "MISA_MEINVOICE_CLIENT_ID",
    "MISA_MEINVOICE_CLIENT_SECRET",
    "MISA_MEINVOICE_TAX_CODE",
  ];
  const missing = getMissing(required);
  const baseUrl = process.env.MISA_MEINVOICE_BASE_URL || "https://api.meinvoice.vn";
  const environment = /test|sandbox/i.test(baseUrl) ? "sandbox" : "production";

  return res.json({
    success: true,
    provider: "MISA",
    meInvoice: {
      configured: missing.length === 0,
      connectionVerified: false,
      environment,
      missingConfiguration: missing.map((key) => ({
        key,
        label: key === "MISA_MEINVOICE_CLIENT_ID" ? "Client ID" :
          key === "MISA_MEINVOICE_CLIENT_SECRET" ? "Client Secret" : "Mã số thuế hồ sơ hóa đơn",
      })),
      supportsUsbTokenWorkflow: true,
      note: "Đã cấu hình đủ thông tin mới có thể kiểm tra kết nối API. Chưa tự phát hành hóa đơn.",
    },
    mTax: {
      accountReportedActive: true,
      integrationMode: "manual_usb_token",
      apiConnectionVerified: false,
      requiresLocalUsbToken: true,
      requiresMisaKyso: true,
      note: "Luồng hiện tại: xuất hồ sơ XML từ nk-admin, mở trên MISA mTax, ký bằng USB Token qua MISA KYSO, gửi và cập nhật biên nhận. Chưa xác minh API công khai cho phép ứng dụng bên thứ ba gửi tờ khai trực tiếp.",
    },
    safety: {
      liveIssuanceEnabled: false,
      liveTaxSubmissionEnabled: false,
    },
  });
};
