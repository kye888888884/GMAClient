import { cachePath } from "./projectCache.js";
import fs from "node:fs";
import path from "node:path";

export function isDevMissingToolLoggingEnabled(env = process.env) {
  const raw = env.GMA_DEV_LOG_MISSING_TOOLS;
  if (typeof raw === "string" && raw.trim()) {
    return !["0", "false", "off", "no"].includes(raw.trim().toLowerCase());
  }
  return String(env.NODE_ENV || "").toLowerCase() !== "production";
}

export function normalizeMissingCapabilities(value) {
  if (!Array.isArray(value)) return [];
  const knownActionNames = new Set([
    "action:upsert_object_event",
    "action:upsert_object",
    "action:upsert_script",
    "action:room_add_instance",
    "action:edit_gml",
    "action:delete_object_event",
    "action:room_update_instance",
    "action:delete_resource",
    "upsert_object_event",
    "upsert_object",
    "upsert_script",
    "room_add_instance",
    "edit_gml",
    "delete_object_event",
    "room_update_instance",
    "delete_resource"
  ]);
  return value
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      kind: String(item.kind || ""),
      name: String(item.name || ""),
      reason: String(item.reason || "")
    }))
    .filter((item) => item.kind && item.name)
    .filter((item) => !knownActionNames.has(item.name.trim()))
    .filter((item) => item.kind !== "manual" || !item.name.trim().startsWith("action:"));
}

export function appendMissingToolLog({
  projectRoot,
  userMessage,
  effort,
  stepCount,
  missingCapabilities,
  lastTools
}) {
  if (!isDevMissingToolLoggingEnabled()) return false;
  const normalized = normalizeMissingCapabilities(missingCapabilities);
  if (!normalized.length) return false;
  const logDir = cachePath(projectRoot, "dev_logs");
  const logPath = path.join(logDir, "missing_tools.jsonl");
  fs.mkdirSync(logDir, { recursive: true });
  const entry = {
    timestamp: new Date().toISOString(),
    userMessage: String(userMessage || "").slice(0, 4000),
    effort: String(effort || "low"),
    stepCount: Number(stepCount || 0),
    missingCapabilities: normalized,
    lastTools: Array.isArray(lastTools) ? lastTools.slice(-20) : []
  };
  fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
  console.log(`[DEV:MISSING_TOOL] ${JSON.stringify(entry)}`);
  return true;
}
