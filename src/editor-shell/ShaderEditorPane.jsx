import { useAgentResource } from "../utils/agentChanges";
import { useEffect, useRef, useState } from "react";
import ShaderStudioTab from "../components/ShaderStudioTab";
import { usePaneResources } from "./usePane";

export default function ShaderEditorPane(props) {
  const { resourceName: selectedName, isActive: active, onReserveWidth } = props;
  const { selected, reload, notice, showNotice } = usePaneResources("shaders", props);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const shaderPending = useRef(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelWidth, setAiPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_shader_ai_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(260, saved)) : 350;
    } catch {
      return 350;
    }
  });
  useEffect(() => { onReserveWidth?.(aiPanelOpen ? aiPanelWidth + 6 : 0); }, [aiPanelOpen, aiPanelWidth, onReserveWidth]);
  const agentRevision = useAgentResource("shaders", selectedName, reload,
    () => shaderPending.current, showNotice);
  useEffect(() => {
    if (!selectedName) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadError("");
    setDetailLoading(true);
    fetch(`/local/shaders/detail?name=${encodeURIComponent(selectedName)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "쉐이더 상세 정보를 불러오지 못했습니다.");
        if (!cancelled) setDetail(data);
      })
      .catch((error) => {
        if (!cancelled) {
          setDetail(null);
          setLoadError(error.message);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => { cancelled = true; };
  }, [selectedName, agentRevision]);

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_shader_ai_panel_width", String(width)); } catch {}
  };

  return <>
    <ShaderStudioTab
      pane={props}
      loadError={loadError}
      pendingRef={shaderPending}
      selected={selected}
      detail={detailLoading || detail?.name !== selectedName ? null : detail}
      active={active}
      onSaved={() => reload()}
      showNotice={showNotice}
      aiPanelOpen={aiPanelOpen}
      onAiPanelOpenChange={setAiPanelOpen}
      aiPanelWidth={aiPanelWidth}
      onAiPanelWidthChange={changeAiPanelWidth}
    />
    {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded border border-[#36A364] bg-[#252525] px-3 py-2 text-xs text-[#ddd]">{notice}</div>}
  </>;
}
