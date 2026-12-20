import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapReportingSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage section="reporting" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/reporting")({
  component: SapReportingSettingsRoute,
});
