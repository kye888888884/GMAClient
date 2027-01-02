import { useEffect, useState } from "react";
import { ArrowRight, ChevronRight, NotebookPen, RotateCw, Search, X } from "lucide-react";
import PanelResizeHandle from "./PanelResizeHandle";

const groups = [
  ["게임 구성", [["concept", "게임 종류와 목표"], ["controls", "조작법"], ["progression", "진행 방식"], ["rules", "승리와 실패"]]],
  ["제작 순서", [["assets", "스프라이트 · 3D 모델"], ["objects", "오브젝트 연결"], ["behaviors", "기능과 이벤트"], ["rooms", "룸 배치"]]],
  ["이어서 할 일", [["questions", "결정할 사항"], ["next", "다음 작업"]]]
];
const defaultWidth = 320;
const rendererLabels = {custom:"자체 GML",mixed:"자체 GML + GMA",gma:"GMA 3D",unknown:"확인 필요"};
const maxWidth = () => Math.min(580, Math.round(window.innerWidth * 0.42));

export default function GamePlanPanel({ project, revision, onPlan, onClose }) {
  const [width, setWidth] = useState(() => {
    try { return Math.min(580, Math.max(260, Number(localStorage.getItem("gm_plan_width")) || defaultWidth)); }
    catch { return defaultWidth; }
  });
  const [plan, setPlan] = useState(null);
  const [progress, setProgress] = useState([]);
  const [renderer, setRenderer] = useState(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState({});
  useEffect(() => { try { localStorage.setItem("gm_plan_width", String(width)); } catch {} }, [width]);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/local/agent/plan", { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.plan) throw new Error(data.error || "기획을 읽지 못했습니다.");
        if (controller.signal.aborted) return;
        setError("");
        setPlan(data.plan);
        setRenderer(data.renderer3d ?? null);
        setProgress(data.progress ?? []);
        if (!Object.keys(data.plan).length && !data.renderer3d) setSearch("");
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      }
    }
    void load();
    return () => controller.abort();
  }, [project, revision, retry]);

  const empty = plan && !Object.keys(plan).length;
  const query = search.trim().toLowerCase();
  const matches = text => text.toLowerCase().includes(query);
  const rendererTitle = renderer && "3D 렌더링 · " + rendererLabels[renderer.kind];
  const showRenderer = renderer && [rendererTitle,...renderer.rules,...(renderer.evidence ?? [])].some(matches);
  const tasks = (plan?.tasks ?? []).map((task,i)=>({
    ...task, i, state:progress[i] ?? "확인 필요",
    detail:[task.room,task.target,task.event].filter(Boolean).join(" · ")
  })).filter(task=>matches([task.title,task.detail,task.state].join(" ")));
  const visible = groups.map(([group, sections]) => [group, sections.map(([key, label], i) => {
    const items = plan?.[key] || [];
    return { key, label, index: i + 1, items: matches(group) || matches(label) ? items : items.filter(matches) };
  }).filter(section => section.items.length)]).filter(([, sections]) => sections.length);

  return <aside aria-label="기획" style={{ width }}
    className="flex min-h-0 max-w-[42vw] shrink-0 bg-[#282828] max-[1180px]:absolute max-[1180px]:inset-y-0 max-[1180px]:right-0 max-[1180px]:z-30 max-[1180px]:max-w-[95vw] max-[1180px]:shadow-2xl">
    <PanelResizeHandle direction="right" width={width} defaultWidth={defaultWidth} minWidth={260}
      maxWidth={maxWidth} label="기획 패널 너비" onWidthChange={setWidth} />
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-[#393939] px-3 py-3">
        <NotebookPen size={16} className="shrink-0 text-[#65cf90]" />
        <h2 className="shrink-0 text-sm font-semibold">기획</h2>
        <span className="flex-1 truncate text-xs text-[#aaa]" title={project}>{project}</span>
        <button type="button" onClick={()=>setRetry(n=>n+1)} title="파일과 렌더링 방식 다시 확인"
          className="rounded p-1 text-[#aaa] hover:bg-[#414141]"><RotateCw size={14}/></button>
        <button type="button" onClick={onClose} title="기획 닫기" className="rounded p-1 text-[#aaa] hover:bg-[#414141]"><X size={15}/></button>
      </header>
      {error ? <div role="alert" className="p-4 text-xs leading-5 text-[#efb591]">{error}
        <button onClick={() => setRetry(n => n + 1)} className="mt-2 flex items-center gap-1 text-[#ddd]"><RotateCw size={12}/> 다시 시도</button>
      </div> : !plan ? <p className="p-4 text-xs text-[#aaa]">기획을 불러오는 중…</p> : <>
        {(!empty || renderer) && <label className="mx-3 mt-3 flex items-center gap-2 rounded-[3px] border border-[#444] bg-[#202020] px-2 text-[#aaa] focus-within:border-[#489867]">
          <Search size={14}/><input type="search" placeholder="기획 검색" aria-label="기획 검색" value={search}
            onChange={e => setSearch(e.target.value)} className="h-8 min-w-0 flex-1 bg-transparent text-xs text-[#ddd] outline-none"/>
        </label>}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 text-xs leading-5 [overflow-wrap:anywhere]">
          {showRenderer && <section className="mt-4">
            <button type="button" aria-expanded={Boolean(query) || !!collapsed.rendererOpen} disabled={Boolean(query)}
              onClick={()=>setCollapsed(old=>({...old,rendererOpen:!old.rendererOpen}))}
              className="flex w-full items-center gap-1 border-b border-[#414141] pb-1.5 text-left text-[11px] font-semibold text-[#78d69c]">
              <ChevronRight size={13} className={query || collapsed.rendererOpen ? "rotate-90 text-[#aaa]" : "text-[#aaa]"}/>
              {rendererTitle}
            </button>
            {(renderer.incomplete || renderer.confidence==="partial") && <p className="mt-1 text-[#e2b678]">일부 단서만 확인됨 · 추가 확인 필요</p>}
            {renderer.cacheWarning && <p className="mt-1 text-[#e2b678]">분석 결과를 저장하지 못했습니다.</p>}
            {(query || collapsed.rendererOpen) && <div className="mt-2 space-y-2 text-[#ccc]">
              <ul className="list-disc space-y-1 pl-4">{renderer.rules.map(rule=><li key={rule}>{rule}</li>)}</ul>
              {renderer.evidence?.length > 0 && <div>참고 파일{renderer.evidence.map(file=>
                <div key={file} className="font-mono text-[11px] text-[#aaa]">{file}</div>)}</div>}
              {renderer.kind!=="gma" && <p className="text-[#aaa]">기존 GML 방식을 우선합니다. 이번 요청에만 GMA 전용 도구를 사용하려면 맨 앞에 <code>[GMA 3D]</code>를 붙이세요.</p>}
            </div>}
          </section>}
          {tasks.length > 0 && <section className="mt-4">
            <button type="button" aria-expanded={Boolean(query) || !collapsed.tasks} disabled={Boolean(query)}
              onClick={()=>setCollapsed(old=>({...old,tasks:!old.tasks}))}
              className="flex w-full items-center gap-1 border-b border-[#414141] pb-1.5 text-left text-[11px] font-semibold text-[#78d69c]">
              <ChevronRight size={13} className={query || !collapsed.tasks ? "rotate-90" : ""}/>제작 진행 · 파일 기준
            </button>
            {(query || !collapsed.tasks) && <ol className="divide-y divide-[#393939]">{tasks.map(task=>
              <li key={task.i} className="py-2">
                <div className="flex items-start gap-2"><span className="flex-1">{task.i+1}. {task.title}</span>
                  <span className={/확인$|코드 있음/.test(task.state) ? "text-[#78d69c]" : "text-[#e2b678]"}>{task.state}</span></div>
                <div className="font-mono text-[11px] text-[#aaa]">{task.detail}</div>
              </li>)}</ol>}
          </section>}
          {empty && !query ? <div className="pt-5">
            <h3 className="text-sm font-semibold">어떤 게임을 만들까요?</h3>
            <p className="mt-2 text-[#bdbdbd]">Project Agent에 아이디어를 말하면 이곳에 게임 기획을 정리합니다.</p>
            <ol className="my-5 space-y-3">
              {["게임 종류와 목표, 조작법, 진행 방식", "스프라이트와 3D 모델", "오브젝트 연결과 기능 구현", "룸 배치와 검증"].map((text, i) =>
                <li key={text} className="flex gap-3 text-[#ccc]"><span className="font-mono text-[#80c89b]">0{i+1}</span>{text}</li>)}
            </ol>
            <p className="border-l-2 border-[#528967] bg-[#222] px-3 py-2 text-[#bbb]">이전 대화가 있다면 “지금까지 이야기한 내용을 기획으로 정리해 줘”라고 요청하세요.</p>
          </div> : visible.length ? visible.map(([group, sections]) =>
            <section key={group} className="mt-5">
              <h3 className="mb-1 border-b border-[#414141] pb-1.5 text-[11px] font-semibold tracking-wide text-[#78d69c]">{group}</h3>
              {sections.map(({ key, label, index, items }) => {
                const open = Boolean(query) || !collapsed[key];
                return <div key={key}>
                  <button type="button" aria-expanded={open} disabled={Boolean(query)}
                    onClick={() => setCollapsed(old => ({ ...old, [key]: open }))}
                    className="flex w-full items-center gap-1.5 rounded py-1.5 text-left font-semibold text-[#eee] enabled:hover:bg-[#353535]">
                    <ChevronRight size={13} className={open ? "rotate-90 text-[#aaa]" : "text-[#aaa]"}/>
                    {group === "제작 순서" && <span className="font-mono text-[11px] text-[#aaa]">0{index}</span>}{label}
                  </button>
                  {open && <ul className="mb-2 ml-5 space-y-1 text-[#c6c6c6]">{items.map(item =>
                    <li key={item} className="whitespace-pre-wrap">{item}</li>)}</ul>}
                </div>;
              })}
            </section>) : !showRenderer && !tasks.length && <p className="pt-5 text-center text-[#aaa]">검색 결과가 없습니다.</p>}
        </div>
        <footer className="border-t border-[#393939] p-3">
          <button type="button" onClick={onPlan} title="Project Agent에서 기획만 모드로 대화하기"
            className="flex w-full items-center justify-center gap-2 rounded-[3px] border border-[#417957] bg-[#253b2d] py-2 text-xs font-semibold text-[#93e3b0] hover:bg-[#304b39]">
            {empty ? "기획 시작" : "기획 이어가기"} <ArrowRight size={14}/>
          </button>
        </footer>
      </>}
    </div>
  </aside>;
}
