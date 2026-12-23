import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { displayPoint } from "../models3d/gmSpace";

const SIZE = 96;
const CX = SIZE / 2;
const CY = SIZE / 2;
const ARM = 30;
const POS_R = 9;
const NEG_R = 6.5;

const AXES = [
  { id: "+X", label: "X", dir: [1, 0, 0], color: "#ff4f5e", stroke: "#ff4f5e", positive: true },
  { id: "-X", label: "-X", dir: [-1, 0, 0], color: "#ff4f5e", stroke: "#ff4f5e", positive: false },
  { id: "+Y", label: "Y", dir: [0, 1, 0], color: "#7dd63b", stroke: "#7dd63b", positive: true },
  { id: "-Y", label: "-Y", dir: [0, -1, 0], color: "#7dd63b", stroke: "#7dd63b", positive: false },
  { id: "+Z", label: "Z", dir: [0, 0, 1], color: "#3f95ff", stroke: "#3f95ff", positive: true },
  { id: "-Z", label: "-Z", dir: [0, 0, -1], color: "#3f95ff", stroke: "#3f95ff", positive: false }
];

const tempVec = new THREE.Vector3();
const invQuat = new THREE.Quaternion();

function projectAxes(quaternion, zUp) {
  invQuat.copy(quaternion).invert();
  return AXES.map((axis) => {
    tempVec.set(axis.dir[0], axis.dir[1], axis.dir[2]);
    displayPoint(tempVec, zUp);
    tempVec.applyQuaternion(invQuat);
    return {
      ...axis,
      sx: CX + tempVec.x * ARM,
      sy: CY - tempVec.y * ARM,
      sz: tempVec.z
    };
  }).sort((a, b) => a.sz - b.sz);
}

const AxisGizmo = forwardRef(function AxisGizmo({ zUp, projection, onSelectAxis, onToggleOrtho }, ref) {
  const [items, setItems] = useState(() => projectAxes(new THREE.Quaternion(), zUp));
  const [hovered, setHovered] = useState(null);
  const [areaHover, setAreaHover] = useState(false);

  const lastQuat = useRef(null);
  useImperativeHandle(ref, () => ({
    update(quaternion) {
      const prev = lastQuat.current;
      if (prev && Math.abs(prev.dot(quaternion)) > 0.999999) return;
      lastQuat.current = prev ? prev.copy(quaternion) : quaternion.clone();
      setItems(projectAxes(quaternion, zUp));
    }
  }), [zUp]);

  return (
    <div
      className="pointer-events-auto absolute right-3 top-3 z-20 flex flex-col items-center gap-1 select-none"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="overflow-visible rounded-full transition-colors"
        style={{ background: areaHover ? "rgba(255,255,255,0.06)" : "transparent" }}
        onPointerEnter={() => setAreaHover(true)}
        onPointerLeave={() => {
          setAreaHover(false);
          setHovered(null);
        }}
        role="group"
        aria-label="3D 축 방향 기즈모"
      >
        {items.filter((a) => a.positive).map((axis) => (
          <line
            key={`line-${axis.id}`}
            x1={CX}
            y1={CY}
            x2={axis.sx}
            y2={axis.sy}
            stroke={axis.color}
            strokeWidth={2.2}
            strokeLinecap="round"
            opacity={axis.sz >= -0.05 ? 0.95 : 0.45}
          />
        ))}
        {items.map((axis) => {
          const isActive = projection.ortho && projection.axis === axis.id;
          const isHover = hovered === axis.id;
          const front = axis.sz >= -0.05;
          const r = axis.positive ? POS_R : NEG_R;
          return (
            <g
              key={axis.id}
              transform={`translate(${axis.sx}, ${axis.sy})`}
              style={{ cursor: "pointer" }}
              onPointerEnter={() => setHovered(axis.id)}
              onPointerLeave={() => setHovered((cur) => (cur === axis.id ? null : cur))}
              onClick={(event) => {
                event.stopPropagation();
                onSelectAxis(axis.id);
              }}
            >
              <title>{axis.id} 직교 보기 (Ortho)</title>
              {axis.positive ? (
                <circle
                  r={isHover || isActive ? r + 1.2 : r}
                  fill={axis.color}
                  fillOpacity={front || isHover || isActive ? 1 : 0.55}
                  stroke={isActive ? "#ffffff" : "rgba(0,0,0,0.35)"}
                  strokeWidth={isActive ? 1.8 : 0.8}
                />
              ) : (
                <circle
                  r={isHover || isActive ? r + 1.5 : r}
                  fill={isHover || isActive ? axis.color : "rgba(25,30,35,0.72)"}
                  fillOpacity={isHover || isActive ? 0.85 : 0.72}
                  stroke={axis.stroke}
                  strokeWidth={isActive ? 2 : 1.5}
                  opacity={front || isHover || isActive ? 0.95 : 0.42}
                />
              )}
              {(axis.positive || isHover || isActive) && (
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#101418"
                  fontSize={axis.positive ? 10 : 7.5}
                  fontWeight={800}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  pointerEvents="none"
                >
                  {axis.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <button
        type="button"
        onClick={onToggleOrtho}
        title="원근(Perspective) / 직교(Orthographic) 전환"
        className={`rounded border px-1.5 py-0.5 font-mono text-[9px] leading-none transition-colors ${
          projection.ortho
            ? "border-[#479e71] bg-[#254936]/90 text-[#9de6bb]"
            : "border-[#484e51]/80 bg-[#191e23]/80 text-[#9aa5ad] hover:text-white"
        }`}
      >
        {projection.ortho ? `Ortho${projection.axis ? ` · ${projection.axis}` : ""}` : "Persp"}
      </button>
    </div>
  );
});

export default AxisGizmo;
