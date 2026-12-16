import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapLocksStatusResult } from "../core/sapRpcTypes";
import { Sm12LockBadge, resolveSm12LockOwnership } from "./Sm12LockBadge";

const OWN_LOCK_STATUS: SapLocksStatusResult = {
  env: "DEV",
  system: "DEV",
  client: "100",
  objectType: "CLAS",
  objectName: "ZCL_ORDER_PROCESSOR",
  supported: true,
  locked: true,
  ownership: "own_sap_gui",
  ownLock: true,
  foreignLock: false,
  owner: "DEV_USER",
  transaction: "SE24",
  since: "14:12",
  lockObject: "LIMU METH ZCL_ORDER_PROCESSOR",
};

const FOREIGN_LOCK_STATUS: SapLocksStatusResult = {
  env: "DEV",
  system: "DEV",
  client: "100",
  objectType: "CLAS",
  objectName: "ZCL_ORDER_PROCESSOR",
  supported: true,
  locked: true,
  ownership: "foreign",
  ownLock: false,
  foreignLock: true,
  owner: "A.PETROV",
  transaction: "SE80",
  since: "13:45",
  lockObject: "R3TR CLAS ZCL_ORDER_PROCESSOR",
};

describe("Sm12LockBadge", () => {
  it("returns null when unlocked, unsupported, or ownership is none", () => {
    expect(resolveSm12LockOwnership(null)).toBe("none");
    expect(
      resolveSm12LockOwnership({
        ...OWN_LOCK_STATUS,
        locked: false,
        ownership: "none",
        ownLock: false,
      }),
    ).toBe("none");

    const unlockedHtml = renderToStaticMarkup(
      <Sm12LockBadge
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
        status={{ ...OWN_LOCK_STATUS, locked: false, ownership: "none", ownLock: false }}
      />,
    );
    expect(unlockedHtml).toBe("");

    const unsupportedHtml = renderToStaticMarkup(
      <Sm12LockBadge
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
        status={{ ...OWN_LOCK_STATUS, supported: false }}
      />,
    );
    expect(unsupportedHtml).toBe("");
  });

  it("renders own SAP GUI lock pill and popover without client mandant or thick left borders", () => {
    const html = renderToStaticMarkup(
      <Sm12LockBadge
        defaultOpen
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
        status={OWN_LOCK_STATUS}
      />,
    );

    expect(html).toContain('data-lock-ownership="own_sap_gui"');
    expect(html).toContain("Заблокировано вами · SE24");
    expect(html).toContain("Заблокировано вашей сессией в SAP GUI");
    expect(html).toContain("SE24");
    expect(html).toContain("LIMU METH ZCL_ORDER_PROCESSOR");
    expect(html).toContain("14:12");
    expect(html).toContain("DEV");
    expect(html).toContain("Закройте режим редактирования в SAP GUI перед активацией из Takt.");
    expect(html).not.toContain("100");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("renders foreign SM12 lock pill and popover with owner, activation warning, and no client mandant", () => {
    const html = renderToStaticMarkup(
      <Sm12LockBadge
        defaultOpen
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
        status={FOREIGN_LOCK_STATUS}
      />,
    );

    expect(html).toContain('data-lock-ownership="foreign"');
    expect(html).toContain("Заблокировано · A.PETROV");
    expect(html).toContain("Заблокировано другим пользователем (SM12)");
    expect(html).toContain("A.PETROV");
    expect(html).toContain("SE80");
    expect(html).toContain("13:45");
    expect(html).toContain("DEV");
    expect(html).toContain("Активация заблокирована до снятия блокировки");
    expect(html).not.toContain("100");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
    expect(html).toContain("dropdown-glass");
    expect(html).not.toContain("shadow-lg");
    expect(html).not.toContain("animate-spin");
  });
});
