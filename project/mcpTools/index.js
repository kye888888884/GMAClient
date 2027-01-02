import { loadTools } from "./toolGroups.js";
import { validateTool } from "./validation.js";
import { playTool } from "../agentPlaytest.js";
import { overview, declarations } from "./registry.js";
import { gamePlanUpdate } from "./gamePlan.js";
import { dependencyGraph } from "./dependencyGraph.js";

import { resources } from "./resources.js";
import { assetTools } from "./assetTools.js";
import { codeTools } from "./codeTools.js";
import { sequenceTools } from "./sequenceTools.js";
import { roomTools } from "./roomTools.js";

import { model3dTools } from "./model3dTools.js";
import { shaderPreviewTools } from "./shaderPreview.js";
import { stepPlanTool } from "./stepPlan.js";
import { mathEvalTool } from "./mathEval.js";

export const tools = [overview, loadTools, stepPlanTool, mathEvalTool, dependencyGraph, validateTool, playTool, gamePlanUpdate, ...resources, ...codeTools, ...assetTools, ...sequenceTools, ...roomTools, ...model3dTools, ...shaderPreviewTools];
export const functionDeclarations = declarations(tools);
export const registry = new Map(tools.map(tool => [tool.name, tool]));
