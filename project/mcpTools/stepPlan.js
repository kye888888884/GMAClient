import { z } from "zod";
import { tool } from "./registry.js";

export const stepPlanTool = tool(
  "step_plan",
  "3단계 이상 복잡한 작업의 진행 체크리스트를 갱신한다. 단순 작업·질문에는 생략한다.",
  {
    steps: z.array(z.strictObject({
      title: z.string().trim().min(1).max(60),
      status: z.enum(["pending", "in_progress", "done", "skipped"])
    })).min(1).max(8)
  },
  null,
  (ctx, { steps }) => {
    ctx.onStepPlan?.(steps);
    return { ok: true, count: steps.length };
  }
);
