import { useCallback, useEffect, useState } from "react";
import {
  FolderInput,
  Globe,
  Package,
  PackagePlus,
  X
} from "lucide-react";
import PackageExportPanel from "./packages/PackageExportPanel";
import PackageImportVaultPanel from "./packages/PackageImportVaultPanel";
import GmpmRegistryPanel from "./packages/GmpmRegistryPanel";
import { publishAgentChange } from "../utils/agentChanges";

const MODAL_TABS = [
  { id: "import", label: "패키지 적용 · 로컬 보관함", icon: FolderInput },
  { id: "export", label: "패키지 만들기 (.yymps)", icon: PackagePlus },
  { id: "gmpm", label: "GMPM 레지스트리 · 프리팹", icon: Globe }
];

export default function PackageManagerModal({ open, onClose }) {
  const [activeTab, setActiveTab] = useState("import");
  const [vaultRevision, setVaultRevision] = useState(0);
  const [toast, setToast] = useState("");

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event) {
      if (event.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const handleProjectMutated = useCallback(async (changedPaths = []) => {
    const paths = Array.isArray(changedPaths) && changedPaths.length
      ? changedPaths
      : [
          "sprites/", "tilesets/", "sounds/", "fonts/", "animcurves/", "paths/",
          "particles/", "sequences/", "shaders/", "scripts/", "timelines/",
          "objects/", "rooms/", "extensions/", "notes/", "datafiles/"
        ];
    let projectMap = null;
    try {
      const res = await fetch("/api/local/project", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        projectMap = data.projectMap || null;
      }
    } catch { /* ignore */ }
    publishAgentChange({
      agentChange: { id: `pkg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, paths },
      projectMap,
      recentlyModified: paths
    });
  }, []);

  const handleVaultUpdated = useCallback(() => {
    setVaultRevision((v) => v + 1);
  }, []);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[#101010]/75 p-3 md:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Package Manager"
      onClick={onClose}
    >
      <section
        className="flex h-[88vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#1E1E1E] text-[#DCDCDC] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#141414] bg-[#262626] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Package size={16} className="text-[#5CD68D]" />
            <h2 className="text-sm font-bold text-[#EFEFEF]">Package Manager</h2>
          </div>

          <nav className="ml-2 flex flex-wrap items-center gap-1" role="tablist">
            {MODAL_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 rounded-[3px] border px-3 py-1 text-xs font-semibold transition ${
                    active
                      ? "border-[#5CD68D] bg-[#22362A] text-[#9DE0B8]"
                      : "border-transparent bg-transparent text-[#A8A8A8] hover:bg-[#333333] hover:text-white"
                  }`}
                >
                  <Icon size={13} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={onClose}
            className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#383838] hover:text-white"
            title="닫기 (Esc)"
            aria-label="Package Manager 닫기"
          >
            <X size={15} />
          </button>
        </header>

        {toast && (
          <div
            role="status"
            className="flex shrink-0 items-center justify-between border-b border-[#356C4A] bg-[#1F3527] px-4 py-1.5 text-xs text-[#AEEBC4]"
          >
            <span>{toast}</span>
            <button type="button" onClick={() => setToast("")} className="text-[#8AC9A2] hover:text-white">
              <X size={13} />
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab === "import" && (
            <PackageImportVaultPanel
              vaultRevision={vaultRevision}
              onProjectMutated={handleProjectMutated}
              onNotify={setToast}
            />
          )}
          {activeTab === "export" && (
            <PackageExportPanel
              onVaultUpdated={handleVaultUpdated}
              onNotify={setToast}
            />
          )}
          {activeTab === "gmpm" && (
            <GmpmRegistryPanel
              onProjectMutated={handleProjectMutated}
              onNotify={setToast}
            />
          )}
        </div>
      </section>
    </div>
  );
}
