import { useEffect, useLayoutEffect, useRef, useState } from "react";

export default function MeshActionMenu({ menu, selection, onClose, onAction }) {
  const boxRef = useRef(null);
  const [pos, setPos] = useState(null);
  const [mergeDist, setMergeDist] = useState("0.01");
  const [limitAngle, setLimitAngle] = useState("5");

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const el = boxRef.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const mw = el.offsetWidth || 230;
    const mh = el.offsetHeight || 260;
    const hw = host.clientWidth || 640;
    const hh = host.clientHeight || 480;
    const pad = 8;
    const rawX = menu.anchor === "toolbar" ? Math.round((hw - mw) / 2) : menu.x;
    const rawY = menu.anchor === "toolbar" ? 36 : menu.y;
    const left = Math.max(pad, Math.min(hw - mw - pad, rawX));
    const top = Math.max(pad, Math.min(hh - mh - pad, rawY));
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    }
    function onDown(event) {
      if (boxRef.current && !boxRef.current.contains(event.target)) onClose();
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const { kind, items } = selection;
  const hasSelection = items.length > 0;
  const multiVertex = kind === "Vertex" && items.length >= 2;

  const style = pos
    ? { left: pos.left + "px", top: pos.top + "px", visibility: "visible" }
    : { left: "12px", top: "36px", visibility: "hidden" };

  if (menu.kind === "delete") {
    return (
      <div
        ref={boxRef}
        className="m3-menu"
        role="menu"
        aria-label="삭제 및 디졸브 메뉴"
        style={style}
        onContextMenu={e => e.preventDefault()}
      >
        <div className="m3-menu-head">삭제 (Delete)</div>
        <button type="button" role="menuitem" className="m3-menu-item is-danger" disabled={!hasSelection}
          onClick={() => onAction("delete", { mode: "vertices" })}>
          <span>정점</span><small>Vertices</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item is-danger" disabled={!hasSelection}
          onClick={() => onAction("delete", { mode: "edges" })}>
          <span>선</span><small>Edges</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item is-danger" disabled={!hasSelection}
          onClick={() => onAction("delete", { mode: "faces" })}>
          <span>면</span><small>Faces</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
          onClick={() => onAction("delete", { mode: "only_edges_faces" })}>
          <span>선과 면만</span><small>Only Edges &amp; Faces</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
          onClick={() => onAction("delete", { mode: "only_faces" })}>
          <span>면만</span><small>Only Faces</small>
        </button>

        <div className="m3-menu-sep" />
        <div className="m3-menu-head">디졸브 · 합치기 (Dissolve)</div>
        <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
          onClick={() => onAction("dissolve", { mode: "vertices" })}>
          <span>정점 디졸브</span><small>Dissolve Vertices</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
          onClick={() => onAction("dissolve", { mode: "edges" })}>
          <span>선 디졸브</span><small>Dissolve Edges</small>
        </button>
        <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
          onClick={() => onAction("dissolve", { mode: "faces" })}>
          <span>면 디졸브 (면 합치기)</span><small>Dissolve Faces</small>
        </button>
        <div className="m3-menu-row">
          <button type="button" role="menuitem" className="m3-menu-item m3-grow"
            onClick={() => onAction("dissolve", { mode: "limited", angle: Number(limitAngle) })}>
            <span>제한 디졸브</span><small>Limited</small>
          </button>
          <input
            type="number"
            className="m3-input m3-menu-num"
            aria-label="제한 디졸브 최대 각도(도)"
            title="최대 각도 (°)"
            step="1"
            min="0"
            max="180"
            value={limitAngle}
            onChange={e => setLimitAngle(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                onAction("dissolve", { mode: "limited", angle: Number(limitAngle) });
              }
            }}
          />
          <small>°</small>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={boxRef}
      className="m3-menu"
      role="menu"
      aria-label="정점 합치기 메뉴"
      style={style}
      onContextMenu={e => e.preventDefault()}
    >
      <div className="m3-menu-head">합치기 (Merge)</div>
      <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
        onClick={() => onAction("merge", { mode: "center" })}>
        <span>중앙에 합치기</span><small>At Center</small>
      </button>
      <button type="button" role="menuitem" className="m3-menu-item" disabled={!multiVertex}
        onClick={() => onAction("merge", { mode: "first" })}>
        <span>첫 정점에 합치기</span><small>At First</small>
      </button>
      <button type="button" role="menuitem" className="m3-menu-item" disabled={!multiVertex}
        onClick={() => onAction("merge", { mode: "last" })}>
        <span>마지막 정점에 합치기</span><small>At Last</small>
      </button>
      <button type="button" role="menuitem" className="m3-menu-item" disabled={!hasSelection}
        onClick={() => onAction("merge", { mode: "collapse" })}>
        <span>연결별 축소</span><small>Collapse</small>
      </button>

      <div className="m3-menu-sep" />
      <div className="m3-menu-row">
        <button type="button" role="menuitem" className="m3-menu-item m3-grow"
          onClick={() => onAction("merge", { mode: "distance", distance: Number(mergeDist) })}>
          <span>거리 기준 합치기</span><small>By Distance</small>
        </button>
        <input
          type="number"
          className="m3-input m3-menu-num"
          aria-label="병합 거리 임계값"
          title="병합 거리 (선택 없으면 전체 대상)"
          step="0.01"
          min="0"
          value={mergeDist}
          onChange={e => setMergeDist(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              onAction("merge", { mode: "distance", distance: Number(mergeDist) });
            }
          }}
        />
      </div>
    </div>
  );
}
