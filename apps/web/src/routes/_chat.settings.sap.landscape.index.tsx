import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapLandscapeSettingsRoute() {
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage section="landscape" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/landscape/")({
  component: SapLandscapeSettingsRoute,
});
