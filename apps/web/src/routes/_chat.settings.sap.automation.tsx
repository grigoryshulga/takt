import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapAutomationSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage section="automation" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/automation")({
  component: SapAutomationSettingsRoute,
});
