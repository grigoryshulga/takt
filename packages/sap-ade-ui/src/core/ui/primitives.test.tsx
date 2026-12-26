import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { TestSapHostProvider } from "../../host/testHost.test-util";
import { cellText, emptyCell } from "../models";
import { SapAlert, shouldAutoDismissSapAlert } from "./SapAlert";
import { SapBadge } from "./SapBadge";
import { SapButton } from "./SapButton";
import { SapCheckbox, SapSwitch } from "./SapCheckbox";
import { SapConfirmDialog } from "./SapConfirmDialog";
import { SapInput, SapTextarea } from "./SapInput";
import { SapModal } from "./SapModal";
import { SapObjectIcon } from "./SapObjectIcon";
import { SapSelect } from "./SapSelect";
import { SapTabs } from "./SapTabs";
import { SapTargetBadge } from "./SapTargetBadge";
import { SapTooltip } from "./SapTooltip";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);

describe("foundation primitives", () => {
  it("keeps empty table cell as ASCII dash and renders clean DEV/TEST/PRD target badges without client or QAS", () => {
    expect(emptyCell).toBe("-");
    expect(cellText(null)).toBe("-");
    const html = render(
      <>
        <SapTargetBadge profile={{ system: "QAS", client: "219", label: "QAS 219" }} />
        <SapTargetBadge profile={{ system: "PRD", client: "319", label: "PRD" }} />
        <SapObjectIcon type="CLAS" />
      </>,
    );
    expect(html).toContain("TEST");
    expect(html).toContain("PRD");
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("219");
    expect(html).not.toContain("319");
  });

  it("delegates host-owned controls through SapHostProvider and requires provider", () => {
    const html = render(
      <>
        <SapButton variant="accent">Publish</SapButton>
        <SapBadge variant="success">OK</SapBadge>
        <SapTooltip label="Tip">
          <span>X</span>
        </SapTooltip>
        <SapTabs
          ariaLabel="Tabs"
          items={[{ id: "a", label: "A" }]}
          onValueChange={() => {}}
          value="a"
        />
        <SapModal onOpenChange={() => {}} open title="M">
          Body
        </SapModal>
        <SapConfirmDialog
          confirmLabel="OK"
          description="Sure?"
          onConfirm={() => {}}
          onOpenChange={() => {}}
          open
          title="C"
        />
        <SapInput defaultValue="v" />
        <SapTextarea defaultValue="t" />
        <SapSelect defaultValue="x" options={[{ value: "x", label: "X" }]} />
        <SapCheckbox checked onCheckedChange={() => {}} label="Chk" />
        <SapSwitch checked onCheckedChange={() => {}} label="Sw" />
      </>,
    );
    expect(html).toContain('data-slot="sap-button"');
    expect(html).toContain('data-slot="sap-select"');
    expect(html).toContain('data-slot="sap-checkbox"');
    expect(html).toContain('data-slot="sap-switch"');
    expect(() => renderRaw(<SapInput defaultValue="x" />)).toThrow();
    expect(() =>
      renderRaw(<SapTabs ariaLabel="Tabs" items={[]} onValueChange={() => {}} value="a" />),
    ).toThrow();
  });

  it("renders SapAlert dismiss control and forbids auto-dismiss for danger tone", () => {
    const html = render(
      <SapAlert onDismiss={() => {}} title="Err" tone="danger">
        Fail
      </SapAlert>,
    );
    expect(html).toContain('data-slot="sap-alert-dismiss"');
    expect(
      shouldAutoDismissSapAlert({ tone: "danger", onDismiss: () => {}, autoDismissMs: 4000 }),
    ).toBe(false);
    expect(
      shouldAutoDismissSapAlert({ tone: "success", onDismiss: () => {}, autoDismissMs: 4000 }),
    ).toBe(true);
  });
});
