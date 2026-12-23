import { mock } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthStore, readKoreanWeekStart } from "../project/authStore.js";
import {
  readAIAgentWeeklyCreditLimit,
  readElevenLabsWeeklyCreditLimit,
  readImageAIWeeklyLimit,
  checkAIAgentLimit,
  checkSoundLimit,
  checkImageLimit,
  weightedAIAgentTokens,
  readKoreanWeekStart as readCreditWeekStart
} from "../project/creditManager.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const dbPath = path.join(os.tmpdir(), `gm-weekly-ai-credit-smoke-${process.pid}.sqlite`);
fs.rmSync(dbPath, { force: true });
const store = createAuthStore(dbPath);

try {
  const sunday = Date.UTC(2026, 11, 20, 14, 59, 59);
  // Keep record and quota lookup in the same KST week on every run.
  mock.timers.enable({ apis: ["Date"], now: sunday });
  const mondayNextUtc = Date.UTC(2026, 11, 20, 15, 0, 0);
  assert(readKoreanWeekStart(sunday) === "2026-12-14", "KST Sunday weekStart failed");
  assert(readCreditWeekStart(sunday) === "2026-12-14", "creditManager Sunday weekStart failed");
  assert(readKoreanWeekStart(mondayNextUtc) === "2026-12-21", "next Monday weekStart failed");

  for (const value of ["", undefined, "abc", "0", "-1", "NaN"]) {
    const env = value === undefined ? {} : { AI_AGENT_WEEKLY_CREDIT_LIMIT: value };
    assert(readAIAgentWeeklyCreditLimit(env) === 1000, `AI agent fallback failed: ${String(value)}`);
  }
  for (const value of ["", undefined, "abc", "0", "-1", "NaN"]) {
    const env = value === undefined ? {} : { ELEVENLABS_WEEKLY_CREDIT_LIMIT: value };
    assert(readElevenLabsWeeklyCreditLimit(env) === 2000, `sound fallback failed: ${String(value)}`);
  }
  for (const value of ["", undefined, "abc", "0", "-1", "NaN"]) {
    const env = value === undefined ? {} : { IMAGE_AI_WEEKLY_LIMIT: value };
    assert(readImageAIWeeklyLimit(env) === 50, `image fallback failed: ${String(value)}`);
  }

  assert(weightedAIAgentTokens("gemini", 1000) === 1000, "Gemini weighting failed");

  const agentUser = "user:weekly-agent-smoke";
  store.recordAIAgentUsage(agentUser, "gemini", "script_agent", "gemini-test", 10_000_000, {
    weeklyCreditLimit: 1000,
    nowMs: sunday
  });
  let agentBlocked = false;
  try {
    checkAIAgentLimit({
      usageStore: store,
      userKey: agentUser,
      env: { AI_AGENT_WEEKLY_CREDIT_LIMIT: "1000" }
    });
  } catch (error) {
    agentBlocked = error?.code === "AI_AGENT_WEEKLY_LIMIT_EXCEEDED" && error.status === 429;
  }
  assert(agentBlocked, "agent weekly limit did not block at 1,000 credits");

  const soundUser = "user:weekly-sound-smoke";
  store.recordSoundUsage(soundUser, 2000, {
    weeklyCreditLimit: 2000,
    nowMs: sunday
  });
  let soundBlocked = false;
  try {
    checkSoundLimit({
      usageStore: store,
      userKey: soundUser,
      estimatedCredits: 1,
      env: { ELEVENLABS_WEEKLY_CREDIT_LIMIT: "2000" }
    });
  } catch (error) {
    soundBlocked = error?.code === "SOUND_AI_WEEKLY_LIMIT_EXCEEDED" && error.status === 429;
  }
  assert(soundBlocked, "sound weekly limit did not block at 2,000 credits");

  const imageUser = "user:weekly-image-smoke";
  store.recordImageUsage(imageUser, 50, {
    weeklyLimit: 50,
    nowMs: sunday
  });
  let imageBlocked = false;
  try {
    checkImageLimit({
      usageStore: store,
      userKey: imageUser,
      requestedCount: 1,
      env: { IMAGE_AI_WEEKLY_LIMIT: "50" }
    });
  } catch (error) {
    imageBlocked = error?.code === "IMAGE_AI_WEEKLY_LIMIT_EXCEEDED" && error.status === 429;
  }
  assert(imageBlocked, "image weekly limit did not block at 50 images");

  const agentSource = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "localServer.js"),
    "utf8"
  ).replace(/\r/g, "");
  assert(agentSource.includes("/local/code/inline-suggest"), "inline-suggest route missing");
  assert(agentSource.includes("/local/code/inline-fix"), "inline-fix route missing");
  assert(!agentSource.slice(
    agentSource.indexOf("app.post(\"/local/code/inline-suggest"),
    agentSource.indexOf("app.post(\"/local/code/inline-fix")
  ).includes("callGeminiGenerateContentWithUsage"), "inline-suggest must not use the credit wrapper");
  const inlineFixEnd = agentSource.indexOf("app.post(\"/local/scripts/ai-generate");
  assert(inlineFixEnd > 0, "script agent route missing");
  assert(!agentSource.slice(
    agentSource.indexOf("app.post(\"/local/code/inline-fix"),
    inlineFixEnd
  ).includes("callGeminiGenerateContentWithUsage"), "inline-fix must not use the credit wrapper");

  console.log(JSON.stringify({
    ok: true,
    weekStart: {
      sunday: "2026-12-20 -> 2026-12-14",
      mondayNext: "2026-12-21 -> 2026-12-21"
    },
    limits: {
      agentAt1000CreditsBlocked: agentBlocked,
      soundAt2000CreditsBlocked: soundBlocked,
      imageAt50CountBlocked: imageBlocked
    },
    inline: {
      suggestNoCreditWrapper: true,
      fixNoCreditWrapper: true
    },
    fallbackLimits: { agent: 1000, sound: 2000, image: 50 }
  }, null, 2));
} finally {
  mock.timers.reset();
  store.close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
}
