import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAuthStore } from "../project/authStore.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const dbPath = path.join(os.tmpdir(), `gm-credit-usage-log-smoke-${process.pid}.sqlite`);
fs.rmSync(dbPath, { force: true });
const store = createAuthStore(dbPath);

try {
  const userKey = "user:credit-log-smoke";

  store.recordAIAgentUsage(
    userKey,
    "gemini",
    "script_agent",
    "gemini-test",
    1000,
    { weeklyCreditLimit: 1000 }
  );
  store.recordSoundUsage(userKey, 40, {
    weeklyCreditLimit: 2000,
    feature: "elevenlabs_sfx",
    model: "eleven_text_to_sound_v3"
  });
  store.recordImageUsage(userKey, 1, {
    weeklyLimit: 50,
    feature: "image_generate",
    model: "pixel-test"
  });

  const allLogs = store.getCreditUsageLogs(userKey, "all", 100);
  assert(allLogs.length === 3, "all credit usage logs count failed");
  const agentLogs = store.getCreditUsageLogs(userKey, "agent", 100);
  const soundLogs = store.getCreditUsageLogs(userKey, "sound", 100);
  const imageLogs = store.getCreditUsageLogs(userKey, "image", 100);
  assert(agentLogs.length === 1 && agentLogs[0].amount === 0.1, "agent log failed");
  assert(soundLogs.length === 1 && soundLogs[0].amount === 40, "sound log failed");
  assert(imageLogs.length === 1 && imageLogs[0].amount === 1, "image log failed");

  const db = new DatabaseSync(dbPath);
  try {
    const columns = db.prepare("PRAGMA table_info(credit_usage_logs)").all()
      .map((row) => row.name);
    assert(columns.join(",") === "id,user_key,category,feature,model,amount,unit,created_at",
      "credit_usage_logs schema mismatch");
    for (const forbidden of ["prompt", "response", "code", "text", "answer"]) {
      assert(!columns.some((column) => column.toLowerCase().includes(forbidden)),
        `prompt/response field stored: ${forbidden}`);
    }
  } finally {
    db.close();
  }

  const serialized = JSON.stringify(allLogs);
  assert(!serialized.includes("밝고 짧은 코인 획득"), "prompt-like text unexpectedly present");

  console.log(JSON.stringify({
    ok: true,
    all: allLogs.length,
    filtered: {
      agent: agentLogs.length,
      sound: soundLogs.length,
      image: imageLogs.length
    },
    promptFieldsAbsent: true
  }, null, 2));
} finally {
  store.close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
}
