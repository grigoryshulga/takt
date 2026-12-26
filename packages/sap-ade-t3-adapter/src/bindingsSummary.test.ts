import { describe, expect, it } from "vite-plus/test";
import {
  classifySapEnvironmentTone,
  enrichSapBindingsSummaryWithStorage,
  normalizeSapBindingsSummaryMap,
  normalizeSapEnvironmentTone,
} from "./bindingsSummary.ts";

describe("bindingsSummary", () => {
  it("classifies DEV, TEST/QAS, and PRD environment tones", () => {
    expect(classifySapEnvironmentTone({ system: "S4D", label: "Dev" })).toBe("dev");
    expect(classifySapEnvironmentTone({ system: "S4Q", label: "QAS" })).toBe("test");
    expect(classifySapEnvironmentTone({ system: "S4P", label: "Production" })).toBe("prd");
    expect(normalizeSapEnvironmentTone("qas")).toBe("test");
    expect(normalizeSapEnvironmentTone("PROD")).toBe("prd");
  });

  it("normalizes environmentTone and enriches missing lock telemetry from storage", async () => {
    const raw = {
      "/tmp/wt-1": { workspaceId: "wt:1", environmentTone: "qas" },
      "/tmp/wt-2": {
        workspaceId: "wt:2",
        environmentTone: "prod",
        lockCount: 1,
        heldLocks: ["CLAS ZCL_A", "CLAS ZCL_A"],
      },
    };
    const norm = normalizeSapBindingsSummaryMap(raw) as Record<string, Record<string, unknown>>;
    expect(norm["/tmp/wt-1"]?.environmentTone).toBe("test");
    expect(norm["/tmp/wt-2"]?.environmentTone).toBe("prd");
    expect(norm["/tmp/wt-2"]?.heldLocks).toEqual(["CLAS ZCL_A"]);

    const enriched = (await enrichSapBindingsSummaryWithStorage(raw, {
      get: (async () => ({ locks: [{ type: "CLAS", name: "ZCL_LOCKED" }] })) as never,
    })) as Record<string, Record<string, unknown>>;
    expect(enriched["/tmp/wt-1"]?.lockCount).toBe(1);
    expect(enriched["/tmp/wt-1"]?.heldLocks).toEqual(["CLAS ZCL_LOCKED"]);
    expect(enriched["/tmp/wt-2"]?.lockCount).toBe(1);
  });
});
