import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FolderInput,
  Loader2,
  Package,
  RefreshCw,
  Trash2,
  Upload
} from "lucide-react";

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function PackageImportVaultPanel({ vaultRevision, onProjectMutated, onNotify }) {
  const [vaultItems, setVaultItems] = useState([]);
  const [loadingVault, setLoadingVault] = useState(true);
  const [selectedVaultIds, setSelectedVaultIds] = useState(() => new Set());
  const [batchConflictPolicy, setBatchConflictPolicy] = useState("skip");
  const [batchFolderPrefix, setBatchFolderPrefix] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragActive, setDragActive] = useState(false);

  // Active inspection state: either from uploaded File or a vault item
  const [inspectTarget, setInspectTarget] = useState(null); // { mode: 'file'|'vault', file?: File, vaultId?: string, inspection }
  const [checkedResources, setCheckedResources] = useState(() => new Set());
  const [checkedIncluded, setCheckedIncluded] = useState(() => new Set());
  const [conflictPolicy, setConflictPolicy] = useState("skip");
  const [itemPolicies, setItemPolicies] = useState({});
  const [remapMissingGroups, setRemapMissingGroups] = useState(true);
  const [targetFolderPrefix, setTargetFolderPrefix] = useState("");
  const [saveUploadToVault, setSaveUploadToVault] = useState(true);
  const [lastResult, setLastResult] = useState(null);

  const fileInputRef = useRef(null);
  const vaultUploadRef = useRef(null);

  const loadVault = useCallback(async () => {
    setLoadingVault(true);
    try {
      const res = await fetch("/local/packages/vault", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "보관함 목록 조회 실패");
      setVaultItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingVault(false);
    }
  }, []);

  useEffect(() => {
    void loadVault();
  }, [loadVault, vaultRevision]);

  function openInspection(target) {
    const { inspection } = target;
    setInspectTarget(target);
    setCheckedResources(new Set((inspection.resources || []).filter((r) => r.valid).map((r) => r.key)));
    setCheckedIncluded(new Set((inspection.includedFiles || []).map((f) => f.key)));
    setItemPolicies({});
    setLastResult(null);
    setError("");
  }

  async function inspectUploadedFile(file) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/local/packages/inspect", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "패키지 검사에 실패했습니다.");
      openInspection({ mode: "file", file, inspection: data.inspection });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function addFilesToVault(fileList) {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      for (const file of files) form.append("files", file);
      const res = await fetch("/local/packages/vault", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "보관함 추가 실패");
      setVaultItems(Array.isArray(data.items) ? data.items : []);
      onNotify?.(`로컬 보관함에 패키지 ${files.length}개를 추가했습니다.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function inspectVaultItem(id) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/vault/${encodeURIComponent(id)}/inspect`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "보관함 패키지 검사 실패");
      openInspection({ mode: "vault", vaultId: id, inspection: data.inspection });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteVaultItem(id, name) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/local/packages/vault/${encodeURIComponent(id)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "보관함 삭제 실패");
      setVaultItems(Array.isArray(data.items) ? data.items : []);
      setSelectedVaultIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (inspectTarget?.vaultId === id) setInspectTarget(null);
      onNotify?.(`보관함에서 "${name}" 삭제됨`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function applyInspectedPackage() {
    if (!inspectTarget) return;
    if (!checkedResources.size && !checkedIncluded.size) {
      setError("프로젝트에 적용할 에셋을 1개 이상 선택하세요.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      let res;
      if (inspectTarget.mode === "file") {
        const form = new FormData();
        form.append("file", inspectTarget.file);
        form.append("selectedResources", JSON.stringify([...checkedResources]));
        form.append("selectedIncludedFiles", JSON.stringify([...checkedIncluded]));
        form.append("conflictPolicy", conflictPolicy);
        form.append("itemPolicies", JSON.stringify(itemPolicies));
        form.append("remapMissingGroups", String(remapMissingGroups));
        form.append("targetFolderPrefix", targetFolderPrefix);
        form.append("saveToVault", String(saveUploadToVault));
        res = await fetch("/local/packages/import", { method: "POST", body: form });
      } else {
        res = await fetch(`/local/packages/vault/${encodeURIComponent(inspectTarget.vaultId)}/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            selectedResources: [...checkedResources],
            selectedIncludedFiles: [...checkedIncluded],
            conflictPolicy,
            itemPolicies,
            remapMissingGroups,
            targetFolderPrefix
          })
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "패키지 적용 실패");
      setLastResult(data);
      if (saveUploadToVault && inspectTarget.mode === "file") void loadVault();
      if (data.changedFiles > 0) {
        const changedPaths = [
          ...(data.imported || []).map((k) => `${k}/`),
          ...(data.overwritten || []).map((k) => `${k}/`),
          ...(data.renamed || []).map((r) => `${r.to}/`),
          ...(data.includedFiles || [])
        ];
        onProjectMutated?.(changedPaths);
      }
      const totalAdded = (data.imported?.length || 0) + (data.overwritten?.length || 0) + (data.renamed?.length || 0) + (data.includedFiles?.length || 0);
      onNotify?.(`"${data.metadata?.display_name || "패키지"}" 적용 완료 (반영 ${totalAdded}건, 건너뜀 ${data.skipped?.length || 0}건)`);
      // Refresh inspection conflict status against updated project
      if (inspectTarget.mode === "vault") {
        const reRes = await fetch(`/local/packages/vault/${encodeURIComponent(inspectTarget.vaultId)}/inspect`, { cache: "no-store" });
        if (reRes.ok) {
          const reData = await reRes.json();
          setInspectTarget((prev) => prev ? { ...prev, inspection: reData.inspection } : prev);
        }
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function applySelectedVaultBatch() {
    const ids = [...selectedVaultIds];
    if (!ids.length) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/local/packages/vault/batch-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids,
          conflictPolicy: batchConflictPolicy,
          remapMissingGroups: true,
          targetFolderPrefix: batchFolderPrefix
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "일괄 적용 실패");
      if (data.totalChanged > 0) {
        const changedPaths = (data.results || []).flatMap((r) => [
          ...(r.imported || []).map((k) => `${k}/`),
          ...(r.overwritten || []).map((k) => `${k}/`),
          ...(r.renamed || []).map((rn) => `${rn.to}/`),
          ...(r.includedFiles || [])
        ]);
        onProjectMutated?.(changedPaths);
      }
      const summary = (data.results || []).map((r) => {
        const applied = (r.imported?.length || 0) + (r.overwritten?.length || 0) + (r.renamed?.length || 0) + (r.includedFiles?.length || 0);
        return `${r.displayName}: ${applied}건`;
      }).join(" · ");
      onNotify?.(`패키지 ${ids.length}개 일괄 적용 완료 (${summary})`);
      setSelectedVaultIds(new Set());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function handleDrop(e) {
    e.preventDefault();
    setDragActive(false);
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    if (files.length === 1) void inspectUploadedFile(files[0]);
    else void addFilesToVault(files);
  }

  const inspection = inspectTarget?.inspection || null;
  const groupedInspection = useMemo(() => {
    if (!inspection) return [];
    const map = new Map();
    for (const r of inspection.resources || []) {
      if (!map.has(r.category)) map.set(r.category, []);
      map.get(r.category).push(r);
    }
    return [...map.entries()];
  }, [inspection]);

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* Left: Dropzone + Local Vault */}
      <div className="flex min-h-0 w-full shrink-0 flex-col border-b border-[#383838] bg-[#222222] md:w-[360px] md:border-b-0 md:border-r">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`m-3 rounded-[4px] border border-dashed p-3 text-center transition ${
            dragActive ? "border-[#5CD68D] bg-[#1F3428]" : "border-[#4A4A4A] bg-[#1B1B1B]"
          }`}
        >
          <Upload size={18} className="mx-auto mb-1 text-[#5CD68D]" />
          <p className="text-xs font-semibold text-[#E2E2E2]">.yymps / .tgz 파일 드롭 또는 선택</p>
          <p className="mt-0.5 text-[10px] text-[#888]">1개 드롭 시 에셋 미리보기 · 여러 개 드롭 시 보관함 일괄 등록</p>
          <div className="mt-2.5 flex justify-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#36A364] disabled:opacity-50"
            >
              파일 열기 (검사/적용)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => vaultUploadRef.current?.click()}
              className="rounded-[3px] border border-[#4A4A4A] bg-[#2F2F2F] px-2.5 py-1 text-[11px] text-[#DCDCDC] hover:bg-[#3A3A3A] disabled:opacity-50"
            >
              보관함에 추가
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".yymps,.zip,.tgz,.tar.gz"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void inspectUploadedFile(f);
            }}
          />
          <input
            ref={vaultUploadRef}
            type="file"
            multiple
            accept=".yymps,.zip,.tgz,.tar.gz"
            className="hidden"
            onChange={(e) => {
              const list = e.target.files;
              if (list?.length) void addFilesToVault(list);
              e.target.value = "";
            }}
          />
        </div>

        <div className="flex items-center justify-between border-y border-[#363636] bg-[#252525] px-3 py-1.5 text-[11px] font-bold text-[#CCCCCC]">
          <span>로컬 패키지 보관함 ({vaultItems.length})</span>
          <button type="button" onClick={() => void loadVault()} className="text-[#9E9E9E] hover:text-white" title="새로고침">
            <RefreshCw size={12} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1.5">
          {loadingVault ? (
            <div className="p-4 text-center text-xs text-[#888]">불러오는 중...</div>
          ) : vaultItems.length === 0 ? (
            <div className="p-6 text-center text-[11px] text-[#777]">
              보관함이 비어 있습니다.<br />
              “패키지 만들기”에서 저장하거나 `.yymps` 파일을 추가해 여러 프로젝트에서 재사용하세요.
            </div>
          ) : vaultItems.map((item) => {
            const checked = selectedVaultIds.has(item.id);
            const active = inspectTarget?.vaultId === item.id;
            return (
              <div
                key={item.id}
                className={`rounded-[4px] border p-2 text-xs transition ${
                  active ? "border-[#5CD68D] bg-[#24342B]" : "border-[#363636] bg-[#1D1D1D] hover:border-[#4A4A4A]"
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setSelectedVaultIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })}
                    className="mt-0.5 accent-[#36A364]"
                    title="일괄 적용 대상에 포함"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-semibold text-[#E8E8E8]">{item.displayName}</span>
                      <span className="shrink-0 rounded bg-[#2E2E2E] px-1.5 py-0.5 font-mono text-[10px] text-[#9DE0B8]">v{item.version}</span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-[#888]">{item.packageId}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[#9E9E9E]">
                      <span>에셋 {item.resourceCount}</span>
                      {item.includedFileCount > 0 && <span>파일 {item.includedFileCount}</span>}
                      <span>{formatBytes(item.sizeBytes)}</span>
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void inspectVaultItem(item.id)}
                    className="flex-1 rounded-[3px] border border-[#424242] bg-[#2D2D2D] px-2 py-1 text-[11px] text-[#E0E0E0] hover:bg-[#3A3A3A]"
                  >
                    열기 · 선택 적용
                  </button>
                  <a
                    href={`/local/packages/vault/${encodeURIComponent(item.id)}/download`}
                    className="grid h-6 w-6 place-items-center rounded-[3px] border border-[#424242] bg-[#2D2D2D] text-[#B0B0B0] hover:bg-[#3A3A3A] hover:text-white"
                    title=".yymps 다운로드"
                  >
                    <Download size={12} />
                  </a>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void deleteVaultItem(item.id, item.displayName)}
                    className="grid h-6 w-6 place-items-center rounded-[3px] border border-[#5A3232] bg-[#362222] text-[#E6A0A0] hover:bg-[#4A2828]"
                    title="보관함에서 삭제"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Batch multi-package apply bar */}
        {selectedVaultIds.size > 0 && (
          <div className="border-t border-[#383838] bg-[#252A27] p-2.5 space-y-2 text-[11px]">
            <div className="flex items-center justify-between font-semibold text-[#9DE0B8]">
              <span>선택한 패키지 {selectedVaultIds.size}개 일괄 적용</span>
              <select
                value={batchConflictPolicy}
                onChange={(e) => setBatchConflictPolicy(e.target.value)}
                className="rounded border border-[#4A4A4A] bg-[#1B1B1B] px-1.5 py-0.5 text-[11px] text-[#DCDCDC]"
              >
                <option value="skip">충돌 시 건너뛰기</option>
                <option value="rename">충돌 시 이름 변경</option>
                <option value="overwrite">충돌 시 덮어쓰기</option>
              </select>
            </div>
            <input
              type="text"
              value={batchFolderPrefix}
              onChange={(e) => setBatchFolderPrefix(e.target.value)}
              placeholder="대상 폴더 접두어 (선택, 예: Packages)"
              className="w-full rounded-[3px] border border-[#424242] bg-[#1B1B1B] px-2 py-1 text-[11px] text-[#DCDCDC]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void applySelectedVaultBatch()}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] py-1.5 text-xs font-bold text-white hover:bg-[#36A364] disabled:opacity-50"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <FolderInput size={13} />}
              <span>{selectedVaultIds.size}개 패키지 프로젝트에 모두 적용</span>
            </button>
          </div>
        )}
      </div>

      {/* Right: Detailed package inspector & cherry-pick importer */}
      <div className="flex min-h-0 flex-1 flex-col bg-[#1B1B1B]">
        {error && (
          <div className="mx-3 mt-3 rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-3 py-2 text-xs text-[#F28B82]">
            {error}
          </div>
        )}

        {!inspection ? (
          <div className="grid flex-1 place-items-center p-6 text-center text-xs text-[#7E7E7E]">
            <div className="max-w-sm space-y-2">
              <FileArchive size={30} className="mx-auto text-[#555]" />
              <p className="font-semibold text-[#B8B8B8]">적용할 패키지를 선택하세요</p>
              <p className="text-[11px] leading-5">
                왼쪽에서 `.yymps` 파일을 드래그/열기하거나 로컬 보관함 패키지를 클릭하면
                포함된 에셋과 이름 충돌 여부를 확인하고 원하는 항목만 골라 프로젝트에 병합할 수 있습니다.
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Package header */}
            <div className="border-b border-[#363636] bg-[#242424] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Package size={16} className="text-[#5CD68D]" />
                <h3 className="text-sm font-bold text-white">{inspection.metadata.display_name}</h3>
                <span className="rounded bg-[#333] px-1.5 py-0.5 font-mono text-[10px] text-[#9DE0B8]">v{inspection.metadata.version}</span>
                {inspection.metadata.ide_version && (
                  <span className="rounded bg-[#2C2C2C] px-1.5 py-0.5 font-mono text-[10px] text-[#9E9E9E]">IDE {inspection.metadata.ide_version}</span>
                )}
                {inspection.conflictCount > 0 && (
                  <span className="ml-auto flex items-center gap-1 rounded border border-[#7E6A36] bg-[#3A301A] px-2 py-0.5 text-[11px] text-[#F5D37E]">
                    <AlertTriangle size={12} /> 이름 충돌 {inspection.conflictCount}건
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-[#9E9E9E]">
                <span className="font-mono">{inspection.metadata.package_id}</span>
                {inspection.metadata.publisher && <span>작성자: {inspection.metadata.publisher}</span>}
                <span>에셋 {inspection.resources.length}개 · 포함 파일 {inspection.includedFiles.length}개</span>
              </div>
              {inspection.metadata.description && (
                <p className="mt-1.5 text-[11px] text-[#C8C8C8]">{inspection.metadata.description}</p>
              )}
              {inspection.warnings?.length > 0 && (
                <div className="mt-2 rounded border border-[#6E5B2D] bg-[#302817] px-2.5 py-1.5 text-[11px] text-[#EED082]">
                  {inspection.warnings.join(" · ")}
                </div>
              )}
            </div>

            {/* Import options bar */}
            <div className="flex flex-wrap items-center gap-3 border-b border-[#323232] bg-[#202020] px-4 py-2 text-[11px]">
              <label className="flex items-center gap-1.5 text-[#CCCCCC]">
                <span>충돌 처리:</span>
                <select
                  value={conflictPolicy}
                  onChange={(e) => setConflictPolicy(e.target.value)}
                  className="rounded border border-[#444] bg-[#181818] px-2 py-1 text-[11px] text-white"
                >
                  <option value="skip">건너뛰기 (안전)</option>
                  <option value="rename">새 이름으로 추가</option>
                  <option value="overwrite">기존 에셋 덮어쓰기</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-[#CCCCCC]">
                <span>폴더 접두어:</span>
                <input
                  type="text"
                  value={targetFolderPrefix}
                  onChange={(e) => setTargetFolderPrefix(e.target.value)}
                  placeholder="(원본 폴더 유지)"
                  className="w-36 rounded border border-[#444] bg-[#181818] px-2 py-1 text-[11px] text-white"
                />
              </label>

              <label className="flex cursor-pointer items-center gap-1.5 text-[#CCCCCC]">
                <input
                  type="checkbox"
                  checked={remapMissingGroups}
                  onChange={(e) => setRemapMissingGroups(e.target.checked)}
                  className="accent-[#36A364]"
                />
                <span>없는 그룹 Default 보정</span>
              </label>

              {inspectTarget.mode === "file" && (
                <label className="flex cursor-pointer items-center gap-1.5 text-[#CCCCCC]">
                  <input
                    type="checkbox"
                    checked={saveUploadToVault}
                    onChange={(e) => setSaveUploadToVault(e.target.checked)}
                    className="accent-[#36A364]"
                  />
                  <span>보관함에 저장</span>
                </label>
              )}

              <div className="ml-auto flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setCheckedResources(new Set(inspection.resources.filter((r) => r.valid).map((r) => r.key)));
                    setCheckedIncluded(new Set(inspection.includedFiles.map((f) => f.key)));
                  }}
                  className="rounded border border-[#444] bg-[#2C2C2C] px-2 py-1 text-[#DCDCDC] hover:bg-[#383838]"
                >
                  전체 선택
                </button>
                <button
                  type="button"
                  onClick={() => { setCheckedResources(new Set()); setCheckedIncluded(new Set()); }}
                  className="rounded border border-[#444] bg-[#2C2C2C] px-2 py-1 text-[#B0B0B0] hover:bg-[#383838]"
                >
                  해제
                </button>
              </div>
            </div>

            {lastResult && (
              <div className="mx-4 mt-2 rounded border border-[#346E4B] bg-[#1E3326] px-3 py-2 text-[11px] text-[#B7EBC9]">
                <div className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 size={14} />
                  <span>
                    적용 완료 · 신규 {lastResult.imported.length} · 덮어쓰기 {lastResult.overwritten.length} · 이름변경 {lastResult.renamed.length} · 포함파일 {lastResult.includedFiles.length} · 건너뜀 {lastResult.skipped.length}
                  </span>
                </div>
                {lastResult.remappedGroups?.length > 0 && (
                  <div className="mt-1 text-[10px] text-[#9ED3B0]">
                    그룹 자동 보정 {lastResult.remappedGroups.length}건 (Default / audiogroup_default)
                  </div>
                )}
              </div>
            )}

            {/* Asset list */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2">
              {groupedInspection.map(([category, items]) => (
                <div key={category} className="rounded-[4px] border border-[#343434] bg-[#222222]">
                  <div className="border-b border-[#2E2E2E] px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-[#B8B8B8]">
                    {category} ({items.length})
                  </div>
                  <div className="divide-y divide-[#2C2C2C]">
                    {items.map((r) => {
                      const checked = checkedResources.has(r.key);
                      const override = itemPolicies[r.key] || {};
                      const effAction = override.action || conflictPolicy;
                      return (
                        <div key={r.key} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
                          <input
                            type="checkbox"
                            disabled={!r.valid}
                            checked={checked}
                            onChange={() => setCheckedResources((prev) => {
                              const next = new Set(prev);
                              if (next.has(r.key)) next.delete(r.key);
                              else next.add(r.key);
                              return next;
                            })}
                            className="accent-[#36A364]"
                          />
                          <span className={`font-mono text-[11px] ${r.valid ? "text-[#E4E4E4]" : "text-[#E58D8D] line-through"}`}>
                            {r.name}
                          </span>
                          <span className="text-[10px] text-[#777]">{formatBytes(r.sizeBytes)}</span>
                          {r.warnings?.length > 0 && (
                            <span className="rounded bg-[#362E1B] px-1.5 py-0.5 text-[10px] text-[#EAC978]">
                              {r.warnings[0]}
                            </span>
                          )}
                          {r.conflict && (
                            <div className="ml-auto flex items-center gap-1.5">
                              <span className="rounded border border-[#7E6A36] bg-[#3B3019] px-1.5 py-0.5 text-[10px] text-[#F5D37E]">충돌</span>
                              <select
                                value={override.action || ""}
                                onChange={(e) => setItemPolicies((prev) => ({
                                  ...prev,
                                  [r.key]: {
                                    ...prev[r.key],
                                    action: e.target.value || undefined,
                                    newName: prev[r.key]?.newName || r.suggestedRename || ""
                                  }
                                }))}
                                className="rounded border border-[#444] bg-[#181818] px-1.5 py-0.5 text-[10px] text-[#DCDCDC]"
                              >
                                <option value="">기본({conflictPolicy})</option>
                                <option value="skip">건너뛰기</option>
                                <option value="rename">이름 변경</option>
                                <option value="overwrite">덮어쓰기</option>
                              </select>
                              {effAction === "rename" && (
                                <input
                                  type="text"
                                  value={override.newName ?? r.suggestedRename ?? ""}
                                  onChange={(e) => setItemPolicies((prev) => ({
                                    ...prev,
                                    [r.key]: { ...prev[r.key], action: "rename", newName: e.target.value }
                                  }))}
                                  className="w-32 rounded border border-[#525252] bg-[#161616] px-1.5 py-0.5 font-mono text-[10px] text-[#9DE0B8]"
                                />
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {inspection.includedFiles.length > 0 && (
                <div className="rounded-[4px] border border-[#343434] bg-[#222222]">
                  <div className="border-b border-[#2E2E2E] px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-[#B8B8B8]">
                    Included Files ({inspection.includedFiles.length})
                  </div>
                  <div className="divide-y divide-[#2C2C2C]">
                    {inspection.includedFiles.map((f) => (
                      <label key={f.key} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={checkedIncluded.has(f.key)}
                          onChange={() => setCheckedIncluded((prev) => {
                            const next = new Set(prev);
                            if (next.has(f.key)) next.delete(f.key);
                            else next.add(f.key);
                            return next;
                          })}
                          className="accent-[#36A364]"
                        />
                        <span className="font-mono text-[11px] text-[#E0E0E0]">{f.relPath}</span>
                        <span className="text-[10px] text-[#777]">{formatBytes(f.sizeBytes)}</span>
                        {f.conflict && (
                          <span className="ml-auto rounded border border-[#7E6A36] bg-[#3B3019] px-1.5 py-0.5 text-[10px] text-[#F5D37E]">기존 파일 존재</span>
                        )}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Footer apply action */}
            <div className="flex items-center justify-between border-t border-[#363636] bg-[#242424] px-4 py-2.5">
              <span className="text-xs text-[#A8A8A8]">
                선택됨: 에셋 <strong className="text-[#5CD68D]">{checkedResources.size}</strong>개 · 포함 파일 <strong className="text-[#5CD68D]">{checkedIncluded.size}</strong>개 (적용 전 자동 백업)
              </span>
              <button
                type="button"
                disabled={busy || (checkedResources.size === 0 && checkedIncluded.size === 0)}
                onClick={() => void applyInspectedPackage()}
                className="flex items-center gap-1.5 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#36A364] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : <FolderInput size={14} />}
                <span>선택 항목 프로젝트에 적용</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
