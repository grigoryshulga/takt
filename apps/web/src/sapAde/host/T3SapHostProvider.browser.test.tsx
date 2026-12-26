import { useSapHost } from "@sap-ade/ui/host";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { TooltipProvider } from "../../components/ui/tooltip";
import { T3SapHostProvider } from "./T3SapHostProvider";

function HostProbe({ onClick }: { readonly onClick: () => void }) {
  const host = useSapHost();
  const { Button, Badge } = host.controls;
  return (
    <div data-env={host.environment.environmentId ?? ""}>
      <Badge variant="secondary">DEV</Badge>
      <Button onClick={onClick} size="xs">
        Run
      </Button>
    </div>
  );
}

describe("T3SapHostProvider", () => {
  it("provides upstream controls, environment scope, and reuseIfPresent merging", async () => {
    const onClick = vi.fn();
    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider environmentId="env-host-1">
          <T3SapHostProvider reuseIfPresent>
            <HostProbe onClick={onClick} />
          </T3SapHostProvider>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    expect(screen.container.querySelector('[data-env="env-host-1"]')).not.toBeNull();
    expect(screen.container.textContent).toContain("DEV");
    await userEvent.click(screen.container.querySelector("button")!);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
