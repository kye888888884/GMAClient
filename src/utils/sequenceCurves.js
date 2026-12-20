import { realKeyframe, realChannel } from "../../project/sequenceKeyframes.js";
import { evaluateRealTrack, hasEmbeddedCurve } from "./sequenceEval.ts";

export const presets = ["Linear", "Ease", "Cubic", "Quart", "Expo", "Circ", "Back", "Elastic", "Bounce"];
const dual = ["position", "scale", "origin"];
export const curveProperty = t => t?.resourceType === "GMRealTrack" &&
  [...dual, "rotation", "image_speed", "image_index"].includes(t.name);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const embedded = t => {
  const list = t?.keyframes?.Keyframes;
  const ch = list?.length === 1 && list[0].Channels?.[0];
  return hasEmbeddedCurve(ch) ? ch.EmbeddedAnimCurve : null;
};
const point = (x, y) => ({ th0: 0, th1: 0, tv0: 0, tv1: 0, x, y });
const replaceKeys = (t, Keyframes) => ({ ...t, keyframes: { ...t.keyframes, Keyframes } });

// Imported .yy files contain separate copies. Check only at commit, never in the draw loop.
function checkEmbeddedCopies(track) {
  const source = track.keyframes.Keyframes[0];
  const primary = source.Channels[0].EmbeddedAnimCurve;
  const count = dual.includes(track.name) ? 2 : 1;
  if (primary.channels.length !== count) throw Error("커브 채널 수가 일치하지 않습니다.");
  for (let i = 0; i < count; ++i) {
    const ch = source.Channels[i];
    if (!ch || ch.AnimCurveId != null || (ch.EmbeddedAnimCurve !== primary &&
        JSON.stringify(ch.EmbeddedAnimCurve) !== JSON.stringify(primary))) {
      throw Error("채널별 원본 커브가 달라 덮어쓰지 않았습니다.");
    }
  }
}

export function storeCurve(track, curve, length, old = track.keyframes.Keyframes[0]) {
  const count = dual.includes(track.name) ? 2 : 1;
  if (curve.channels.length !== count) throw Error("커브 채널 수가 일치하지 않습니다.");
  if (old) {
    checkEmbeddedCopies(track);
    if (old.Key !== 0 || old.Length !== length) throw Error("부분 구간 커브는 키로 변환한 뒤 편집해 주세요.");
  }
  const key = old ? { ...old, Key: 0, Length: length } : realKeyframe(0, Array(count).fill(0));
  key.Length = length;
  key.Channels = { ...old?.Channels };
  curve.channels.forEach((channel, i) => {
    const pts = channel.points;
    if (pts.length < 2 || pts[0].x !== 0 || pts.at(-1).x !== 1 ||
        pts.some((p, j) => (j && p.x <= pts[j-1].x) ||
        ![p.x,p.y,p.th0,p.th1,p.tv0,p.tv1].every(Number.isFinite))) {
      throw Error("커브의 시간 또는 핸들 값이 올바르지 않습니다.");
    }
    const data = realChannel(0, old?.Channels?.[i]);
    data.AnimCurveId = null;
    data.EmbeddedAnimCurve = curve;
    key.Channels[i] = data;
  });
  return replaceKeys(track, [key]);
}

// A destructive conversion cannot carry opaque per-key data to a single new key.
// Refuse it explicitly instead of dropping data or inventing editor-only fields.
function knownOnly(value, allowed) {
  if (Object.keys(value).some(k => !allowed.includes(k))) throw Error("추가 필드가 있는 데이터는 무손실 변환할 수 없습니다.");
}
const pointKeys = Object.keys(point(0, 0));
function checkKeys(track, fromCurve) {
  const keys = track.keyframes.Keyframes;
  for (const key of keys) {
    knownOnly(key, ["$Keyframe<RealKeyframe>", "Channels", "Disabled", "id", "IsCreationKey", "Key", "Length", "resourceType", "resourceVersion", "Stretch"]);
    knownOnly(key.Channels, dual.includes(track.name) ? ["0","1"] : ["0"]);
    for (const ch of Object.values(key.Channels)) {
      knownOnly(ch, ["$RealKeyframe", "AnimCurveId", "EmbeddedAnimCurve", "RealValue", "resourceType", "resourceVersion"]);
      if (key.Disabled || key.Stretch || ch.AnimCurveId || (!fromCurve && ch.EmbeddedAnimCurve != null))
        throw Error("참조·비활성·구간 커브 키는 자동 변환할 수 없습니다.");
    }
  }
}

export function toCurve(track, length) {
  if (embedded(track)) return track;
  checkKeys(track, false);
  const keys = track.keyframes.Keyframes;
  const times = new Set(keys.map(k => k.Key));
  if (times.size !== keys.length || keys.some(k => k.Key < 0 || k.Key > length)) throw Error("키 시간 중복 또는 범위 초과");
  times.add(0);
  times.add(length);
  const sorted = [...times].sort((a,b) => a-b);
  const name = track.name[0].toUpperCase() + track.name.slice(1);
  const channels = (dual.includes(track.name) ? ["x","y"] : ["value"]).map((label, i) => ({
    "$GMAnimCurveChannel": "", "%Name": label, colour: i ? 4281083598 : 4290799884, name: label,
    points: sorted.map((f, j) => ({
      th0: j ? (sorted[j-1]-f)/(5*length) : 0,
      th1: j+1 < sorted.length ? (sorted[j+1]-f)/(5*length) : 0,
      tv0: 0, tv1: 0, x: f/length,
      y: !keys.length && ["image_speed","scale"].includes(track.name) ? 1 : evaluateRealTrack(track, f, i)
    })),
    resourceType: "GMAnimCurveChannel", resourceVersion: "2.0", visible: true
  }));
  return storeCurve(track, {
    "$GMAnimCurve": "", "%Name": name, channels, function: 2, name, resourceType: "GMAnimCurve", resourceVersion: "2.0"
  }, length, null);
}

export function toKeys(track) {
  const curve = embedded(track);
  if (!curve) return track;
  checkKeys(track, true);
  checkEmbeddedCopies(track);
  knownOnly(curve, ["$GMAnimCurve","%Name","channels","function","name","resourceType","resourceVersion"]);
  const source = track.keyframes.Keyframes[0];
  const times = new Map();
  curve.channels.forEach((ch,i) => {
    knownOnly(ch, ["$GMAnimCurveChannel","%Name","colour","name","points","resourceType","resourceVersion","visible"]);
    const nearest = new Map();
    for (const p of ch.points) {
      knownOnly(p, pointKeys);
      // Several sub-frame samples can quantize to the same integer frame.
      // Prefer exact endpoints and otherwise the closest point on each axis.
      const at = source.Key + p.x * source.Length;
      const time = Math.round(at);
      const distance = p.x===0 || p.x===1 ? -1 : Math.abs(at-time);
      if (nearest.has(time) && nearest.get(time)<=distance) continue;
      nearest.set(time,distance);
      if (!times.has(time)) times.set(time, curve.channels.map((_,j) => evaluateRealTrack(track,time,j)));
      times.get(time)[i] = p.y;
    }
  });
  return replaceKeys(track, [...times].sort(([a],[b]) => a-b).map(([time, values],i) =>
    realKeyframe(time, values, !i && source.IsCreationKey)));
}

export function withPoints(curve, index, points) {
  const channels = curve.channels.slice();
  channels[index] = { ...channels[index], points };
  return { ...curve, channels };
}

export function movePoint(points, index, x, y) {
  const next = points.slice(), prev = points[index-1], after = points[index+1];
  const p = points[index];
  const gap = prev && after ? Math.min(1e-6,(after.x-prev.x)/3) : 0;
  const time = !prev ? 0 : !after ? 1 : clamp(x,prev.x+gap,after.x-gap);
  next[index] = { ...p, x: time, y };
  for (const j of [index-1,index]) {
    if (j < 0 || j+1 >= next.length) continue;
    const a = next[j], b = next[j+1];
    const ratio = Math.min(1,(b.x-a.x) / Math.max(1e-12,a.th1-b.th0));
    if (ratio < 1) {
      next[j] = { ...a, th1:a.th1*ratio, tv1:a.tv1*ratio };
      next[j+1] = { ...b, th0:b.th0*ratio, tv0:b.tv0*ratio };
    }
  }
  return next;
}

export function moveHandle(points, i, side, x, y, broken) {
  const next = points.slice();
  const p = next[i] = { ...points[i] };
  const left = points[i-1], right = points[i+1];
  const limit = [left ? Math.min(0,left.x+left.th1-p.x) : 0, right ? Math.max(0,right.x+right.th0-p.x) : 0];
  const dx = side ? clamp(x-p.x,0,limit[1]) : clamp(x-p.x,limit[0],0);
  p["th"+side] = dx;
  p["tv"+side] = y-p.y;
  if (!broken && left && right) {
    const other = 1-side;
    const ratio = Math.min(1, Math.abs(limit[other]) / Math.max(1e-12,Math.abs(dx)));
    p["th"+other] = -dx*ratio;
    p["tv"+other] = (p.y-y)*ratio;
  }
  return next;
}

function out(name, x) {
  if (x === 0 || x === 1) return x;
  const t = 1-x;
  switch (name) {
    case "Ease": return 1-t*t;
    case "Cubic": return 1-t**3;
    case "Quart": return 1-t**4;
    case "Expo": return (1-2**(-10*x))/(1-2**(-10));
    case "Circ": return Math.sqrt(1-t*t);
    case "Back": return 1-2.70158*t**3+1.70158*t*t;
    case "Elastic": return (1+2**(-10*x)*Math.sin((10*x-.75)*2*Math.PI/3))/(1+2**(-11));
    case "Bounce":
      if (x<1/2.75) return 7.5625*x*x;
      if (x<2/2.75) return 7.5625*(x-1.5/2.75)**2+.75;
      if (x<2.5/2.75) return 7.5625*(x-2.25/2.75)**2+.9375;
      return 7.5625*(x-2.625/2.75)**2+.984375;
    default: return x;
  }
}

export function easePoints(points, selected, name, direction) {
  const i = selected == null ? 0 : Math.min(selected,points.length-2);
  const j = selected == null ? points.length-1 : i+1;
  const a = points[i], b = points[j];
  for (const p of points.slice(i+1,j)) knownOnly(p,pointKeys);
  const width = b.x-a.x, height = b.y-a.y;
  const ease = x => direction === "In" ? 1-out(name,1-x)
    : direction === "Out" ? out(name,x)
    : x<.5 ? (1-out(name,1-2*x))/2 : (1+out(name,2*x-1))/2;
  const steps = { Quart: 4, Expo: 10, Elastic: 40, Circ: 16 }[name] ?? 1;
  const stops = name === "Bounce" ? [0,1/2.75,1.5/2.75,2/2.75,2.25/2.75,2.5/2.75,2.625/2.75,1] :
    Array.from({length:steps+1},(_,k) => (k/steps)**(name==="Circ" ? 3 : 1));
  const times = direction === "Out" ? stops : direction === "In" ? stops.map(x=>1-x).reverse()
    : [...stops.slice(1).map(x=>(1-x)/2).reverse(), ...stops.map(x=>(1+x)/2)];
  const result = times.map(t=>point(a.x+t*width,a.y+ease(t)*height));
  result[0] = { ...a };
  result[result.length-1] = { ...b };
  // Fit cubic segments with one-sided tangents at bounce impacts.
  for (let k=1;k<times.length;k++) {
    const l=times[k-1], r=times[k], d=(r-l)/3, h=Math.min(1e-6,d*.001);
    const p=result[k-1], q=result[k];
    p.th1=d*width; q.th0=-p.th1;
    p.tv1=d*height*(ease(l+h)-ease(l))/h;
    q.tv0=d*height*(ease(r-h)-ease(r))/h;
  }
  return [...points.slice(0,i),...result,...points.slice(j+1)];
}
