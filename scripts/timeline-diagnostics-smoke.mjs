import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GmlParserManager,
  filterTimelineMomentDiagnostics
} from "../project/gmlParserManager.js";
import {
  analyzeTimelineOrder,
  createTimelineSymbolCache
} from "../src/utils/timelineAnalyzer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const yypPath = path.resolve(__dirname, "../../YoYoYo_GM.yyp");

const [{ GameMakerProject }, parser] = await Promise.all([
  import("@bscotch/gamemaker-project"),
  import("@bscotch/gml-parser")
]);
const project = await GameMakerProject.open(yypPath);
const analyzer = await parser.analyzeProject(project);

async function rawDiagnostics(relativeId, code) {
  const source = { id: relativeId, kind: "script", asset: "TimelineSmoke" };
  analyzer.setFile(source, code);
  analyzer.analyze();
  return parser.fileDiagnostics(analyzer, relativeId);
}

const normal0Id = "timelines/Smoke/moment_0.gml";
const normal10Id = "timelines/Smoke/moment_10.gml";
const normal0Raw = await rawDiagnostics(normal0Id, "a = 1;");
const normal10Raw = await rawDiagnostics(normal10Id, "a += 1;");
const undeclaredCodes = [...new Set([
  ...normal0Raw.map((item) => String(item.code || "")),
  ...normal10Raw.map((item) => String(item.code || ""))
].filter(Boolean))];

const manager = new GmlParserManager(() => yypPath);
const normal0 = await manager.diagnose({ relativePath: normal0Id, code: "a = 1;" });
const normal10 = await manager.diagnose({ relativePath: normal10Id, code: "a += 1;" });
if (normal0.length !== 0 || normal10.length !== 0) {
  throw new Error(`Normal timeline diagnostics should be 0, got 0=${JSON.stringify(normal0)}, 10=${JSON.stringify(normal10)}`);
}

const reverse0Id = "timelines/Smoke/moment_0.gml";
const reverse10Id = "timelines/Smoke/moment_10.gml";
const reverse0 = await manager.diagnose({ relativePath: reverse0Id, code: "a += 1;" });
const reverse10 = await manager.diagnose({ relativePath: reverse10Id, code: "a = 1;" });
if (reverse0.length !== 0 || reverse10.length !== 0) {
  throw new Error(`Parser false positives should be filtered before analyzer, got 0=${JSON.stringify(reverse0)}, 10=${JSON.stringify(reverse10)}`);
}

const orderWarnings = analyzeTimelineOrder([
  { moment: 0, code: "a += 1;" },
  { moment: 10, code: "a = 1;" }
], createTimelineSymbolCache());
const aWarnings = orderWarnings.filter((warning) => warning.variable === "a");
if (aWarnings.length !== 1 || aWarnings[0].moment !== 0 || aWarnings[0].line !== 1) {
  throw new Error(`Reverse initialization should warn only at Moment 0 line 1, got ${JSON.stringify(orderWarnings)}`);
}

const syntaxId = "timelines/Smoke/moment_0.gml";
const syntax = await manager.diagnose({ relativePath: syntaxId, code: "if (a == 1 {" });
const syntaxErrors = syntax.filter((item) => item.severity === "error");
if (syntaxErrors.length === 0 || syntaxErrors.every((item) => item.code !== "syntax")) {
  throw new Error(`Syntax errors should remain, got ${JSON.stringify(syntax)}`);
}

const rawSyntax = await rawDiagnostics(syntaxId, "if (a == 1 {");
const filteredSyntax = filterTimelineMomentDiagnostics(syntaxId, rawSyntax);
if (filteredSyntax.some((item) => item.code === "syntax") !== true) {
  throw new Error(`Timeline syntax filter should preserve syntax diagnostics, got ${JSON.stringify(filteredSyntax)}`);
}

console.log(JSON.stringify({
  parserUndeclaredCodes: undeclaredCodes,
  normal0DiagnosticCount: normal0.length,
  normal10DiagnosticCount: normal10.length,
  reverseOrderWarningCount: aWarnings.length,
  reverseMoment: aWarnings[0]?.moment,
  syntaxErrorCount: syntaxErrors.length,
  syntaxCodes: syntaxErrors.map((item) => item.code)
}, null, 2));
