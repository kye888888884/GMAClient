import multer from "multer";
import {
  exportLocalPackage,
  importPackageBufferIntoProject,
  inspectPackageBuffer,
  scanProjectExportables
} from "./yymps.js";
import {
  deleteVaultPackage,
  listVaultPackages,
  readVaultPackage,
  savePackageToVault
} from "./vault.js";
import {
  addPackageSource,
  duplicatePrefabAssetsIntoProject,
  fetchPackageDetail,
  getGmpmStatus,
  inspectInstalledPrefab,
  installGmpmPackage,
  linkPrefabToProject,
  listPackageSources,
  removePackageSource,
  repairMissingPrefabs,
  searchAllCatalogs,
  uninstallCachedPrefab,
  unlinkPrefabFromProject,
  updatePackageSource
} from "./gmpm.js";

const packageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 150 * 1024 * 1024, files: 10 }
});

function parseJsonField(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function registerPackageManager(router, ctx) {
  const {
    projectRoot,
    requireProjectYyp,
    getProjectResourceOrderPath,
    assertSafeProjectPath,
    gmCli,
    invalidateCaches
  } = ctx;

  function resolveYyp() {
    const yypPath = requireProjectYyp();
    assertSafeProjectPath(yypPath);
    const resourceOrderPath = typeof getProjectResourceOrderPath === "function"
      ? getProjectResourceOrderPath()
      : null;
    return { yypPath, resourceOrderPath };
  }

  // ===== 1. Export (.yymps) =====

  router.get("/local/packages/exportables", (_req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const data = scanProjectExportables(projectRoot, yypPath, assertSafeProjectPath);
      res.json({ ok: true, ...data });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "프로젝트 에셋 목록 조회 실패" });
    }
  });

  router.post("/local/packages/export", (req, res) => {
    try {
      const { yypPath, resourceOrderPath } = resolveYyp();
      const {
        resources = [],
        includedFiles = [],
        metadata = {},
        saveToVault: shouldSaveVault = false,
        download = true
      } = req.body || {};

      const exported = exportLocalPackage({
        projectRoot,
        yypPath,
        resourceOrderPath,
        assertSafeProjectPath,
        resources,
        includedFiles,
        metadata
      });

      let vaultEntry = null;
      if (shouldSaveVault) {
        vaultEntry = savePackageToVault(exported.buffer, exported.fileName).item;
      }

      if (!download) {
        res.status(201).json({
          ok: true,
          fileName: exported.fileName,
          metadata: exported.metadata,
          resourceCount: exported.resourceCount,
          includedFileCount: exported.includedFileCount,
          sizeBytes: exported.sizeBytes,
          vaultItem: vaultEntry
        });
        return;
      }

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(exported.fileName)}"`);
      res.setHeader("X-GMA-Package-Filename", encodeURIComponent(exported.fileName));
      if (vaultEntry?.id) res.setHeader("X-GMA-Vault-Id", vaultEntry.id);
      res.send(exported.buffer);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || ".yymps 패키지 생성 실패" });
    }
  });

  // ===== 2. Local Package Inspect & Import (.yymps / .tgz) =====

  router.post("/local/packages/inspect", packageUpload.single("file"), (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      if (!req.file?.buffer) {
        res.status(400).json({ error: "검사할 .yymps 또는 .tgz 파일을 선택하세요." });
        return;
      }
      const inspection = inspectPackageBuffer(req.file.buffer, {
        fileName: req.file.originalname || "package.yymps",
        projectRoot,
        yypPath
      });
      res.json({ ok: true, inspection });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 검사 실패" });
    }
  });

  router.post("/local/packages/import", packageUpload.single("file"), (req, res) => {
    try {
      const { yypPath, resourceOrderPath } = resolveYyp();
      if (!req.file?.buffer) {
        res.status(400).json({ error: "가져올 .yymps 또는 .tgz 파일을 선택하세요." });
        return;
      }
      const selectedResources = parseJsonField(req.body?.selectedResources, null);
      const selectedIncludedFiles = parseJsonField(req.body?.selectedIncludedFiles, null);
      const itemPolicies = parseJsonField(req.body?.itemPolicies, {});
      const conflictPolicy = String(req.body?.conflictPolicy || "skip");
      const remapMissingGroups = String(req.body?.remapMissingGroups ?? "true") !== "false";
      const targetFolderPrefix = String(req.body?.targetFolderPrefix || "");
      const saveToVaultFlag = String(req.body?.saveToVault || "false") === "true";

      let vaultItem = null;
      if (saveToVaultFlag) {
        vaultItem = savePackageToVault(req.file.buffer, req.file.originalname || "package.yymps").item;
      }

      const result = importPackageBufferIntoProject({
        projectRoot,
        yypPath,
        resourceOrderPath,
        assertSafeProjectPath,
        gmCli,
        archiveBuffer: req.file.buffer,
        fileName: req.file.originalname || "package.yymps",
        selectedResources,
        selectedIncludedFiles,
        conflictPolicy,
        itemPolicies,
        remapMissingGroups,
        targetFolderPrefix
      });

      if (result.changedFiles > 0) invalidateCaches?.();
      res.json({ ...result, vaultItem });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 가져오기 실패" });
    }
  });

  // ===== 3. Local Package Vault =====

  router.get("/local/packages/vault", (_req, res) => {
    try {
      res.json({ ok: true, items: listVaultPackages() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "로컬 보관함 조회 실패" });
    }
  });

  router.post("/local/packages/vault", packageUpload.array("files", 20), (req, res) => {
    try {
      const files = Array.isArray(req.files) ? req.files : [];
      if (!files.length) {
        res.status(400).json({ error: "보관함에 추가할 .yymps 파일을 선택하세요." });
        return;
      }
      const saved = [];
      for (const file of files) {
        const result = savePackageToVault(file.buffer, file.originalname || "package.yymps");
        saved.push(result);
      }
      res.status(201).json({ ok: true, saved, items: listVaultPackages() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "보관함 저장 실패" });
    }
  });

  router.get("/local/packages/vault/:id/inspect", (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const { item, buffer } = readVaultPackage(req.params.id);
      const inspection = inspectPackageBuffer(buffer, {
        fileName: item.fileName,
        projectRoot,
        yypPath
      });
      res.json({ ok: true, item, inspection });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "보관함 패키지 검사 실패" });
    }
  });

  router.get("/local/packages/vault/:id/download", (req, res) => {
    try {
      const { item, buffer } = readVaultPackage(req.params.id);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(item.fileName)}"`);
      res.send(buffer);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "보관함 패키지 다운로드 실패" });
    }
  });

  router.post("/local/packages/vault/:id/import", (req, res) => {
    try {
      const { yypPath, resourceOrderPath } = resolveYyp();
      const { item, buffer } = readVaultPackage(req.params.id);
      const {
        selectedResources = null,
        selectedIncludedFiles = null,
        conflictPolicy = "skip",
        itemPolicies = {},
        remapMissingGroups = true,
        targetFolderPrefix = ""
      } = req.body || {};

      const result = importPackageBufferIntoProject({
        projectRoot,
        yypPath,
        resourceOrderPath,
        assertSafeProjectPath,
        gmCli,
        archiveBuffer: buffer,
        fileName: item.fileName,
        selectedResources,
        selectedIncludedFiles,
        conflictPolicy,
        itemPolicies,
        remapMissingGroups,
        targetFolderPrefix
      });
      if (result.changedFiles > 0) invalidateCaches?.();
      res.json({ ...result, vaultId: item.id });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "보관함 패키지 적용 실패" });
    }
  });

  router.post("/local/packages/vault/batch-import", (req, res) => {
    try {
      const { yypPath, resourceOrderPath } = resolveYyp();
      const {
        ids = [],
        conflictPolicy = "skip",
        remapMissingGroups = true,
        targetFolderPrefix = ""
      } = req.body || {};
      if (!Array.isArray(ids) || !ids.length) {
        res.status(400).json({ error: "적용할 보관함 패키지를 1개 이상 선택하세요." });
        return;
      }

      const results = [];
      let totalChanged = 0;
      for (const id of ids) {
        const { item, buffer } = readVaultPackage(id);
        const result = importPackageBufferIntoProject({
          projectRoot,
          yypPath,
          resourceOrderPath,
          assertSafeProjectPath,
          gmCli,
          archiveBuffer: buffer,
          fileName: item.fileName,
          conflictPolicy,
          remapMissingGroups,
          targetFolderPrefix
        });
        totalChanged += result.changedFiles || 0;
        results.push({ id: item.id, displayName: item.displayName, ...result });
      }
      if (totalChanged > 0) invalidateCaches?.();
      res.json({ ok: true, results, totalChanged });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "다중 패키지 적용 실패" });
    }
  });

  router.delete("/local/packages/vault/:id", (req, res) => {
    try {
      const result = deleteVaultPackage(req.params.id);
      res.json({ ...result, items: listVaultPackages() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "보관함 패키지 삭제 실패" });
    }
  });

  // ===== 4. GMPM Remote Registry & Prefabs =====

  router.get("/local/packages/gmpm/status", async (_req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const status = await getGmpmStatus({ projectRoot, yypPath, gmCli, assertSafeProjectPath });
      res.json({ ok: true, ...status });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "GMPM 상태 조회 실패" });
    }
  });

  router.get("/local/packages/gmpm/sources", (_req, res) => {
    try {
      res.json({ ok: true, sources: listPackageSources() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 소스 목록 조회 실패" });
    }
  });

  router.post("/local/packages/gmpm/sources", (req, res) => {
    try {
      const source = addPackageSource(req.body || {});
      res.status(201).json({ ok: true, source, sources: listPackageSources() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 소스 추가 실패" });
    }
  });

  router.patch("/local/packages/gmpm/sources/:id", (req, res) => {
    try {
      const source = updatePackageSource(req.params.id, req.body || {});
      res.json({ ok: true, source, sources: listPackageSources() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 소스 수정 실패" });
    }
  });

  router.delete("/local/packages/gmpm/sources/:id", (req, res) => {
    try {
      const result = removePackageSource(req.params.id);
      res.json({ ...result, sources: listPackageSources() });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 소스 삭제 실패" });
    }
  });

  router.get("/local/packages/gmpm/catalog", async (req, res) => {
    try {
      const data = await searchAllCatalogs({
        sourceId: String(req.query.sourceId || ""),
        query: String(req.query.q || ""),
        refresh: String(req.query.refresh || "") === "1",
        includeToolchains: String(req.query.includeToolchains || "") === "1"
      });
      res.json({ ok: true, ...data });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "레지스트리 카탈로그 조회 실패" });
    }
  });

  router.get("/local/packages/gmpm/detail", async (req, res) => {
    try {
      const detail = await fetchPackageDetail({
        sourceId: String(req.query.sourceId || ""),
        name: String(req.query.name || "")
      });
      res.json({ ok: true, detail });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "패키지 상세 정보 조회 실패" });
    }
  });

  router.post("/local/packages/gmpm/install", async (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const { sourceId, name, version = "", scope = "global", linkToProject = true } = req.body || {};
      if (!name) {
        res.status(400).json({ error: "설치할 패키지 이름을 지정하세요." });
        return;
      }
      const result = await installGmpmPackage({
        projectRoot,
        yypPath,
        assertSafeProjectPath,
        gmCli,
        sourceId,
        name,
        version,
        scope: scope === "project" ? "project" : "global",
        linkToProject: linkToProject !== false
      });
      if (linkToProject !== false) invalidateCaches?.();
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "GMPM 패키지 설치 실패" });
    }
  });

  router.post("/local/packages/gmpm/link", (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const { dirName, yypFile, packageId } = req.body || {};
      const result = linkPrefabToProject({
        projectRoot,
        yypPath,
        assertSafeProjectPath,
        gmCli,
        dirName,
        yypFile,
        packageId
      });
      if (result.changed > 0) invalidateCaches?.();
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "프리팹 프로젝트 연결 실패" });
    }
  });

  router.delete("/local/packages/gmpm/link/:name", (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const result = unlinkPrefabFromProject({
        projectRoot,
        yypPath,
        assertSafeProjectPath,
        gmCli,
        name: req.params.name
      });
      if (result.changed > 0) invalidateCaches?.();
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "프리팹 연결 해제 실패" });
    }
  });

  router.post("/local/packages/gmpm/repair", async (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const scope = req.body?.scope === "project" ? "project" : "global";
      const result = await repairMissingPrefabs({
        projectRoot,
        yypPath,
        assertSafeProjectPath,
        gmCli,
        scope
      });
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "누락 프리팹 복구 실패" });
    }
  });

  router.delete("/local/packages/gmpm/installed/:dirName", async (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const scope = String(req.query.scope || "global");
      const unlink = String(req.query.unlink ?? "true") !== "false";
      const result = await uninstallCachedPrefab({
        projectRoot,
        yypPath,
        assertSafeProjectPath,
        gmCli,
        dirName: req.params.dirName,
        scope,
        unlink
      });
      if (unlink) invalidateCaches?.();
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "프리팹 제거 실패" });
    }
  });

  router.get("/local/packages/gmpm/installed/:dirName/inspect", async (req, res) => {
    try {
      const { yypPath } = resolveYyp();
      const scope = String(req.query.scope || "global");
      const inspection = await inspectInstalledPrefab({
        projectRoot,
        yypPath,
        gmCli,
        dirName: req.params.dirName,
        scope
      });
      res.json({ ok: true, inspection });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "설치된 프리팹 검사 실패" });
    }
  });

  router.post("/local/packages/gmpm/installed/:dirName/duplicate", async (req, res) => {
    try {
      const { yypPath, resourceOrderPath } = resolveYyp();
      const {
        scope = "global",
        selectedResources = null,
        selectedIncludedFiles = null,
        conflictPolicy = "skip",
        itemPolicies = {},
        remapMissingGroups = true,
        targetFolderPrefix = ""
      } = req.body || {};
      const result = await duplicatePrefabAssetsIntoProject({
        projectRoot,
        yypPath,
        resourceOrderPath,
        assertSafeProjectPath,
        gmCli,
        dirName: req.params.dirName,
        scope,
        selectedResources,
        selectedIncludedFiles,
        conflictPolicy,
        itemPolicies,
        remapMissingGroups,
        targetFolderPrefix
      });
      if (result.changedFiles > 0) invalidateCaches?.();
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "프리팹 에셋 복제 실패" });
    }
  });
}
