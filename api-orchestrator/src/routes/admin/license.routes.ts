import { Router } from "express";
import { requirePermission } from "../../auth/rbac.js";
import { importInstallationLicense, licenseStatus } from "../../licensing/entitlements.js";

import { readLicenseFile } from "../../licensing/licenseFile.js";

const router = Router();
router.use(requirePermission("manage:users"));

router.get("/", (_req, res) => { res.json(licenseStatus()); });
router.put("/", async (req, res) => {
  try {
    const token = req.body?.file !== undefined
      ? readLicenseFile(req.body.file)
      : (typeof req.body?.token === "string" ? req.body.token.trim() : "");
    if (!token) throw new Error("Choose a signed license file.");
    res.json(await importInstallationLicense(token));
  }
  catch (error) {
    res.status(400).json({ error: (error as Error).message, code: "INVALID_LICENSE" });
  }
});

export default router;
