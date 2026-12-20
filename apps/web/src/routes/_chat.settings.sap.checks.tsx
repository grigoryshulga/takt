import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapChecksSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage section="checks" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/checks")({
  component: SapChecksSettingsRoute,
});
