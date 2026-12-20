import { performance } from "node:perf_hooks";
import {
  analyzeTimelineOrder,
  createTimelineSymbolCache
} from "../src/utils/timelineAnalyzer.js";

const focused = [
  { moment: 0, code: "a += 1;" },
  { moment: 10, code: "a = 1;" },
  { moment: 20, code: "hp -= 1;" }
];

const warnings = analyzeTimelineOrder(focused, createTimelineSymbolCache());
const aWarnings = warnings.filter((warning) => warning.variable === "a");
const hpWarnings = warnings.filter((warning) => warning.variable === "hp");
if (aWarnings.length !== 1 || aWarnings[0].moment !== 0 || aWarnings[0].initializedAt !== 10) {
  throw new Error(`Expected one a warning at Moment 0 initialized at 10, got ${JSON.stringify(warnings)}`);
}
if (hpWarnings.length !== 0) {
  throw new Error(`External hp variable was incorrectly flagged: ${JSON.stringify(hpWarnings)}`);
}

const dummy = Array.from({ length: 200 }, (_, index) => ({
  moment: index,
  code: index === 0 ? "value = 1;" : `other_value_${index} = ${index};`
}));
const start = performance.now();
const dummyWarnings = analyzeTimelineOrder(dummy, createTimelineSymbolCache());
const elapsedMs = performance.now() - start;
if (elapsedMs >= 10) {
  throw new Error(`200-moment analysis exceeded 10ms: ${elapsedMs.toFixed(3)}ms`);
}

console.log(JSON.stringify({
  focusedWarningCount: aWarnings.length,
  externalHpWarningCount: hpWarnings.length,
  dummyWarningCount: dummyWarnings.length,
  elapsedMs: Number(elapsedMs.toFixed(3))
}, null, 2));
