import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAuthStore } from "../project/authStore.js";
import {
  checkAIAgentLimit,
  checkSoundLimit,
  checkImageLimit
} from "../project/creditManager.js";
import { requireAdmin } from "../project/authMiddleware.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const dbPath = path.join(os.tmpdir(), `gm-admin-quota-smoke-${process.pid}.sqlite`);
fs.rmSync(dbPath, { force: true });
const store = createAuthStore(dbPath);

try {
  const defaultEnv = {
    AI_AGENT_WEEKLY_CREDIT_LIMIT: "1000",
    ELEVENLABS_WEEKLY_CREDIT_LIMIT: "2000",
    IMAGE_AI_WEEKLY_LIMIT: "50"
  };
  const overrideUser = "google-sub-override";
  const normalUser = "google-sub-normal";
  store.upsertGoogleUser({
    sub: overrideUser,
    email: "override@example.com",
    name: "Override User",
    picture: ""
  });
  store.upsertGoogleUser({
    sub: normalUser,
    email: "normal@example.com",
    name: "Normal User",
    picture: ""
  });

  store.upsertQuotaOverride(overrideUser, {
    agentWeeklyLimit: 3000,
    soundWeeklyLimit: null,
    imageWeeklyLimit: null,
    note: "후원자"
  });

  const overrideLimits = store.getEffectiveWeeklyLimits(overrideUser, {
    agent: 1000,
    sound: 2000,
    image: 50
  });
  const normalLimits = store.getEffectiveWeeklyLimits(normalUser, {
    agent: 1000,
    sound: 2000,
    image: 50
  });
  assert(overrideLimits.agent.weeklyLimit === 3000, "override agent limit failed");
  assert(normalLimits.agent.weeklyLimit === 1000, "normal user lost default agent limit");
  const adminUsers = store.listUsersForAdmin({
    agent: 1000,
    sound: 2000,
    image: 50
  });
  const overrideRow = adminUsers.find((user) => user.userKey === overrideUser);
  const normalRow = adminUsers.find((user) => user.userKey === normalUser);
  assert(overrideRow?.agent.weeklyLimit === 3000, "admin user list override failed");
  assert(normalRow?.agent.weeklyLimit === 1000, "admin user list default failed");

  store.upsertQuotaOverride(overrideUser, {
    agentWeeklyLimit: -1,
    soundWeeklyLimit: -1,
    imageWeeklyLimit: -1,
    note: "무제한 테스트"
  });
  const unlimited = store.getEffectiveWeeklyLimits(overrideUser, {
    agent: 1000,
    sound: 2000,
    image: 50
  });
  assert(unlimited.agent.isUnlimited, "agent unlimited override failed");
  assert(unlimited.sound.isUnlimited, "sound unlimited override failed");
  assert(unlimited.image.isUnlimited, "image unlimited override failed");
  assert(checkAIAgentLimit({ usageStore: store, userKey: overrideUser, env: defaultEnv }) === null,
    "agent unlimited should pass");
  assert(checkSoundLimit({
    usageStore: store,
    userKey: overrideUser,
    estimatedCredits: 999999,
    env: defaultEnv
  }) === null, "sound unlimited should pass");
  assert(checkImageLimit({
    usageStore: store,
    userKey: overrideUser,
    requestedCount: 999999,
    env: defaultEnv
  }) === null, "image unlimited should pass");

  store.recordAIAgentUsage(normalUser, "gemini", "script_agent", "gemini-test", 1000);
  store.recordSoundUsage(normalUser, 123);
  store.recordImageUsage(normalUser, 4);
  const nowMs = Date.now();
  assert(store.getAIAgentUsage(normalUser, 1000, { nowMs }).usedWeightedTokens === 1000,
    "agent usage seed failed");
  assert(store.getSoundUsage(normalUser, 2000, { nowMs }).usedCredits === 123,
    "sound usage seed failed");
  assert(store.getImageUsage(normalUser, 50, { nowMs }).usedCount === 4,
    "image usage seed failed");

  store.resetWeeklyUsage(normalUser, "all");
  assert(store.getAIAgentUsage(normalUser, 1000).usedWeightedTokens === 0,
    "agent reset failed");
  assert(store.getSoundUsage(normalUser, 2000).usedCredits === 0,
    "sound reset failed");
  assert(store.getImageUsage(normalUser, 50).usedCount === 0,
    "image reset failed");

  let statusCode = null;
  let nextCalled = false;
  const req = { headers: {} };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      return payload;
    }
  };
  requireAdmin(req, res, () => {
    nextCalled = true;
  });
  assert(statusCode === 401, "requireAdmin must return 401 without an admin cookie");
  assert(!nextCalled, "requireAdmin called next without an admin cookie");

  console.log(JSON.stringify({
    ok: true,
    overrideAgentLimit: overrideLimits.agent.weeklyLimit,
    normalAgentLimit: normalLimits.agent.weeklyLimit,
    unlimited: true,
    resetUsage: true,
    requireAdminWithoutCookie: 401
  }, null, 2));
} finally {
  store.close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
}
