import fs from "fs";
import path from "path";
import crypto from "crypto";
import { logger } from "../logger.js";
import type { Scope } from "./scopes.js";

export type { Scope } from "./scopes.js";

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  scopes: Scope[];
  rateLimit: number;
  createdAt: number;
  lastUsedAt: number;
  expiresAt?: number | undefined;
  enabled: boolean;
}

export interface ResolvedKey {
  id: string;
  name: string;
  scopes: Scope[];
  rateLimit: number;
}

export function getKeysPath(): string {
  return process.env.AUTH_KEYS_PATH ?? "/var/lib/agent-sandbox/keys.json";
}

let keys: ApiKeyRecord[] = [];
/** Identifies the file revision held in `keys`; undefined until first load. */
let loadedRevision: string | undefined;

function fileRevision(keysPath: string): string {
  const stat = fs.statSync(keysPath, { throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.mtimeMs}:${stat.size}` : "missing";
}

/**
 * Reloads the store when the file changed on disk. The CLI edits this file while
 * the server runs, so a cached copy would ignore revocations and then overwrite
 * them on the next save.
 */
function syncKeys(): void {
  const keysPath = getKeysPath();
  const revision = fileRevision(keysPath);
  if (revision === loadedRevision) return;

  if (revision === "missing") {
    keys = [];
  } else {
    // A corrupt file throws: treating it as empty would erase every key on save.
    const parsed: unknown = JSON.parse(fs.readFileSync(keysPath, "utf-8"));
    if (!Array.isArray(parsed)) {
      throw new Error(`API key file is not a JSON array: ${keysPath}`);
    }
    keys = parsed;
  }
  loadedRevision = revision;
}

function saveKeys(): void {
  const keysPath = getKeysPath();
  fs.mkdirSync(path.dirname(keysPath), { recursive: true });
  const tmp = `${keysPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keys, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, keysPath);
  loadedRevision = fileRevision(keysPath);
}

/** Applies a change and persists it; on failure the change is discarded. */
function updateKeys(change: (current: ApiKeyRecord[]) => ApiKeyRecord[]): void {
  const previous = keys;
  keys = change(keys);
  try {
    saveKeys();
  } catch (err) {
    keys = previous;
    throw err;
  }
}

export function hashKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

function buildKey(
  name: string,
  scopes: Scope[],
  rateLimit: number,
  expiresAt?: number,
): { record: ApiKeyRecord; rawKey: string } {
  const prefix = process.env.AUTH_KEY_PREFIX ?? "sk_test_";
  const rawKey = `${prefix}${crypto.randomBytes(16).toString("hex")}`;
  const now = Date.now();

  return {
    rawKey,
    record: {
      id: crypto.randomBytes(4).toString("hex"),
      name,
      keyHash: hashKey(rawKey),
      keyPrefix: rawKey.substring(0, 12),
      scopes,
      rateLimit,
      createdAt: now,
      lastUsedAt: now,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      enabled: true,
    },
  };
}

export function createKey(
  name: string,
  scopes: Scope[] = ["exec"],
  rateLimit: number = 0,
  expiresAt?: number,
): { record: ApiKeyRecord; rawKey: string } {
  syncKeys();
  const created = buildKey(name, scopes, rateLimit, expiresAt);
  updateKeys((current) => [...current, created.record]);
  return created;
}

export function verifyKey(rawKey: string): ResolvedKey | null {
  if (!rawKey) return null;
  syncKeys();

  const keyHash = hashKey(rawKey);
  const record = keys.find((k) => k.keyHash === keyHash);

  if (!record || !record.enabled) return null;
  if (record.expiresAt && Date.now() > record.expiresAt) return null;

  return {
    id: record.id,
    name: record.name,
    scopes: [...record.scopes],
    rateLimit: record.rateLimit,
  };
}

/** Last-used times not yet written to disk. */
const pendingTouches = new Map<string, number>();
let saveTimer: NodeJS.Timeout | undefined;

/** Writes pending last-used times. Does nothing when there are none. */
export function flushKeys(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (pendingTouches.size === 0) return;

  try {
    syncKeys();
    updateKeys((current) =>
      current.map((k) => ({
        ...k,
        lastUsedAt: pendingTouches.get(k.id) ?? k.lastUsedAt,
      })),
    );
    pendingTouches.clear();
  } catch (err) {
    logger.warn({ err, path: getKeysPath() }, "failed to save API key usage times");
  }
}

export function touchKey(id: string): void {
  pendingTouches.set(id, Date.now());
  if (!saveTimer) {
    saveTimer = setTimeout(flushKeys, 5000);
    saveTimer.unref();
  }
}

export function revokeKey(id: string): boolean {
  syncKeys();
  if (!keys.some((k) => k.id === id)) return false;
  updateKeys((current) =>
    current.map((k) => (k.id === id ? { ...k, enabled: false } : k)),
  );
  return true;
}

export function deleteKey(id: string): boolean {
  syncKeys();
  if (!keys.some((k) => k.id === id)) return false;
  updateKeys((current) => current.filter((k) => k.id !== id));
  return true;
}

export function listKeys(): Omit<ApiKeyRecord, "keyHash">[] {
  syncKeys();
  return keys.map(({ keyHash, ...rest }) => ({
    ...rest,
    lastUsedAt: pendingTouches.get(rest.id) ?? rest.lastUsedAt,
  }));
}

export function rotateKey(id: string): { record: ApiKeyRecord; rawKey: string } | null {
  syncKeys();
  const old = keys.find((k) => k.id === id);
  if (!old) return null;

  const created = buildKey(old.name, old.scopes, old.rateLimit, old.expiresAt);
  updateKeys((current) => [
    ...current.map((k) => (k.id === id ? { ...k, enabled: false } : k)),
    created.record,
  ]);
  return created;
}

/** Drops in-memory state, as if the process had just started. */
export function clearKeysStore(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  pendingTouches.clear();
  keys = [];
  loadedRevision = undefined;
}
