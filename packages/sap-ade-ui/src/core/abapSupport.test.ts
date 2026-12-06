import { getFiletypeFromFileName } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

describe("ABAP highlighting without a second highlighter engine", () => {
  it("maps abapGit compound filenames to the native abap lexer", () => {
    expect(getFiletypeFromFileName("zcl_test.clas.abap")).toBe("abap");
    expect(getFiletypeFromFileName("zrep.prog.abap")).toBe("abap");
    expect(getFiletypeFromFileName("zcl_test.clas.locals_imp.abap")).toBe("abap");
  });

  it("keeps non-ABAP SAP files on their own languages", () => {
    expect(getFiletypeFromFileName("transfer.json")).toBe("json");
    expect(getFiletypeFromFileName("notes.txt")).toBe("text");
  });
});
