// oxlint-disable effecttsgo/node-builtin-import -- Reads committed golden wire snapshots from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  definitionFields,
  initialColumns,
  keyFieldNames,
  memberParameters,
  members,
  normalizeSapObjectDetails,
  normalizeTableDocument,
  overviewInterfaces,
  overviewMetadata,
  overviewRelations,
  returnedFields,
  type ClassOverview,
  type TableSnapshot,
} from "./models.ts";
import type { SapObjectDetails } from "./sapRpcTypes.ts";

const FIXTURE_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "sap-ade-t3-adapter",
  "src",
  "__fixtures__",
  "golden-wire",
);

function readGoldenData<T>(fileName: string): T {
  const envelope = JSON.parse(
    NodeFS.readFileSync(NodePath.join(FIXTURE_DIR, fileName), "utf8"),
  ) as { readonly response: { readonly data: T } };
  return envelope.response.data;
}

describe("sap-ade-ui golden wire parsers (#160, #146)", () => {
  it("parses CL_ABAP_TYPEDESCR top-level parameters[] into every documented public method (#146)", () => {
    const overview = readGoldenData<ClassOverview>("clas-overview.json");
    const meta = overviewMetadata(overview);
    expect(meta.isAbstract).toBe(true);
    expect(meta.isFinal).toBe(false);
    expect(overviewInterfaces(overview)).toEqual([]);
    expect(overviewRelations(overview, "CLAS").provided).toBe(true);

    const parsedMembers = members(overview);
    expect(parsedMembers.filter((m) => m.kind === "METHOD")).toHaveLength(13);

    expect(memberParameters(overview, "DESCRIBE_BY_DATA")).toEqual([
      { name: "P_DATA", description: "Field" },
      { name: "P_DESCR_REF", description: "Reference to description object" },
    ]);
    expect(memberParameters(overview, "DESCRIBE_BY_NAME")).toEqual([
      { name: "P_DESCR_REF", description: "Reference to description object" },
      { name: "P_NAME", description: "Type name" },
      { name: "TYPE_NOT_FOUND", description: "Type with name p_name could not be found" },
    ]);

    const methodsWithParams = (overview.methods ?? []).filter(
      (method) => memberParameters(overview, method.name).length > 0,
    );
    expect(methodsWithParams.length).toBe(12);
    expect(memberParameters(overview, "CLASS_CONSTRUCTOR")).toEqual([]);
  });

  it("parses IF_SERIALIZABLE_OBJECT and IF_HTTP_CLIENT golden wire overviews", () => {
    const marker = readGoldenData<ClassOverview>("intf-overview-marker.json");
    expect(overviewRelations(marker, "INTF").provided).toBe(true);
    expect(marker.methods ?? []).toHaveLength(0);

    const http = readGoldenData<ClassOverview>("intf-overview-methods.json");
    expect((http.methods ?? []).length).toBe(18);
    expect(memberParameters(http, "SEND").length).toBeGreaterThan(0);
    expect(memberParameters(http, "RECEIVE").length).toBeGreaterThan(0);
  });

  it("normalizes DDIC objectDetails golden wire snapshots across DOMA, DTEL, STRU, TABL, and TTYP", () => {
    const expectedKinds: ReadonlyArray<readonly [string, string]> = [
      ["ddic-doma.json", "DOMA"],
      ["ddic-dtel.json", "DTEL"],
      ["ddic-stru.json", "STRU"],
      ["ddic-tabl-details.json", "TABL"],
      ["ddic-ttyp.json", "TTYP"],
    ];

    for (const [fileName, expectedKind] of expectedKinds) {
      const raw = readGoldenData<SapObjectDetails>(fileName);
      const normalized = normalizeSapObjectDetails(raw);
      expect(normalized.name.length, fileName).toBeGreaterThan(0);
      expect(normalized.ddic?.kind, fileName).toBe(expectedKind);
    }
  });

  it("parses T000, E070, and E071 table data golden wire snapshots", () => {
    for (const fileName of ["ddic-tabl-data.json", "cts-e070-data.json", "cts-e071-data.json"]) {
      const snapshot = readGoldenData<TableSnapshot>(fileName);
      expect(definitionFields(snapshot).length, fileName).toBeGreaterThan(0);
      expect(returnedFields(snapshot).length, fileName).toBeGreaterThan(0);
      expect(keyFieldNames(snapshot).length, fileName).toBeGreaterThan(0);
      expect(initialColumns(snapshot).length, fileName).toBeGreaterThan(0);
    }

    const doc = normalizeTableDocument({ table: "T000" }, "view-t000");
    expect(doc.tableName).toBe("T000");
    expect(doc.viewId).toBe("view-t000");
  });
});
