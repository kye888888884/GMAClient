import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAuthStore } from "../project/authStore.js";
import {
  callGeminiGenerateContentWithUsage,
  callGeminiStreamGenerateContentWithUsage,
  isGeminiQuotaDisabled,
  readGeminiDailyTokenLimit
} from "../project/geminiClient.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const dbPath = path.join(os.tmpdir(), `gm-gemini-usage-smoke-${process.pid}.sqlite`);
fs.rmSync(dbPath, { force: true });
const store = createAuthStore(dbPath);

try {
  for (const invalidValue of ["", undefined, "abc", "0", "-1", "NaN"]) {
    const parsedEnv = invalidValue === undefined ? {} : { GEMINI_DAILY_TOKEN_LIMIT: invalidValue };
    assert(
      readGeminiDailyTokenLimit(parsedEnv) === 300000,
      `invalid Gemini limit fallback failed for ${String(invalidValue)}`
    );
  }
  assert(readGeminiDailyTokenLimit({ GEMINI_DAILY_TOKEN_LIMIT: "1000" }) === 1000, "positive Gemini limit parsing failed");
  assert(isGeminiQuotaDisabled({ GEMINI_DAILY_TOKEN_LIMIT: "unlimited" }) === true, "unlimited quota bypass failed");
  assert(isGeminiQuotaDisabled({ DISABLE_AI_QUOTA: "true" }) === true, "DISABLE_AI_QUOTA bypass failed");

  const env = {
    GEMINI_API_KEY: "test-key",
    GEMINI_DAILY_TOKEN_LIMIT: "1000"
  };
  const singleUser = "user:gemini-single-smoke";
  const singleData = {
    candidates: [{ content: { parts: [{ text: "ok" }] } }],
    usageMetadata: {
      promptTokenCount: 12,
      candidatesTokenCount: 8,
      thoughtsTokenCount: 3,
      totalTokenCount: 23
    }
  };
  const singleResponse = {
    ok: true,
    status: 200,
    json: async () => singleData,
    text: async () => JSON.stringify(singleData)
  };
  for (const invalidValue of ["", undefined, "abc"]) {
    const invalidEnv = invalidValue === undefined
      ? { GEMINI_API_KEY: "test-key" }
      : { GEMINI_API_KEY: "test-key", GEMINI_DAILY_TOKEN_LIMIT: invalidValue };
    let wasBlocked = false;
    try {
      await callGeminiGenerateContentWithUsage({
        usageStore: store,
        userKey: `user:invalid-limit-${String(invalidValue)}`,
        feature: "script_agent",
        env: invalidEnv,
        model: "gemini-test",
        systemPrompt: "test",
        userPrompt: "test",
        fetchImpl: async () => singleResponse
      });
    } catch (error) {
      wasBlocked = error?.code === "GEMINI_DAILY_LIMIT_EXCEEDED";
    }
    assert(wasBlocked === false, `invalid Gemini limit ${String(invalidValue)} blocked first request`);
  }
  const single = await callGeminiGenerateContentWithUsage({
    usageStore: store,
    userKey: singleUser,
    feature: "script_agent",
    env,
    model: "gemini-test",
    systemPrompt: "test",
    userPrompt: "test",
    fetchImpl: async () => singleResponse
  });
  assert(single.usage.promptTokens === 12, "single prompt usage extraction failed");
  assert(single.usage.outputTokens === 11, "single output usage extraction failed");
  assert(single.usage.totalTokens === 23, "single total usage extraction failed");

  const streamUser = "user:gemini-stream-smoke";
  const streamBody =
    'data: {"candidates":[{"content":{"parts":[{"text":"hello"}]}}]}\n\n' +
    'data: {"candidates":[{"content":{"parts":[{"text":" world"}]}}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":10,"thoughtsTokenCount":5,"totalTokenCount":35}}\n\n';
  const stream = await callGeminiStreamGenerateContentWithUsage({
    usageStore: store,
    userKey: streamUser,
    feature: "object_agent",
    env,
    model: "gemini-stream-test",
    systemPrompt: "test",
    userPrompt: "test",
    fetchImpl: async () => new Response(streamBody, {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  });
  assert(stream.text === "hello world", "stream text aggregation failed");
  assert(stream.usage.promptTokens === 20, "stream prompt usage extraction failed");
  assert(stream.usage.outputTokens === 15, "stream output usage extraction failed");
  assert(stream.usage.totalTokens === 35, "stream total usage extraction failed");

  store.recordAIAgentUsage(
    "user:gemini-limit-smoke",
    "gemini",
    "sound_prompt",
    "gemini-test",
    1_000_000,
    { weeklyCreditLimit: 100 }
  );
  let limitBlocked = false;
  try {
    await callGeminiGenerateContentWithUsage({
      usageStore: store,
      userKey: "user:gemini-limit-smoke",
      feature: "script_agent",
      env: { GEMINI_API_KEY: "test-key", AI_AGENT_WEEKLY_CREDIT_LIMIT: "100" },
      model: "gemini-test",
      systemPrompt: "test",
      userPrompt: "test",
      fetchImpl: async () => singleResponse
    });
  } catch (error) {
    limitBlocked = error?.code === "AI_AGENT_WEEKLY_LIMIT_EXCEEDED"
      && error.status === 429
      && error.credits.weeklyLimit === 100
      && error.credits.usedWeightedTokens === 1_000_000;
  }
  assert(limitBlocked, "weekly block at 100 credits failed");

  const usage = store.getGeminiUsage(streamUser, 1000);
  assert(usage.requestCount === 1, "stream request count failed");
  assert(usage.todayTotalTokens === 35, "stream daily total failed");
  assert(usage.recentLogs[0]?.feature === "object_agent", "object feature log lookup failed");
  assert(usage.featureAverages.some((row) => row.feature === "object_agent"), "feature averages failed");

  const singleUsage = store.getGeminiUsage(singleUser, 1000);
  assert(singleUsage.recentLogs.some((row) => row.feature === "script_agent"), "script feature log lookup failed");
  const limitUsage = store.getAIAgentUsage("user:gemini-limit-smoke", 100);
  assert(limitUsage.recentLogs.some((row) => row.feature === "sound_prompt"), "sound feature log lookup failed");

  console.log(JSON.stringify({
    ok: true,
    single: {
      usageMetadata: true,
      promptTokens: single.usage.promptTokens,
      outputTokens: single.usage.outputTokens,
      totalTokens: single.usage.totalTokens
    },
    stream: {
      text: stream.text,
      usageMetadata: true,
      promptTokens: stream.usage.promptTokens,
      outputTokens: stream.usage.outputTokens,
      totalTokens: stream.usage.totalTokens
    },
    dailyLimit: {
      blockedAtLimit: true,
      todayWeightedTokens: 1_000_000,
      dailyLimit: 100
    },
    featureLogs: {
      scriptAgent: true,
      objectAgent: true,
      soundPrompt: true
    }
  }, null, 2));
} finally {
  store.close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
}
