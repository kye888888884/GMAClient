import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Download,
  Globe,
  Link2,
  Link2Off,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Wrench
} from "lucide-react";

export default function GmpmRegistryPanel({ onProjectMutated, onNotify }) {
  const [subTab, setSubTab] = useState("installed"); // installed | browse | sources
  const [status, setStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Browse state
  const [catalog, setCatalog] = useState([]);
  const [catalogErrors, setCatalogErrors] = useState([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [includeToolchains, setIncludeToolchains] = useState(false);

  const [selectedPkg, setSelectedPkg] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [installVersion, setInstallVersion] = useState("");
  const [installScope, setInstallScope] = useState("global");
  const [linkAfterInstall, setLinkAfterInstall] = useState(true);

  // Duplicate-into-project modal state for an installed prefab
  const [dupTarget, setDupTarget] = useState(null); // { dirName, scope, inspection }
  const [dupChecked, setDupChecked] = useState(() => new Set());
  const [dupConflictPolicy, setDupConflictPolicy] = useState("skip");

  // Sources form
  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newSourceType, setNewSourceType] = useState("registry");

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError("");
    try {
      const res = await fetch("/local/packages/gmpm/status", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "GMPM 상태 조회 실패");
      setStatus(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadCatalog = useCallback(async (refresh = false) => {
    setLoadingCatalog(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (sourceFilter) params.set("sourceId", sourceFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      if (refresh) params.set("refresh", "1");
      if (includeToolchains) params.set("includeToolchains", "1");
      const res = await fetch(`/local/packages/gmpm/catalog?${params.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "레지스트리 카탈로그 조회 실패");
      setCatalog(Array.isArray(data.packages) ? data.packages : []);
      setCatalogErrors(Array.isArray(data.errors) ? data.errors : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingCatalog(false);
    }
  }, [sourceFilter, searchQuery, includeToolchains]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (subTab === "browse" && catalog.length === 0 && !loadingCatalog) {
      void loadCatalog(false);
    }
  }, [subTab, catalog.length, loadingCatalog, loadCatalog]);

  async function selectCatalogPackage(pkg) {
    setSelectedPkg(pkg);
    setDetail(null);
    setLoadingDetail(true);
    setError("");
    try {
      const params = new URLSearchParams({ sourceId: pkg.sourceId, name: pkg.name });
      const res = await fetch(`/local/packages/gmpm/detail?${params.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "상세 정보 조회 실패");
      setDetail(data.detail);
      setInstallVersion(data.detail?.latestVersion || pkg.version || "");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingDetail(false);
    }
  }

  async function installSelected() {
    if (!detail) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/local/packages/gmpm/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceId: detail.sourceId,
          name: detail.name,
          version: installVersion || detail.latestVersion,
          scope: installScope,
          linkToProject: linkAfterInstall
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "패키지 설치 실패");
      await loadStatus();
      if (linkAfterInstall) onProjectMutated?.();
      onNotify?.(`"${detail.name}@${installVersion || detail.latestVersion}" 설치 완료${linkAfterInstall ? " 및 .yyp 연결됨" : ""}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function linkPrefab(item) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/local/packages/gmpm/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dirName: item.dirName, yypFile: item.yypFile, packageId: item.packageId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "연결 실패");
      await loadStatus();
      onProjectMutated?.();
      onNotify?.(`"${item.dirName}" 프리팹을 프로젝트 .yyp에 연결했습니다.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function unlinkPrefab(name) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/gmpm/link/${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "연결 해제 실패");
      await loadStatus();
      onProjectMutated?.();
      onNotify?.(`"${name}" 연결을 해제했습니다.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function uninstallPrefab(item) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/gmpm/installed/${encodeURIComponent(item.dirName)}?scope=${encodeURIComponent(item.scope)}&unlink=true`, {
        method: "DELETE"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "제거 실패");
      await loadStatus();
      onProjectMutated?.();
      onNotify?.(`"${item.dirName}" 제거 완료`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function repairMissing() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/local/packages/gmpm/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: installScope })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data.repaired) throw new Error(data.error || "복구 실패");
      await loadStatus();
      onNotify?.(`복구 완료: 성공 ${data.repaired?.length || 0}건, 실패 ${data.failed?.length || 0}건`);
      if (data.failed?.length) {
        setError(data.failed.map((f) => `${f.name}: ${f.error}`).join(" / "));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function openDuplicateInspector(item) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/gmpm/installed/${encodeURIComponent(item.dirName)}/inspect?scope=${encodeURIComponent(item.scope)}`, {
        cache: "no-store"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "프리팹 내부 에셋 조회 실패");
      setDupTarget({ dirName: item.dirName, scope: item.scope, inspection: data.inspection });
      setDupChecked(new Set((data.inspection?.resources || []).filter((r) => r.valid).map((r) => r.key)));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function executeDuplicateIntoProject() {
    if (!dupTarget) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/gmpm/installed/${encodeURIComponent(dupTarget.dirName)}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: dupTarget.scope,
          selectedResources: [...dupChecked],
          conflictPolicy: dupConflictPolicy,
          remapMissingGroups: true
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "복제 실패");
      if (data.changedFiles > 0) {
        const changedPaths = [
          ...(data.imported || []).map((k) => `${k}/`),
          ...(data.overwritten || []).map((k) => `${k}/`),
          ...(data.renamed || []).map((r) => `${r.to}/`),
          ...(data.includedFiles || [])
        ];
        onProjectMutated?.(changedPaths);
      }
      const count = (data.imported?.length || 0) + (data.overwritten?.length || 0) + (data.renamed?.length || 0);
      onNotify?.(`프리팹 "${dupTarget.dirName}"에서 에셋 ${count}개를 프로젝트로 복제했습니다.`);
      setDupTarget(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function addSource(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/local/packages/gmpm/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newSourceName, url: newSourceUrl, type: newSourceType })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "소스 추가 실패");
      setNewSourceName("");
      setNewSourceUrl("");
      await loadStatus();
      onNotify?.(`패키지 소스 "${data.source?.name}" 추가됨`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleSource(src) {
    setBusy(true);
    try {
      const res = await fetch(`/local/packages/gmpm/sources/${encodeURIComponent(src.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !src.enabled })
      });
      if (!res.ok) throw new Error("소스 상태 변경 실패");
      await loadStatus();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteSource(src) {
    setBusy(true);
    try {
      const res = await fetch(`/local/packages/gmpm/sources/${encodeURIComponent(src.id)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "소스 삭제 실패");
      await loadStatus();
      onNotify?.(`소스 "${src.name}" 삭제됨`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const linkedSet = new Set((status?.projectLinks || []).map((l) => l.name.toLowerCase()));
  const allInstalled = [
    ...(status?.installed?.project || []),
    ...(status?.installed?.global || []),
    ...(status?.installed?.ide || [])
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1B1B1B]">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#363636] bg-[#242424] px-3 py-2 text-xs">
        {[
          { id: "installed", label: `설치됨 · 프로젝트 연결 (${status?.projectLinks?.length ?? 0})`, icon: Package },
          { id: "browse", label: "레지스트리 탐색 (gmpm.gamemaker.io)", icon: Globe },
          { id: "sources", label: `소스 관리 (${status?.sources?.length ?? 1})`, icon: Settings2 }
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[11px] font-semibold transition ${
                active
                  ? "border-[#5CD68D] bg-[#22352A] text-[#9DE0B8]"
                  : "border-[#404040] bg-[#2D2D2D] text-[#B8B8B8] hover:text-white"
              }`}
            >
              <Icon size={12} />
              <span>{tab.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => (subTab === "browse" ? void loadCatalog(true) : void loadStatus())}
          className="ml-auto flex items-center gap-1 rounded-[3px] border border-[#424242] bg-[#2D2D2D] px-2 py-1 text-[11px] text-[#CCCCCC] hover:bg-[#3A3A3A]"
        >
          <RefreshCw size={12} className={loadingStatus || loadingCatalog ? "animate-spin" : ""} />
          <span>새로고침</span>
        </button>
      </div>

      {status?.missingCount > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-[#7E4A36] bg-[#3A251D] px-4 py-2 text-xs text-[#F5B49A]">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} />
            <span>현재 `.yyp`가 참조하는 프리팹 중 <strong>{status.missingCount}개</strong>가 로컬 캐시에 없어 빌드가 실패할 수 있습니다.</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void repairMissing()}
            className="flex shrink-0 items-center gap-1 rounded-[3px] border border-[#A56248] bg-[#5A3224] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#6E3D2C] disabled:opacity-50"
          >
            <Wrench size={12} /> 누락 프리팹 모두 복구
          </button>
        </div>
      )}

      {error && (
        <div className="mx-3 mt-2 rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-3 py-2 text-xs text-[#F28B82]">
          {error}
        </div>
      )}

      {/* Sub-tab 1: Installed & Project Links */}
      {subTab === "installed" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5">
          <section>
            <h3 className="mb-2 text-xs font-bold text-[#E6E6E6]">
              현재 프로젝트 `.yyp` 연결 프리팹 (ForcedPrefabProjectReferences)
            </h3>
            {loadingStatus ? (
              <p className="text-xs text-[#888]">조회 중...</p>
            ) : !status?.projectLinks?.length ? (
              <div className="rounded-[4px] border border-[#343434] bg-[#222222] p-4 text-xs text-[#888]">
                연결된 프리팹 참조가 없습니다. “레지스트리 탐색”에서 공식/커뮤니티 프리팹을 설치해 연결할 수 있습니다.
              </div>
            ) : (
              <div className="space-y-1.5">
                {status.projectLinks.map((link) => (
                  <div key={link.name} className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[#383838] bg-[#222222] px-3 py-2 text-xs">
                    <span className={`h-2 w-2 rounded-full ${link.installed ? "bg-[#5CD68D]" : "bg-[#E86D6D]"}`} />
                    <span className="font-mono font-semibold text-white">{link.name}</span>
                    <span className="text-[11px] text-[#888]">{link.path}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] ${link.installed ? "bg-[#23392C] text-[#9DE0B8]" : "bg-[#3E2424] text-[#F28B82]"}`}>
                      {link.installed ? `설치됨 (${link.scope})` : "누락 (Missing Prefab)"}
                    </span>
                    <div className="ml-auto flex items-center gap-1.5">
                      {link.installed && link.hasAssets && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void openDuplicateInspector({ dirName: link.name, scope: link.scope })}
                          className="flex items-center gap-1 rounded border border-[#444] bg-[#2E2E2E] px-2 py-1 text-[11px] text-[#DCDCDC] hover:bg-[#3A3A3A]"
                        >
                          <Copy size={11} /> 에셋 복제
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void unlinkPrefab(link.name)}
                        className="flex items-center gap-1 rounded border border-[#5A3232] bg-[#362222] px-2 py-1 text-[11px] text-[#F2A6A6] hover:bg-[#492929]"
                      >
                        <Link2Off size={11} /> 연결 해제
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-[#E6E6E6]">
                로컬에 설치된 프리팹 캐시 ({allInstalled.length})
              </h3>
              {status?.directories && (
                <span className="truncate font-mono text-[10px] text-[#777]" title={status.directories.globalDir}>
                  전역 경로: {status.directories.globalDir}
                </span>
              )}
            </div>

            {allInstalled.length === 0 ? (
              <div className="rounded-[4px] border border-[#343434] bg-[#222222] p-4 text-xs text-[#888]">
                설치된 프리팹 캐시가 없습니다.
              </div>
            ) : (
              <div className="space-y-1.5">
                {allInstalled.map((item) => {
                  const isLinked = linkedSet.has(item.dirName.toLowerCase());
                  return (
                    <div key={`${item.scope}:${item.dirName}`} className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[#343434] bg-[#222222] px-3 py-2 text-xs">
                      <span className="rounded bg-[#2E2E2E] px-1.5 py-0.5 text-[10px] uppercase text-[#9E9E9E]">{item.scope}</span>
                      <span className="font-mono font-semibold text-[#E8E8E8]">{item.dirName}</span>
                      {item.description && <span className="truncate text-[11px] text-[#9E9E9E]">{item.description}</span>}
                      <div className="ml-auto flex items-center gap-1.5">
                        {item.hasAssets && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void openDuplicateInspector(item)}
                            className="flex items-center gap-1 rounded border border-[#444] bg-[#2E2E2E] px-2 py-1 text-[11px] text-[#DCDCDC] hover:bg-[#3A3A3A]"
                          >
                            <Copy size={11} /> 프로젝트로 복제
                          </button>
                        )}
                        {isLinked ? (
                          <span className="rounded bg-[#22362B] px-2 py-1 text-[10px] font-semibold text-[#83DFA7]">연결됨</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void linkPrefab(item)}
                            className="flex items-center gap-1 rounded border border-[#3CA86B] bg-[#2D8A56] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#36A364]"
                          >
                            <Link2 size={11} /> 프로젝트에 연결
                          </button>
                        )}
                        {item.scope !== "ide" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void uninstallPrefab(item)}
                            className="grid h-6 w-6 place-items-center rounded border border-[#5A3232] bg-[#362222] text-[#E6A0A0] hover:bg-[#492929]"
                            title="캐시에서 제거"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Sub-tab 2: Browse Remote Registry */}
      {subTab === "browse" && (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="flex min-h-0 flex-1 flex-col border-b border-[#363636] md:border-b-0 md:border-r">
            <form
              onSubmit={(e) => { e.preventDefault(); void loadCatalog(false); }}
              className="flex flex-wrap items-center gap-2 border-b border-[#343434] bg-[#222222] px-3 py-2"
            >
              <div className="relative flex-1 min-w-[160px]">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#777]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="패키지 검색 (예: sdf, filter, ui, io.gamemaker)..."
                  className="w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] py-1.5 pl-8 pr-2.5 text-xs text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
                />
              </div>
              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2 py-1.5 text-[11px] text-[#DCDCDC]"
              >
                <option value="">모든 활성 소스</option>
                {(status?.sources || []).filter((s) => s.enabled).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[#9E9E9E]">
                <input
                  type="checkbox"
                  checked={includeToolchains}
                  onChange={(e) => setIncludeToolchains(e.target.checked)}
                  className="accent-[#36A364]"
                />
                <span>툴체인 포함</span>
              </label>
              <button
                type="submit"
                disabled={loadingCatalog}
                className="rounded-[3px] border border-[#424242] bg-[#303030] px-2.5 py-1.5 text-[11px] text-white hover:bg-[#3A3A3A]"
              >
                검색
              </button>
            </form>

            {catalogErrors.length > 0 && (
              <div className="border-b border-[#6E5B2D] bg-[#302817] px-3 py-1.5 text-[11px] text-[#EED082]">
                {catalogErrors.map((e) => `${e.sourceName}: ${e.error}`).join(" · ")}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1.5">
              {loadingCatalog ? (
                <div className="grid h-40 place-items-center text-xs text-[#888]">
                  <div className="flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> 레지스트리 조회 중...</div>
                </div>
              ) : catalog.length === 0 ? (
                <p className="p-6 text-center text-xs text-[#777]">표시할 패키지가 없습니다. 검색어를 입력하거나 새로고침하세요.</p>
              ) : catalog.map((pkg) => {
                const active = selectedPkg?.name === pkg.name && selectedPkg?.sourceId === pkg.sourceId;
                return (
                  <button
                    key={`${pkg.sourceId}:${pkg.name}`}
                    type="button"
                    onClick={() => void selectCatalogPackage(pkg)}
                    className={`w-full rounded-[4px] border p-2.5 text-left transition ${
                      active ? "border-[#5CD68D] bg-[#23342A]" : "border-[#343434] bg-[#222222] hover:border-[#4A4A4A]"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-xs font-semibold text-white">{pkg.displayName}</span>
                      {pkg.version && (
                        <span className="shrink-0 rounded bg-[#2E2E2E] px-1.5 py-0.5 font-mono text-[10px] text-[#9DE0B8]">v{pkg.version}</span>
                      )}
                      <span className="ml-auto shrink-0 rounded bg-[#2A2A2A] px-1.5 py-0.5 text-[10px] text-[#9E9E9E]">{pkg.category}</span>
                    </div>
                    {pkg.displayName !== pkg.name && (
                      <div className="truncate font-mono text-[10px] text-[#888]">{pkg.name}</div>
                    )}
                    {pkg.description && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-[#B0B0B0]">{pkg.description}</p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right detail & install pane */}
          <div className="flex w-full shrink-0 flex-col bg-[#222222] p-4 md:w-[360px]">
            {loadingDetail ? (
              <div className="grid flex-1 place-items-center text-xs text-[#888]">
                <Loader2 size={16} className="animate-spin" />
              </div>
            ) : !detail ? (
              <div className="grid flex-1 place-items-center text-center text-xs text-[#777]">
                왼쪽 목록에서 패키지를 선택하면<br />버전·의존성 정보와 설치 옵션이 표시됩니다.
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="space-y-2 overflow-y-auto pr-1 flex-1 text-xs">
                  <div>
                    <h4 className="text-sm font-bold text-white">{detail.displayName}</h4>
                    <div className="font-mono text-[11px] text-[#888]">{detail.name}</div>
                  </div>
                  {detail.description && <p className="text-[11px] text-[#CCCCCC]">{detail.description}</p>}
                  <div className="flex flex-wrap gap-2 text-[10px] text-[#9E9E9E]">
                    <span>소스: {detail.sourceName}</span>
                    {detail.author && <span>작성자: {detail.author}</span>}
                    {detail.license && <span>라이선스: {detail.license}</span>}
                  </div>

                  <label className="block pt-2">
                    <span className="text-[11px] text-[#9E9E9E]">설치 버전</span>
                    <select
                      value={installVersion}
                      onChange={(e) => setInstallVersion(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2 py-1.5 font-mono text-xs text-white"
                    >
                      {(detail.versions || []).map((v) => (
                        <option key={v.version} value={v.version}>
                          {v.version}{v.version === detail.latestVersion ? " (latest)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="text-[11px] text-[#9E9E9E]">설치 스코프</span>
                    <select
                      value={installScope}
                      onChange={(e) => setInstallScope(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2 py-1.5 text-xs text-white"
                    >
                      <option value="global">전역 캐시 (gm-cli / Igor 기본 호환)</option>
                      <option value="project">프로젝트 로컬 (project/prefabs/)</option>
                    </select>
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11px] text-[#DCDCDC]">
                    <input
                      type="checkbox"
                      checked={linkAfterInstall}
                      onChange={(e) => setLinkAfterInstall(e.target.checked)}
                      className="accent-[#36A364]"
                    />
                    <span>설치 후 `.yyp` ForcedPrefabProjectReferences에 자동 연결</span>
                  </label>

                  {(() => {
                    const selectedVerObj = detail.versions?.find((v) => v.version === installVersion);
                    const deps = Object.entries(selectedVerObj?.dependencies || {});
                    if (!deps.length) return null;
                    return (
                      <div className="rounded border border-[#343434] bg-[#1B1B1B] p-2.5 text-[11px]">
                        <div className="mb-1 font-semibold text-[#B8B8B8]">의존성 ({deps.length})</div>
                        {deps.map(([k, v]) => (
                          <div key={k} className="flex justify-between font-mono text-[10px] text-[#9E9E9E]">
                            <span>{k}</span>
                            <span>{v}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}

                  {detail.readme && (
                    <div className="rounded border border-[#343434] bg-[#181818] p-2.5">
                      <div className="mb-1 text-[10px] font-bold uppercase text-[#888]">README</div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-4 text-[#B8B8B8]">
                        {detail.readme}
                      </pre>
                    </div>
                  )}
                </div>

                <div className="mt-3 border-t border-[#363636] pt-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void installSelected()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] py-2 text-xs font-bold text-white hover:bg-[#36A364] disabled:opacity-50"
                  >
                    {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    <span>설치{linkAfterInstall ? " 및 프로젝트 연결" : ""}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Sub-tab 3: Sources */}
      {subTab === "sources" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-2">
            {(status?.sources || []).map((src) => (
              <div key={src.id} className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[#363636] bg-[#222222] px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={src.enabled}
                  disabled={busy}
                  onChange={() => void toggleSource(src)}
                  className="accent-[#36A364]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-white">{src.name}</span>
                    <span className="rounded bg-[#2E2E2E] px-1.5 py-0.5 text-[10px] text-[#9E9E9E]">{src.type}</span>
                    {src.builtin && <span className="rounded bg-[#23382C] px-1.5 py-0.5 text-[10px] text-[#9DE0B8]">기본</span>}
                  </div>
                  <div className="truncate font-mono text-[11px] text-[#888]">{src.url}</div>
                </div>
                {!src.builtin && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void deleteSource(src)}
                    className="grid h-7 w-7 place-items-center rounded border border-[#5A3232] bg-[#362222] text-[#E6A0A0] hover:bg-[#492929]"
                    title="소스 삭제"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={addSource} className="rounded-[4px] border border-[#383838] bg-[#222222] p-4 space-y-3 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-[#E6E6E6]">
              <Plus size={14} className="text-[#5CD68D]" />
              <span>커스텀 패키지 소스 추가</span>
            </div>
            <div className="grid gap-2 md:grid-cols-3">
              <input
                type="text"
                required
                value={newSourceName}
                onChange={(e) => setNewSourceName(e.target.value)}
                placeholder="소스 이름 (예: Community Hub)"
                className="rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 text-xs text-white"
              />
              <select
                value={newSourceType}
                onChange={(e) => setNewSourceType(e.target.value)}
                className="rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 text-xs text-white"
              >
                <option value="registry">HTTP/HTTPS 레지스트리 (npm/Verdaccio)</option>
                <option value="local-dir">로컬 디렉터리 (.tgz / .yymps 폴더)</option>
              </select>
              <input
                type="text"
                required
                value={newSourceUrl}
                onChange={(e) => setNewSourceUrl(e.target.value)}
                placeholder={newSourceType === "registry" ? "https://registry.example.com" : "C:\\path\\to\\packages"}
                className="rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 font-mono text-xs text-white"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#36A364] disabled:opacity-50"
            >
              소스 추가
            </button>
          </form>
        </div>
      )}

      {/* Inline Duplicate-into-Project overlay */}
      {dupTarget && (
        <div
          className="fixed inset-0 z-[70] grid place-items-center bg-black/70 p-4"
          onClick={() => setDupTarget(null)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-xl flex-col rounded-[4px] border border-[#464646] bg-[#242424] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#383838] px-4 py-3 text-xs font-bold text-white">
              <span>프리팹 에셋 프로젝트로 복제 · {dupTarget.dirName}</span>
              <select
                value={dupConflictPolicy}
                onChange={(e) => setDupConflictPolicy(e.target.value)}
                className="rounded border border-[#4A4A4A] bg-[#1B1B1B] px-2 py-1 text-[11px] font-normal text-[#DCDCDC]"
              >
                <option value="skip">충돌 시 건너뛰기</option>
                <option value="rename">충돌 시 이름 변경</option>
                <option value="overwrite">충돌 시 덮어쓰기</option>
              </select>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-1">
              {(dupTarget.inspection?.resources || []).length === 0 ? (
                <p className="p-4 text-center text-xs text-[#888]">복제 가능한 GameMaker 에셋이 없습니다.</p>
              ) : dupTarget.inspection.resources.map((r) => (
                <label key={r.key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-[#2E2E2E]">
                  <input
                    type="checkbox"
                    checked={dupChecked.has(r.key)}
                    onChange={() => setDupChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(r.key)) next.delete(r.key);
                      else next.add(r.key);
                      return next;
                    })}
                    className="accent-[#36A364]"
                  />
                  <span className="rounded bg-[#303030] px-1.5 py-0.5 text-[10px] text-[#9E9E9E]">{r.category}</span>
                  <span className="font-mono text-[11px] text-[#E6E6E6]">{r.name}</span>
                  {r.conflict && <span className="ml-auto text-[10px] text-[#F5D37E]">충돌</span>}
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#383838] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setDupTarget(null)}
                className="rounded-[3px] border border-[#464646] bg-[#303030] px-3 py-1.5 text-xs text-[#CCCCCC]"
              >
                취소
              </button>
              <button
                type="button"
                disabled={busy || !dupChecked.size}
                onClick={() => void executeDuplicateIntoProject()}
                className="rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#36A364] disabled:opacity-50"
              >
                선택 에셋 {dupChecked.size}개 프로젝트로 복제
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
