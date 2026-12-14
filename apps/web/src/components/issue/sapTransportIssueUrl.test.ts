import { describe, expect, it } from "vite-plus/test";

import { parseSapTransportIssueUrl, SAP_TRANSPORT_SYNTHETIC_HOST } from "./sapTransportIssueUrl";

describe("parseSapTransportIssueUrl", () => {
  it("reads the scope and request out of the tracker's synthetic URL", () => {
    expect(
      parseSapTransportIssueUrl("https://sap-transport.local/transport/ewm-dev-100/EWDK917424"),
    ).toEqual({ scope: "ewm-dev-100", trkorr: "EWDK917424" });
    expect(
      parseSapTransportIssueUrl("https://SAP-TRANSPORT.local/transport/EWM-DEV-100/ewdk917424/"),
    ).toEqual({ scope: "ewm-dev-100", trkorr: "EWDK917424" });
    expect(
      parseSapTransportIssueUrl("http://sap-transport.local/transport/erp-dev-100/RD0K9A4WTT"),
    ).toEqual({ scope: "erp-dev-100", trkorr: "RD0K9A4WTT" });
    expect(
      parseSapTransportIssueUrl(
        `https://${SAP_TRANSPORT_SYNTHETIC_HOST}/transport/${encodeURIComponent("ewm dev")}/${encodeURIComponent("EWDK917424")}`,
      ),
    ).toEqual({ scope: "ewm dev", trkorr: "EWDK917424" });
  });

  it("leaves ordinary tracker links alone", () => {
    for (const url of [
      "https://github.com/owner/repo/issues/7",
      "https://gl.sdvor.com/sap-agent-tools/takt/-/work_items/67",
      "https://example.atlassian.net/browse/SUP-12",
      "https://sap-transport.example/transport/ewm-dev-100/EWDK917424",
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
      "sap://transport/EWDK917424",
      "https://sap-transport.local/",
      "https://sap-transport.local/issues/67",
      "https://sap-transport.local/transport/ewm-dev-100",
      "https://sap-transport.local/transport/ewm-dev-100/EWDK917424/extra",
      "https://sap-transport.local/transport//EWDK917424",
      "https://sap-transport.local/transport/ewm-dev-100/%E0%A4%A",
    ]) {
      expect(parseSapTransportIssueUrl(url)).toBeNull();
    }
  });
});
