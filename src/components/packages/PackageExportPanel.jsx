import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Download,
  FolderArchive,
  GitBranch,
  Loader2,
  PackagePlus,
  Search,
  Square
} from "lucide-react";

const CATEGORY_LABELS = {
  sprites: "Sprites",
  tilesets: "Tile Sets",
  sounds: "Sounds",
  fonts: "Fonts",
  animcurves: "Anim Curves",
  paths: "Paths",
  particles: "Particles",
  sequences: "Sequences",
  shaders: "Shaders",
  scripts: "Scripts",
  timelines: "Timelines",
  objects: "Objects",
  rooms: "Rooms",
  extensions: "Extensions",
  notes: "Notes"
};

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function slugifyId(name) {
  const slug = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return slug ? `com.gma.${slug}` : "com.gma.custom_package";
}

export default function PackageExportPanel({ onVaultUpdated, onNotify }) {
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [projectName, setProjectName] = useState("");
  const [ideVersion, setIdeVersion] = useState("");
  const [resources, setResources] = useState([]);
  const [includedFiles, setIncludedFiles] = useState([]);

  const [query, setQuery] = useState("");
  const [selectedResources, setSelectedResources] = useState(() => new Set());
  const [selectedIncluded, setSelectedIncluded] = useState(() => new Set());
  const [collapsed, setCollapsed] = useState({});

  const [displayName, setDisplayName] = useState("");
  const [packageId, setPackageId] = useState("");
  const [packageIdTouched, setPackageIdTouched] = useState(false);
  const [version, setVersion] = useState("1.0.0");
  const [publisher, setPublisher] = useState("");
  const [description, setDescription] = useState("");
  const [saveToVault, setSaveToVault] = useState(true);

  const loadExportables = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/local/packages/exportables", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "프로젝트 에셋을 불러올 수 없습니다.");
      setProjectName(data.projectName || "");
      setIdeVersion(data.ideVersion || "");
      setResources(Array.isArray(data.resources) ? data.resources : []);
      setIncludedFiles(Array.isArray(data.includedFiles) ? data.includedFiles : []);
      setDisplayName((prev) => prev || `${data.projectName || "My"}_Package`);
      setPackageId((prev) => prev || slugifyId(`${data.projectName || "my"}_package`));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadExportables();
  }, [loadExportables]);

  const resourceByKey = useMemo(() => {
    const map = new Map();
    for (const r of resources) map.set(r.key, r);
    return map;
  }, [resources]);

  const filteredResources = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return resources;
    return resources.filter((r) =>
      r.name.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q) ||
      r.parentFolder.toLowerCase().includes(q)
    );
  }, [resources, query]);

  const filteredIncluded = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return includedFiles;
    return includedFiles.filter((f) => f.relPath.toLowerCase().includes(q));
  }, [includedFiles, query]);

  const groupedResources = useMemo(() => {
    const groups = new Map();
    for (const r of filteredResources) {
      if (!groups.has(r.category)) groups.set(r.category, []);
      groups.get(r.category).push(r);
    }
    return [...groups.entries()];
  }, [filteredResources]);

  const missingDeps = useMemo(() => {
    const missing = new Set();
    const queue = [...selectedResources];
    const visited = new Set(queue);
    while (queue.length) {
      const key = queue.shift();
      const item = resourceByKey.get(key);
      if (!item) continue;
      for (const dep of item.deps || []) {
        if (!resourceByKey.has(dep)) continue;
        if (!selectedResources.has(dep)) missing.add(dep);
        if (!visited.has(dep)) {
          visited.add(dep);
          queue.push(dep);
        }
      }
    }
    return [...missing];
  }, [selectedResources, resourceByKey]);

  const selectedStats = useMemo(() => {
    let bytes = 0;
    for (const key of selectedResources) {
      bytes += resourceByKey.get(key)?.sizeBytes || 0;
    }
    for (const inc of includedFiles) {
      if (selectedIncluded.has(inc.key)) bytes += inc.sizeBytes || 0;
    }
    return {
      count: selectedResources.size + selectedIncluded.size,
      resCount: selectedResources.size,
      incCount: selectedIncluded.size,
      bytes
    };
  }, [selectedResources, selectedIncluded, resourceByKey, includedFiles]);

  function toggleResource(key) {
    setSelectedResources((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleCategory(items) {
    const allSelected = items.every((r) => selectedResources.has(r.key));
    setSelectedResources((prev) => {
      const next = new Set(prev);
      for (const r of items) {
        if (allSelected) next.delete(r.key);
        else next.add(r.key);
      }
      return next;
    });
  }

  function toggleIncluded(key) {
    setSelectedIncluded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function addAllDependencies() {
    if (!missingDeps.length) return;
    setSelectedResources((prev) => {
      const next = new Set(prev);
      for (const dep of missingDeps) next.add(dep);
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedResources((prev) => {
      const next = new Set(prev);
      for (const r of filteredResources) next.add(r.key);
      return next;
    });
    setSelectedIncluded((prev) => {
      const next = new Set(prev);
      for (const f of filteredIncluded) next.add(f.key);
      return next;
    });
  }

  function clearSelection() {
    setSelectedResources(new Set());
    setSelectedIncluded(new Set());
  }

  async function runExport(download) {
    if (!selectedStats.count) {
      setError("추출할 에셋 또는 포함 파일을 1개 이상 선택하세요.");
      return;
    }
    setExporting(true);
    setError("");
    try {
      const body = {
        resources: [...selectedResources],
        includedFiles: [...selectedIncluded],
        metadata: {
          display_name: displayName.trim(),
          package_id: packageId.trim() || slugifyId(displayName),
          version: version.trim() || "1.0.0",
          publisher: publisher.trim(),
          description: description.trim(),
          ide_version: ideVersion
        },
        saveToVault: download ? saveToVault : true,
        download
      };

      const res = await fetch("/local/packages/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `패키지 생성 실패 (${res.status})`);
      }

      if (download) {
        const blob = await res.blob();
        const headerName = res.headers.get("X-GMA-Package-Filename");
        const fileName = headerName ? decodeURIComponent(headerName) : `${body.metadata.package_id}-${body.metadata.version}.yymps`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        if (saveToVault) onVaultUpdated?.();
        onNotify?.(`패키지 "${fileName}" 생성 완료${saveToVault ? " (로컬 보관함에도 저장됨)" : ""}`);
      } else {
        const data = await res.json();
        onVaultUpdated?.();
        onNotify?.(`로컬 보관함에 "${data.fileName}" 저장 완료 (에셋 ${data.resourceCount}개, 포함 파일 ${data.includedFileCount}개)`);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  }

  if (loading) {
    return (
      <div className="grid h-full place-items-center text-xs text-[#9E9E9E]">
        <div className="flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> 프로젝트 에셋을 스캔하는 중...</div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* Left: Asset selector */}
      <div className="flex min-h-0 flex-1 flex-col border-b border-[#383838] md:border-b-0 md:border-r">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#383838] bg-[#242424] px-3 py-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#777]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="추출할 에셋 검색 (이름, 종류, 폴더)..."
              className="w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] py-1.5 pl-8 pr-2.5 text-xs text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={selectAllVisible}
            className="rounded-[3px] border border-[#424242] bg-[#303030] px-2.5 py-1.5 text-[11px] text-[#DCDCDC] hover:bg-[#3A3A3A]"
          >
            전체 선택
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="rounded-[3px] border border-[#424242] bg-[#303030] px-2.5 py-1.5 text-[11px] text-[#B0B0B0] hover:bg-[#3A3A3A]"
          >
            선택 해제
          </button>
        </div>

        {missingDeps.length > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-[#4E4226] bg-[#322B1A] px-3 py-2 text-[11px] text-[#F1D58B]">
            <div className="flex items-center gap-1.5">
              <GitBranch size={13} className="shrink-0" />
              <span>선택한 에셋이 참조하는 연관 에셋 <strong>{missingDeps.length}개</strong>가 아직 미선택 상태입니다.</span>
            </div>
            <button
              type="button"
              onClick={addAllDependencies}
              className="shrink-0 rounded-[3px] border border-[#7E6A36] bg-[#4A3E20] px-2 py-1 text-[11px] font-semibold text-[#FCE5A6] hover:bg-[#5B4C27]"
            >
              연관 에셋 함께 선택
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2">
          {groupedResources.map(([category, items]) => {
            const isCollapsed = Boolean(collapsed[category]);
            const selectedInCat = items.filter((r) => selectedResources.has(r.key)).length;
            const allSelected = selectedInCat === items.length && items.length > 0;
            return (
              <div key={category} className="rounded-[4px] border border-[#363636] bg-[#222222]">
                <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setCollapsed((c) => ({ ...c, [category]: !c[category] }))}
                    className="text-[#9E9E9E] hover:text-white"
                  >
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleCategory(items)}
                    className="flex items-center gap-1.5 font-semibold text-[#E2E2E2] hover:text-[#5CD68D]"
                  >
                    {allSelected ? <CheckSquare size={14} className="text-[#5CD68D]" /> : <Square size={14} className="text-[#777]" />}
                    <span>{CATEGORY_LABELS[category] || category}</span>
                  </button>
                  <span className="ml-auto text-[11px] text-[#888]">
                    {selectedInCat > 0 ? <span className="text-[#5CD68D]">{selectedInCat} / </span> : null}
                    {items.length}
                  </span>
                </div>
                {!isCollapsed && (
                  <div className="border-t border-[#2E2E2E] divide-y divide-[#2B2B2B]">
                    {items.map((r) => {
                      const checked = selectedResources.has(r.key);
                      return (
                        <label
                          key={r.key}
                          className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-[#2C2C2C] ${checked ? "bg-[#233329]/60 text-white" : "text-[#CCCCCC]"}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleResource(r.key)}
                            className="accent-[#36A364]"
                          />
                          <span className="truncate font-mono text-[11px]">{r.name}</span>
                          {r.deps.length > 0 && (
                            <span className="rounded bg-[#2F2F2F] px-1.5 py-0.5 text-[10px] text-[#9E9E9E]" title={`참조: ${r.deps.join(", ")}`}>
                              참조 {r.deps.length}
                            </span>
                          )}
                          <span className="ml-auto shrink-0 text-[10px] text-[#777]">{formatBytes(r.sizeBytes)}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {filteredIncluded.length > 0 && (
            <div className="rounded-[4px] border border-[#363636] bg-[#222222]">
              <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs font-semibold text-[#E2E2E2]">
                <FolderArchive size={14} className="text-[#5CD68D]" />
                <span>Included Files (datafiles)</span>
                <span className="ml-auto text-[11px] text-[#888]">{filteredIncluded.length}</span>
              </div>
              <div className="border-t border-[#2E2E2E] divide-y divide-[#2B2B2B]">
                {filteredIncluded.map((f) => {
                  const checked = selectedIncluded.has(f.key);
                  return (
                    <label
                      key={f.key}
                      className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-[#2C2C2C] ${checked ? "bg-[#233329]/60 text-white" : "text-[#CCCCCC]"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleIncluded(f.key)}
                        className="accent-[#36A364]"
                      />
                      <span className="truncate font-mono text-[11px]">{f.relPath}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-[#777]">{formatBytes(f.sizeBytes)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {groupedResources.length === 0 && filteredIncluded.length === 0 && (
            <p className="p-6 text-center text-xs text-[#777]">일치하는 에셋이 없습니다.</p>
          )}
        </div>
      </div>

      {/* Right: Metadata & export actions */}
      <div className="flex w-full shrink-0 flex-col bg-[#222222] p-4 md:w-[340px]">
        <div className="mb-3 flex items-center gap-2 text-xs font-bold text-[#E6E6E6]">
          <PackagePlus size={15} className="text-[#5CD68D]" />
          <span>패키지 정보 (.yymps)</span>
        </div>

        <div className="space-y-3 overflow-y-auto pr-1 text-xs flex-1">
          <label className="block">
            <span className="text-[11px] text-[#9E9E9E]">표시 이름 (Display Name) *</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (!packageIdTouched) setPackageId(slugifyId(e.target.value));
              }}
              placeholder="예: My Platformer Kit"
              className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 text-xs text-[#E6E6E6] focus:border-[#5CD68D] focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="text-[11px] text-[#9E9E9E]">Package ID *</span>
            <input
              type="text"
              value={packageId}
              onChange={(e) => {
                setPackageIdTouched(true);
                setPackageId(e.target.value);
              }}
              placeholder="com.author.mypackage"
              className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 font-mono text-xs text-[#E6E6E6] focus:border-[#5CD68D] focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[11px] text-[#9E9E9E]">버전 (SemVer) *</span>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
                className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 font-mono text-xs text-[#E6E6E6] focus:border-[#5CD68D] focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-[#9E9E9E]">작성자 (선택)</span>
              <input
                type="text"
                value={publisher}
                onChange={(e) => setPublisher(e.target.value)}
                placeholder="Studio / Name"
                className="mt-1 w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 text-xs text-[#E6E6E6] focus:border-[#5CD68D] focus:outline-none"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-[11px] text-[#9E9E9E]">설명 (선택)</span>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="이 패키지에 포함된 에셋과 사용법을 적어두세요."
              className="mt-1 w-full resize-none rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2.5 py-1.5 text-xs text-[#E6E6E6] focus:border-[#5CD68D] focus:outline-none"
            />
          </label>

          <div className="rounded-[4px] border border-[#363636] bg-[#1B1B1B] p-2.5 text-[11px] text-[#B0B0B0] space-y-1">
            <div className="flex justify-between">
              <span>원본 프로젝트</span>
              <span className="font-mono text-[#DCDCDC]">{projectName}</span>
            </div>
            <div className="flex justify-between">
              <span>IDE 호환 버전</span>
              <span className="font-mono text-[#DCDCDC]">{ideVersion || "2024.13.1.193"}</span>
            </div>
            <div className="flex justify-between">
              <span>선택된 에셋</span>
              <span className="font-semibold text-[#5CD68D]">{selectedStats.resCount}개</span>
            </div>
            <div className="flex justify-between">
              <span>선택된 포함 파일</span>
              <span className="font-semibold text-[#5CD68D]">{selectedStats.incCount}개</span>
            </div>
            <div className="flex justify-between">
              <span>예상 원본 크기</span>
              <span className="font-mono text-[#DCDCDC]">{formatBytes(selectedStats.bytes)}</span>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#DCDCDC]">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
              className="accent-[#36A364]"
            />
            <span>로컬 패키지 보관함에도 함께 저장 (다른 프로젝트에서 즉시 재사용)</span>
          </label>

          {error && (
            <div className="rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-2.5 py-2 text-[11px] text-[#F28B82]">
              {error}
            </div>
          )}
        </div>

        <div className="mt-3 space-y-2 border-t border-[#363636] pt-3">
          <button
            type="button"
            disabled={exporting || !selectedStats.count}
            onClick={() => void runExport(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 py-2 text-xs font-bold text-white hover:bg-[#36A364] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            <span>.yymps 패키지 추출 및 다운로드</span>
          </button>
          <button
            type="button"
            disabled={exporting || !selectedStats.count}
            onClick={() => void runExport(false)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[#464646] bg-[#303030] px-3 py-1.5 text-xs text-[#DCDCDC] hover:bg-[#3A3A3A] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FolderArchive size={13} />
            <span>로컬 보관함에만 저장</span>
          </button>
        </div>
      </div>
    </div>
  );
}
