const express = require("express");
const { auth, adminOnly } = require("../middlewares/auth");
const controller = require("../controllers/packagingVideoController");

const router = express.Router();
router.use(auth, adminOnly);
router.get("/lookup", controller.lookupOrder);
router.post("/upload-signature", controller.createUploadSignature);
router.post("/complete", controller.completeUpload);
router.get("/:id/playback", controller.getPlaybackUrl);
module.exports = router;
