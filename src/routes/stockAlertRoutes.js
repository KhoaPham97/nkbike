const express = require("express");
const router = express.Router();
const { auth, adminOnly } = require("../middlewares/auth");
const controller = require("../controllers/stockAlertController");

router.use(auth, adminOnly);
router.get("/", controller.getOverview);
router.put("/config", controller.saveConfig);
router.delete("/config/:id", controller.deleteConfig);
router.get("/preview", controller.testPreview);
router.post("/test-zalo", controller.testZalo);

module.exports = router;
