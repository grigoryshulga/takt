import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapAdvancedSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage section="advanced" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/advanced")({
  component: SapAdvancedSettingsRoute,
});
