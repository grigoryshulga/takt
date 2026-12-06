import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap")({
  component: SapSettingsRoute,
});
