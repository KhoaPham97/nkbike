const mongoose = require("mongoose");

const shopeeShopSchema = new mongoose.Schema(
  {
    shopId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    accessToken: {
      type: String,
      required: true,
      select: false,
    },
    refreshToken: {
      type: String,
      required: true,
      select: false,
    },
    accessTokenExpiresAt: Date,
    refreshTokenExpiresAt: Date,
    status: {
      type: String,
      enum: ["connected", "disconnected", "error"],
      default: "connected",
    },
    // Optional metadata for Shopee Main Account authorizations.
    mainAccountId: {
      type: String,
      default: null,
      index: true,
    },
    authorizationType: {
      type: String,
      enum: ["shop", "main_account"],
      default: "shop",
    },
    lastConnectedAt: Date,
    lastRefreshedAt: Date,
  },
  { timestamps: true },
);

module.exports =
  mongoose.models.ShopeeShop || mongoose.model("ShopeeShop", shopeeShopSchema);
