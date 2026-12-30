import { Router } from "express";
import {
  createKey,
  listKeys,
  revokeKey,
  deleteKey,
  rotateKey,
  type ApiKeyRecord,
} from "../auth/key-store.js";
import { SCOPES, isScopeList } from "../auth/scopes.js";

export const adminRouter = Router();

function toPublicRecord(record: ApiKeyRecord) {
  return {
    id: record.id,
    name: record.name,
    keyPrefix: record.keyPrefix,
    scopes: record.scopes,
    rateLimit: record.rateLimit,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    enabled: record.enabled,
  };
}

adminRouter.get("/keys", (_req, res) => {
  res.json({ keys: listKeys() });
});

adminRouter.post("/keys", (req, res) => {
  const { name, scopes = ["exec"], rateLimit = 0, expiresAt } = req.body ?? {};

  if (!name || typeof name !== "string") {
    res.status(400).json({ error: "name is required" });
    return;
  }
  if (!isScopeList(scopes)) {
    res.status(400).json({ error: `scopes must be a non-empty array of: ${SCOPES.join(", ")}` });
    return;
  }
  // Reject bad limits instead of defaulting: the defaults mean "unlimited" and "never expires".
  if (!Number.isInteger(rateLimit) || rateLimit < 0) {
    res.status(400).json({ error: "rateLimit must be a non-negative integer (0 = unlimited)" });
    return;
  }
  if (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
    res.status(400).json({ error: "expiresAt must be a future timestamp in milliseconds" });
    return;
  }

  const { rawKey, record } = createKey(name, scopes, rateLimit, expiresAt);
  res.status(201).json({ key: rawKey, record: toPublicRecord(record) });
});

adminRouter.post("/keys/:id/revoke", (req, res) => {
  const { id } = req.params;
  if (!revokeKey(id)) {
    res.status(404).json({ error: "Key not found" });
    return;
  }
  res.json({ success: true, message: `Key ${id} revoked` });
});

adminRouter.post("/keys/:id/rotate", (req, res) => {
  const result = rotateKey(req.params.id);
  if (!result) {
    res.status(404).json({ error: "Key not found" });
    return;
  }
  res.json({ key: result.rawKey, record: toPublicRecord(result.record) });
});

adminRouter.delete("/keys/:id", (req, res) => {
  const { id } = req.params;
  if (!deleteKey(id)) {
    res.status(404).json({ error: "Key not found" });
    return;
  }
  res.json({ success: true, message: `Key ${id} deleted` });
});
