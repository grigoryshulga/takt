import { describe, expect, it } from "vite-plus/test";

import { parseSapTransportIssueUrl, SAP_TRANSPORT_SYNTHETIC_HOST } from "./sapTransportIssueUrl";

describe("parseSapTransportIssueUrl", () => {
  it("reads the scope and request out of the tracker's synthetic URL", () => {
    expect(
      parseSapTransportIssueUrl("https://sap-transport.local/transport/sap-dev-100/DEVK900102"),
    ).toEqual({ scope: "sap-dev-100", trkorr: "DEVK900102" });
    expect(
      parseSapTransportIssueUrl("https://SAP-TRANSPORT.local/transport/SAP-DEV-100/devk900102/"),
    ).toEqual({ scope: "sap-dev-100", trkorr: "DEVK900102" });
    expect(
      parseSapTransportIssueUrl("http://sap-transport.local/transport/sap-dev-200/DEVK900101"),
    ).toEqual({ scope: "sap-dev-200", trkorr: "DEVK900101" });
    expect(
      parseSapTransportIssueUrl(
        `https://${SAP_TRANSPORT_SYNTHETIC_HOST}/transport/${encodeURIComponent("sap dev")}/${encodeURIComponent("DEVK900102")}`,
      ),
    ).toEqual({ scope: "sap dev", trkorr: "DEVK900102" });
  });

  it("leaves ordinary tracker links alone", () => {
    for (const url of [
      "https://github.com/owner/repo/issues/7",
      "https://gitlab.example.com/team/takt/-/work_items/67",
      "https://example.atlassian.net/browse/SUP-12",
      "https://sap-transport.example/transport/sap-dev-100/DEVK900102",
    ]) {
      expect(parseSapTransportIssueUrl(url)).toBeNull();
    }
  });

  it("rejects anything that is not a request path on the synthetic host", () => {
    for (const url of [
      null,
      undefined,
      "",
      "not a url",
      "javascript:alert(1)",
      "sap://transport/DEVK900102",
      "https://sap-transport.local/",
      "https://sap-transport.local/issues/67",
      "https://sap-transport.local/transport/sap-dev-100",
      "https://sap-transport.local/transport/sap-dev-100/DEVK900102/extra",
      "https://sap-transport.local/transport//DEVK900102",
      "https://sap-transport.local/transport/sap-dev-100/%E0%A4%A",
    ]) {
      expect(parseSapTransportIssueUrl(url)).toBeNull();
    }
  });
});
