import { describe, expect, it } from "vite-plus/test";
import type { SapDescriptionComponent, SapDescriptionParameter } from "../core/sapRpcTypes";
import { resolveDescriptionsBadge } from "./ClassOverviewPane";

const sampleComponents: readonly SapDescriptionComponent[] = [
  { kind: "METHOD", name: "EXECUTE", description: "Run", editable: true },
  { kind: "ATTRIBUTE", name: "MV_FLAG", description: "Flag", editable: true },
];

const sampleParameters: readonly SapDescriptionParameter[] = [
  { method: "EXECUTE", name: "IV_ID", direction: "IMPORTING", description: "ID", editable: true },
  { method: "EXECUTE", name: "EV_OK", direction: "EXPORTING", description: "OK", editable: true },
  { method: "EXECUTE", name: "RV_RC", direction: "RETURNING", description: "RC", editable: true },
];

describe("resolveDescriptionsBadge", () => {
  it("returns undefined when there are no pending changes and no loaded data", () => {
    expect(resolveDescriptionsBadge(0, null)).toBeUndefined();
    expect(resolveDescriptionsBadge(0, undefined)).toBeUndefined();
  });

  it("handles incomplete descriptions.state.data without components and/or parameters", () => {
    expect(resolveDescriptionsBadge(0, {})).toBe(0);
    expect(resolveDescriptionsBadge(0, { components: sampleComponents })).toBe(2);
    expect(resolveDescriptionsBadge(0, { parameters: sampleParameters })).toBe(3);
    expect(
      resolveDescriptionsBadge(0, {
        components: sampleComponents,
        parameters: sampleParameters,
      }),
    ).toBe(5);
  });

  it("prefers changedCount when local edits are present", () => {
    expect(resolveDescriptionsBadge(4, {})).toBe(4);
    expect(resolveDescriptionsBadge(1, null)).toBe(1);
  });
});
