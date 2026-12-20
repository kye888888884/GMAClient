import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function readKoreanWeekStart(nowMs = Date.now()) {
  const kstNow = new Date(nowMs + 9 * 60 * 60 * 1000);
  const day = kstNow.getUTCDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  kstNow.setUTCDate(kstNow.getUTCDate() + mondayOffset);
  kstNow.setUTCHours(0, 0, 0, 0);
  return kstNow.toISOString().slice(0, 10);
}

export function createAuthStore(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT,
      picture TEXT,
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gemini_daily_usage (
      user_key TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_date)
    );
    CREATE TABLE IF NOT EXISTS gemini_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL,
      feature TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL,
      candidates_tokens INTEGER NOT NULL,
      thoughts_tokens INTEGER NOT NULL,
      total_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_agent_daily_usage (
      user_key TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      weighted_tokens INTEGER NOT NULL DEFAULT 0,
      gemini_tokens INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_date)
    );
    CREATE TABLE IF NOT EXISTS ai_agent_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL,
      provider TEXT NOT NULL,
      feature TEXT NOT NULL,
      model TEXT NOT NULL,
      raw_tokens INTEGER NOT NULL,
      weighted_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sound_ai_daily_usage (
      user_key TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      used_credits INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_date)
    );
    CREATE TABLE IF NOT EXISTS ai_agent_weekly_usage (
      user_key TEXT NOT NULL,
      usage_week TEXT NOT NULL,
      weighted_tokens INTEGER NOT NULL DEFAULT 0,
      gemini_tokens INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_week)
    );
    CREATE TABLE IF NOT EXISTS sound_ai_weekly_usage (
      user_key TEXT NOT NULL,
      usage_week TEXT NOT NULL,
      used_credits INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_week)
    );
    CREATE TABLE IF NOT EXISTS image_ai_weekly_usage (
      user_key TEXT NOT NULL,
      usage_week TEXT NOT NULL,
      used_count INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_key, usage_week)
    );
    CREATE TABLE IF NOT EXISTS image_ai_job_settlements (
      job_id TEXT PRIMARY KEY,
      user_key TEXT NOT NULL,
      usage_week TEXT NOT NULL,
      generated_count INTEGER NOT NULL,
      settled_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_quota_overrides (
      user_key TEXT PRIMARY KEY,
      agent_weekly_limit INTEGER,
      sound_weekly_limit INTEGER,
      image_weekly_limit INTEGER,
      note TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS credit_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL,
      category TEXT NOT NULL,
      feature TEXT NOT NULL,
      model TEXT,
      amount REAL NOT NULL,
      unit TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_usage_logs_user_created
      ON credit_usage_logs(user_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_agent_usage_logs_user_created
      ON ai_agent_usage_logs(user_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_agent_usage_logs_feature
      ON ai_agent_usage_logs(feature);
    CREATE INDEX IF NOT EXISTS idx_sound_ai_daily_usage_date
      ON sound_ai_daily_usage(usage_date);
    CREATE INDEX IF NOT EXISTS idx_gemini_usage_logs_user_created
      ON gemini_usage_logs(user_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gemini_usage_logs_feature
      ON gemini_usage_logs(feature);
  `);

  const upsertUser = db.prepare(`
    INSERT INTO users (id, email, name, picture, created_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      picture = excluded.picture,
      last_login_at = excluded.last_login_at
  `);
  const getUserById = db.prepare(`
    SELECT id, email, name, picture, created_at, last_login_at
    FROM users
    WHERE id = ?
  `);
  const getDailyUsage = db.prepare(`
    SELECT prompt_tokens, output_tokens, total_tokens, request_count, updated_at
    FROM gemini_daily_usage
    WHERE user_key = ? AND usage_date = ?
  `);
  const upsertDailyUsage = db.prepare(`
    INSERT INTO gemini_daily_usage (
      user_key, usage_date, prompt_tokens, output_tokens, total_tokens, request_count, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_date) DO UPDATE SET
      prompt_tokens = prompt_tokens + excluded.prompt_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      total_tokens = total_tokens + excluded.total_tokens,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const insertUsageLog = db.prepare(`
    INSERT INTO gemini_usage_logs (
      user_key, feature, model, prompt_tokens, candidates_tokens, thoughts_tokens, total_tokens, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const getRecentUsageLogs = db.prepare(`
    SELECT id, user_key, feature, model, prompt_tokens, candidates_tokens, thoughts_tokens, total_tokens, created_at
    FROM gemini_usage_logs
    WHERE user_key = ?
    ORDER BY id DESC
    LIMIT 10
  `);
  const getFeatureAverages = db.prepare(`
    SELECT
      feature,
      COUNT(*) AS requestCount,
      CAST(AVG(prompt_tokens) AS INTEGER) AS averagePromptTokens,
      CAST(AVG(candidates_tokens + thoughts_tokens) AS INTEGER) AS averageOutputTokens,
      CAST(AVG(total_tokens) AS INTEGER) AS averageTotalTokens
    FROM (
      SELECT prompt_tokens, candidates_tokens, thoughts_tokens, total_tokens, feature
      FROM gemini_usage_logs
      WHERE user_key = ?
      ORDER BY id DESC
      LIMIT 10
    ) AS recent_logs
    GROUP BY feature
    ORDER BY feature
  `);
  const getAIAgentDailyUsage = db.prepare(`
    SELECT weighted_tokens, gemini_tokens, request_count, updated_at
    FROM ai_agent_daily_usage
    WHERE user_key = ? AND usage_date = ?
  `);
  const upsertAIAgentDailyUsage = db.prepare(`
    INSERT INTO ai_agent_daily_usage (
      user_key, usage_date, weighted_tokens, gemini_tokens, request_count, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_date) DO UPDATE SET
      weighted_tokens = weighted_tokens + excluded.weighted_tokens,
      gemini_tokens = gemini_tokens + excluded.gemini_tokens,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const insertAIAgentUsageLog = db.prepare(`
    INSERT INTO ai_agent_usage_logs (
      user_key, provider, feature, model, raw_tokens, weighted_tokens, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const getRecentAIAgentUsageLogs = db.prepare(`
    SELECT id, user_key, provider, feature, model, raw_tokens, weighted_tokens, created_at
    FROM ai_agent_usage_logs
    WHERE user_key = ?
    ORDER BY id DESC
    LIMIT 10
  `);
  const getSoundDailyUsage = db.prepare(`
    SELECT used_credits, request_count, updated_at
    FROM sound_ai_daily_usage
    WHERE user_key = ? AND usage_date = ?
  `);
  const upsertSoundDailyUsage = db.prepare(`
    INSERT INTO sound_ai_daily_usage (
      user_key, usage_date, used_credits, request_count, updated_at
    ) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_date) DO UPDATE SET
      used_credits = used_credits + excluded.used_credits,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const getAIAgentWeeklyUsage = db.prepare(`
    SELECT weighted_tokens, gemini_tokens, request_count, updated_at
    FROM ai_agent_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const upsertAIAgentWeeklyUsage = db.prepare(`
    INSERT INTO ai_agent_weekly_usage (
      user_key, usage_week, weighted_tokens, gemini_tokens, request_count, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_week) DO UPDATE SET
      weighted_tokens = weighted_tokens + excluded.weighted_tokens,
      gemini_tokens = gemini_tokens + excluded.gemini_tokens,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const getSoundWeeklyUsage = db.prepare(`
    SELECT used_credits, request_count, updated_at
    FROM sound_ai_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const upsertSoundWeeklyUsage = db.prepare(`
    INSERT INTO sound_ai_weekly_usage (
      user_key, usage_week, used_credits, request_count, updated_at
    ) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_week) DO UPDATE SET
      used_credits = used_credits + excluded.used_credits,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const getImageWeeklyUsage = db.prepare(`
    SELECT used_count, request_count, updated_at
    FROM image_ai_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const upsertImageWeeklyUsage = db.prepare(`
    INSERT INTO image_ai_weekly_usage (
      user_key, usage_week, used_count, request_count, updated_at
    ) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_key, usage_week) DO UPDATE SET
      used_count = used_count + excluded.used_count,
      request_count = request_count + 1,
      updated_at = excluded.updated_at
  `);
  const getImageJobSettlement = db.prepare(`
    SELECT job_id, user_key, usage_week, generated_count, settled_at
    FROM image_ai_job_settlements
    WHERE job_id = ?
  `);
  const insertImageJobSettlement = db.prepare(`
    INSERT OR IGNORE INTO image_ai_job_settlements (
      job_id, user_key, usage_week, generated_count, settled_at
    ) VALUES (?, ?, ?, ?, ?)
  `);
  const getQuotaOverride = db.prepare(`
    SELECT user_key, agent_weekly_limit, sound_weekly_limit, image_weekly_limit, note, updated_at
    FROM user_quota_overrides
    WHERE user_key = ?
  `);
  const upsertQuotaOverride = db.prepare(`
    INSERT INTO user_quota_overrides (
      user_key, agent_weekly_limit, sound_weekly_limit, image_weekly_limit, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_key) DO UPDATE SET
      agent_weekly_limit = excluded.agent_weekly_limit,
      sound_weekly_limit = excluded.sound_weekly_limit,
      image_weekly_limit = excluded.image_weekly_limit,
      note = excluded.note,
      updated_at = excluded.updated_at
  `);
  const deleteQuotaOverride = db.prepare(`
    DELETE FROM user_quota_overrides
    WHERE user_key = ?
  `);
  const getAllUsersForAdmin = db.prepare(`
    SELECT id, email, name, picture, created_at, last_login_at
    FROM users
    ORDER BY last_login_at DESC, email ASC
  `);
  const deleteAIAgentWeeklyUsage = db.prepare(`
    DELETE FROM ai_agent_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const deleteSoundWeeklyUsage = db.prepare(`
    DELETE FROM sound_ai_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const deleteImageWeeklyUsage = db.prepare(`
    DELETE FROM image_ai_weekly_usage
    WHERE user_key = ? AND usage_week = ?
  `);
  const insertCreditUsageLog = db.prepare(`
    INSERT INTO credit_usage_logs (
      user_key, category, feature, model, amount, unit, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function readKoreanUsageDate(nowMs = Date.now()) {
    return new Date(nowMs + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  function normalizeTokenCount(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }

  return {
    upsertGoogleUser(profile) {
      const id = String(profile?.sub || "").trim();
      const email = String(profile?.email || "").trim();
      if (!id) throw Object.assign(new Error("Google 사용자 식별자(sub)가 없습니다."), { status: 401 });
      if (!email) throw Object.assign(new Error("Google 계정에 이메일이 없습니다."), { status: 401 });
      const now = new Date().toISOString();
      const existing = getUserById.get(id);
      upsertUser.run(
        id,
        email,
        typeof profile.name === "string" ? profile.name : null,
        typeof profile.picture === "string" ? profile.picture : null,
        existing?.created_at || now,
        now
      );
      return getUserById.get(id);
    },
    getUserById(id) {
      if (!id) return null;
      return getUserById.get(String(id)) || null;
    },
    getQuotaOverride(userKey) {
      const key = String(userKey || "").trim();
      return key ? getQuotaOverride.get(key) || null : null;
    },
    recordCreditUsage(userKey, category, feature, model, amount, unit, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const normalizedCategory = ["agent", "sound", "image"].includes(String(category))
        ? String(category)
        : null;
      if (!normalizedCategory) return null;
      const featureName = String(feature || "").trim();
      if (!featureName) return null;
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const now = new Date(nowMs).toISOString();
      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) return null;
      const normalizedUnit = unit === "images" ? "images" : "credits";
      const normalizedAmount = normalizedUnit === "images"
        ? Math.max(1, Math.floor(parsedAmount))
        : (normalizedCategory === "agent"
          ? Number(parsedAmount.toFixed(1))
          : Math.max(1, Math.floor(parsedAmount)));
      insertCreditUsageLog.run(
        key,
        normalizedCategory,
        featureName,
        typeof model === "string" && model.trim() ? model.trim() : null,
        normalizedAmount,
        normalizedUnit,
        now
      );
      return {
        userKey: key,
        category: normalizedCategory,
        feature: featureName,
        model: typeof model === "string" && model.trim() ? model.trim() : null,
        amount: normalizedAmount,
        unit: normalizedUnit,
        createdAt: now
      };
    },
    getCreditUsageLogs(userKey, category = "all", limit = 100) {
      const key = String(userKey || "").trim();
      if (!key) return [];
      const normalizedCategory = ["agent", "sound", "image"].includes(String(category))
        ? String(category)
        : "all";
      const parsedLimit = Number(limit);
      const maxLimit = Number.isSafeInteger(parsedLimit)
        ? Math.max(1, Math.min(300, parsedLimit))
        : 100;
      const rows = normalizedCategory === "all"
        ? db.prepare(`
            SELECT id, category, feature, model, amount, unit, created_at
            FROM credit_usage_logs
            WHERE user_key = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `).all(key, maxLimit)
        : db.prepare(`
            SELECT id, category, feature, model, amount, unit, created_at
            FROM credit_usage_logs
            WHERE user_key = ? AND category = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `).all(key, normalizedCategory, maxLimit);
      return rows.map((row) => ({
        id: row.id,
        category: row.category,
        feature: row.feature,
        model: row.model,
        amount: Number(row.amount),
        unit: row.unit,
        createdAt: row.created_at
      }));
    },
    getEffectiveWeeklyLimits(userKey, defaults = {}) {
      const key = String(userKey || "").trim();
      const agentDefault = Number.isSafeInteger(Number(defaults.agent)) && Number(defaults.agent) > 0
        ? Number(defaults.agent)
        : 1000;
      const soundDefault = Number.isSafeInteger(Number(defaults.sound)) && Number(defaults.sound) > 0
        ? Number(defaults.sound)
        : 2000;
      const imageDefault = Number.isSafeInteger(Number(defaults.image)) && Number(defaults.image) > 0
        ? Number(defaults.image)
        : 50;
      const override = key ? getQuotaOverride.get(key) || null : null;
      const normalizeLimit = (value, fallback) => {
        const parsed = Number(value);
        if (parsed === -1) return { weeklyLimit: -1, isOverride: value != null, isUnlimited: true };
        if (Number.isSafeInteger(parsed) && parsed > 0) {
          return { weeklyLimit: parsed, isOverride: value != null, isUnlimited: false };
        }
        return { weeklyLimit: fallback, isOverride: false, isUnlimited: false };
      };
      return {
        agent: normalizeLimit(override?.agent_weekly_limit, agentDefault),
        sound: normalizeLimit(override?.sound_weekly_limit, soundDefault),
        image: normalizeLimit(override?.image_weekly_limit, imageDefault)
      };
    },
    upsertQuotaOverride(userKey, limits = {}) {
      const key = String(userKey || "").trim();
      if (!key) throw Object.assign(new Error("사용자 키가 필요합니다."), { status: 400 });
      const normalizeLimit = (value) => {
        if (value === null || value === undefined || value === "") return null;
        const parsed = Number(value);
        if (parsed === -1) return -1;
        if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
        throw Object.assign(
          new Error("한도는 null, -1 또는 양의 정수여야 합니다."),
          { status: 400 }
        );
      };
      const now = new Date().toISOString();
      upsertQuotaOverride.run(
        key,
        normalizeLimit(limits.agentWeeklyLimit),
        normalizeLimit(limits.soundWeeklyLimit),
        normalizeLimit(limits.imageWeeklyLimit),
        typeof limits.note === "string" ? limits.note.slice(0, 2000) : null,
        now
      );
      return getQuotaOverride.get(key) || null;
    },
    resetWeeklyUsage(userKey, scope = "all", options = {}) {
      const key = String(userKey || "").trim();
      if (!key) throw Object.assign(new Error("사용자 키가 필요합니다."), { status: 400 });
      const weekStart = readKoreanWeekStart(
        Number.isFinite(options.nowMs) ? options.nowMs : Date.now()
      );
      const normalizedScope = String(scope || "all").trim().toLowerCase();
      db.exec("BEGIN");
      try {
        if (normalizedScope === "all" || normalizedScope === "agent") {
          deleteAIAgentWeeklyUsage.run(key, weekStart);
        }
        if (normalizedScope === "all" || normalizedScope === "sound") {
          deleteSoundWeeklyUsage.run(key, weekStart);
        }
        if (normalizedScope === "all" || normalizedScope === "image") {
          deleteImageWeeklyUsage.run(key, weekStart);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return { ok: true, userKey: key, weekStart, scope: normalizedScope };
    },
    listUsersForAdmin(defaults = {}, options = {}) {
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      return getAllUsersForAdmin.all().map((user) => {
        const effective = this.getEffectiveWeeklyLimits(user.id, defaults);
        const agentRow = getAIAgentWeeklyUsage.get(user.id, weekStart);
        const soundRow = getSoundWeeklyUsage.get(user.id, weekStart);
        const imageRow = getImageWeeklyUsage.get(user.id, weekStart);
        const agentWeighted = normalizeTokenCount(agentRow?.weighted_tokens);
        const agentUsedCredits = effective.agent.isUnlimited
          ? Number((agentWeighted / 1000).toFixed(1))
          : Number((agentWeighted / 1000).toFixed(1));
        const soundUsed = normalizeTokenCount(soundRow?.used_credits);
        const imageUsed = normalizeTokenCount(imageRow?.used_count);
        const override = getQuotaOverride.get(user.id) || null;
        return {
          userKey: user.id,
          email: user.email,
          name: user.name,
          picture: user.picture,
          lastLoginAt: user.last_login_at,
          note: override?.note || null,
          agent: {
            usedCredits: agentUsedCredits,
            weeklyLimit: effective.agent.weeklyLimit,
            remainingCredits: effective.agent.isUnlimited
              ? -1
              : Number(Math.max(0, effective.agent.weeklyLimit - agentUsedCredits).toFixed(1)),
            isOverride: effective.agent.isOverride,
            isUnlimited: effective.agent.isUnlimited
          },
          sound: {
            usedCredits: soundUsed,
            weeklyLimit: effective.sound.weeklyLimit,
            remainingCredits: effective.sound.isUnlimited
              ? -1
              : Math.max(0, effective.sound.weeklyLimit - soundUsed),
            isOverride: effective.sound.isOverride,
            isUnlimited: effective.sound.isUnlimited
          },
          image: {
            usedCount: imageUsed,
            weeklyLimit: effective.image.weeklyLimit,
            remainingCount: effective.image.isUnlimited
              ? -1
              : Math.max(0, effective.image.weeklyLimit - imageUsed),
            isOverride: effective.image.isOverride,
            isUnlimited: effective.image.isUnlimited
          }
        };
      });
    },
    getGeminiUsage(userKey, dailyLimit, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const parsedLimit = Number(dailyLimit);
      const limit = Number.isSafeInteger(parsedLimit) && parsedLimit > 0
        ? parsedLimit
        : 300000;
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const usageDate = readKoreanUsageDate(nowMs);
      const daily = getDailyUsage.get(key, usageDate);
      const todayPromptTokens = normalizeTokenCount(daily?.prompt_tokens);
      const todayOutputTokens = normalizeTokenCount(daily?.output_tokens);
      const todayTotalTokens = normalizeTokenCount(daily?.total_tokens);
      return {
        usageDate,
        todayPromptTokens,
        todayOutputTokens,
        todayTotalTokens,
        dailyLimit: limit,
        remainingTokens: Math.max(0, limit - todayTotalTokens),
        requestCount: normalizeTokenCount(daily?.request_count),
        recentLogs: getRecentUsageLogs.all(key).map((row) => ({
          id: row.id,
          feature: row.feature,
          model: row.model,
          promptTokens: normalizeTokenCount(row.prompt_tokens),
          candidatesTokens: normalizeTokenCount(row.candidates_tokens),
          thoughtsTokens: normalizeTokenCount(row.thoughts_tokens),
          outputTokens: normalizeTokenCount(row.candidates_tokens) + normalizeTokenCount(row.thoughts_tokens),
          totalTokens: normalizeTokenCount(row.total_tokens),
          createdAt: row.created_at
        })),
        featureAverages: getFeatureAverages.all(key).map((row) => ({
          feature: row.feature,
          requestCount: normalizeTokenCount(row.requestCount),
          averagePromptTokens: normalizeTokenCount(row.averagePromptTokens),
          averageOutputTokens: normalizeTokenCount(row.averageOutputTokens),
          averageTotalTokens: normalizeTokenCount(row.averageTotalTokens)
        }))
      };
    },
    recordGeminiUsage(userKey, feature, model, usage, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const featureName = String(feature || "unknown").trim() || "unknown";
      const modelName = String(model || "unknown").trim() || "unknown";
      const promptTokens = normalizeTokenCount(usage?.promptTokens);
      const candidatesTokens = normalizeTokenCount(usage?.candidatesTokens);
      const thoughtsTokens = normalizeTokenCount(usage?.thoughtsTokens);
      const outputTokens = normalizeTokenCount(usage?.outputTokens)
        || candidatesTokens + thoughtsTokens;
      const totalTokens = normalizeTokenCount(usage?.totalTokens)
        || promptTokens + outputTokens;
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const usageDate = readKoreanUsageDate(nowMs);
      const now = new Date(nowMs).toISOString();

      db.exec("BEGIN");
      try {
        upsertDailyUsage.run(
          key,
          usageDate,
          promptTokens,
          outputTokens,
          totalTokens,
          now
        );
        insertUsageLog.run(
          key,
          featureName,
          modelName,
          promptTokens,
          candidatesTokens,
          thoughtsTokens,
          totalTokens,
          now
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      return this.getGeminiUsage(key, options.dailyLimit, { nowMs });
    },
    getAIAgentUsage(userKey, weeklyCreditLimit, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const creditLimitParsed = Number(weeklyCreditLimit);
      const isUnlimited = creditLimitParsed === -1;
      const weeklyLimit = isUnlimited
        ? -1
        : (Number.isSafeInteger(creditLimitParsed) && creditLimitParsed > 0
          ? creditLimitParsed
          : 1000);
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const weekly = getAIAgentWeeklyUsage.get(key, weekStart);
      const usedWeightedTokens = normalizeTokenCount(weekly?.weighted_tokens);
      const weeklyWeightedLimit = isUnlimited ? -1 : weeklyLimit * 1000;
      const usedCredits = Number((usedWeightedTokens / 1000).toFixed(1));
      const remainingCredits = isUnlimited
        ? -1
        : Number(Math.max(0, weeklyLimit - usedCredits).toFixed(1));
      return {
        usageDate: weekStart,
        weekStart,
        usedCredits,
        weeklyLimit,
        remainingCredits,
        isUnlimited,
        usedWeightedTokens,
        weeklyWeightedLimit,
        remainingWeightedTokens: isUnlimited ? -1 : Math.max(0, weeklyWeightedLimit - usedWeightedTokens),
        geminiTokens: normalizeTokenCount(weekly?.gemini_tokens),
        requestCount: normalizeTokenCount(weekly?.request_count),
        recentLogs: getRecentAIAgentUsageLogs.all(key).map((row) => ({
          id: row.id,
          provider: row.provider,
          feature: row.feature,
          model: row.model,
          rawTokens: normalizeTokenCount(row.raw_tokens),
          weightedTokens: normalizeTokenCount(row.weighted_tokens),
          createdAt: row.created_at
        }))
      };
    },
    recordAIAgentUsage(userKey, provider, feature, model, rawTokens, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const providerName = "gemini";
      const featureName = String(feature || "unknown").trim() || "unknown";
      const modelName = String(model || "unknown").trim() || "unknown";
      const raw = normalizeTokenCount(rawTokens);
      const weighted = raw;
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const now = new Date(nowMs).toISOString();

      db.exec("BEGIN");
      try {
        upsertAIAgentWeeklyUsage.run(
          key,
          weekStart,
          weighted,
          raw,
          now
        );
        insertAIAgentUsageLog.run(
          key,
          providerName,
          featureName,
          modelName,
          raw,
          weighted,
          now
        );
        if (weighted > 0) {
          insertCreditUsageLog.run(
            key,
            "agent",
            featureName,
            modelName,
            Number((weighted / 1000).toFixed(1)),
            "credits",
            now
          );
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      return this.getAIAgentUsage(key, options.weeklyCreditLimit ?? options.dailyCreditLimit, { nowMs });
    },
    getSoundUsage(userKey, weeklyCreditLimit, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const creditLimitParsed = Number(weeklyCreditLimit);
      const isUnlimited = creditLimitParsed === -1;
      const weeklyLimit = isUnlimited
        ? -1
        : (Number.isSafeInteger(creditLimitParsed) && creditLimitParsed > 0
          ? creditLimitParsed
          : 2000);
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const weekly = getSoundWeeklyUsage.get(key, weekStart);
      const usedCredits = normalizeTokenCount(weekly?.used_credits);
      return {
        usageDate: weekStart,
        weekStart,
        usedCredits,
        weeklyLimit,
        remainingCredits: isUnlimited ? -1 : Math.max(0, weeklyLimit - usedCredits),
        isUnlimited,
        requestCount: normalizeTokenCount(weekly?.request_count)
      };
    },
    recordSoundUsage(userKey, usedCredits, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const credits = normalizeTokenCount(usedCredits);
      if (credits <= 0) {
        return this.getSoundUsage(key, options.weeklyCreditLimit ?? options.dailyCreditLimit, options);
      }
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const now = new Date(nowMs).toISOString();

      db.exec("BEGIN");
      try {
        upsertSoundWeeklyUsage.run(key, weekStart, credits, now);
        insertCreditUsageLog.run(
          key,
          "sound",
          typeof options.feature === "string" && options.feature.trim()
            ? options.feature.trim()
            : "elevenlabs_sfx",
          typeof options.model === "string" && options.model.trim()
            ? options.model.trim()
            : null,
          credits,
          "credits",
          now
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      return this.getSoundUsage(key, options.weeklyCreditLimit ?? options.dailyCreditLimit, { nowMs });
    },
    getImageUsage(userKey, weeklyLimit, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const limitParsed = Number(weeklyLimit);
      const isUnlimited = limitParsed === -1;
      const limit = isUnlimited
        ? -1
        : (Number.isSafeInteger(limitParsed) && limitParsed > 0
          ? limitParsed
          : 50);
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const weekly = getImageWeeklyUsage.get(key, weekStart);
      const usedCount = normalizeTokenCount(weekly?.used_count);
      return {
        usageWeek: weekStart,
        weekStart,
        usedCount,
        weeklyLimit: limit,
        remainingCount: isUnlimited ? -1 : Math.max(0, limit - usedCount),
        isUnlimited,
        requestCount: normalizeTokenCount(weekly?.request_count)
      };
    },
    recordImageUsage(userKey, usedCount, options = {}) {
      const key = String(userKey || "local").trim() || "local";
      const count = normalizeTokenCount(usedCount);
      if (count <= 0) {
        return this.getImageUsage(key, options.weeklyLimit, options);
      }
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const now = new Date(nowMs).toISOString();

      db.exec("BEGIN");
      try {
        upsertImageWeeklyUsage.run(key, weekStart, count, now);
        insertCreditUsageLog.run(
          key,
          "image",
          typeof options.feature === "string" && options.feature.trim()
            ? options.feature.trim()
            : "image_generate",
          typeof options.model === "string" && options.model.trim()
            ? options.model.trim()
            : null,
          count,
          "images",
          now
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      return this.getImageUsage(key, options.weeklyLimit, { nowMs });
    },
    settleImageJobOnce(jobId, userKey, generatedCount, options = {}) {
      const id = String(jobId || "").trim();
      if (!id) return null;
      const existing = getImageJobSettlement.get(id);
      if (existing) return existing;
      const key = String(userKey || "local").trim() || "local";
      const count = normalizeTokenCount(generatedCount);
      if (count <= 0) return null;
      const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const weekStart = readKoreanWeekStart(nowMs);
      const now = new Date(nowMs).toISOString();

      db.exec("BEGIN");
      try {
        insertImageJobSettlement.run(id, key, weekStart, count, now);
        upsertImageWeeklyUsage.run(key, weekStart, count, now);
        insertCreditUsageLog.run(
          key,
          "image",
          typeof options.feature === "string" && options.feature.trim()
            ? options.feature.trim()
            : "image_generate",
          typeof options.model === "string" && options.model.trim()
            ? options.model.trim()
            : null,
          count,
          "images",
          now
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return getImageJobSettlement.get(id);
    },
    close() {
      db.close();
    }
  };
}
