import { overview, declarations } from "./registry.js";
import { gamePlanUpdate } from "./gamePlan.js";

import { resources } from "./resources.js";
import { assetTools } from "./assetTools.js";
import { codeTools } from "./codeTools.js";
import { sequenceTools } from "./sequenceTools.js";
import { roomTools } from "./roomTools.js";

import { model3dTools } from "./model3dTools.js";

export const tools = [overview, gamePlanUpdate, ...resources, ...codeTools, ...assetTools, ...sequenceTools, ...roomTools, ...model3dTools];
export const functionDeclarations = declarations(tools);
export const registry = new Map(tools.map(tool => [tool.name, tool]));
