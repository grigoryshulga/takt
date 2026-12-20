import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const SapSettingsRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapSettingsRoutePage })),
);

function SapProfileSettingsRoute() {
  const { profileId } = Route.useParams();
  return (
    <Suspense fallback={null}>
      <SapSettingsRoutePage profileId={profileId} section="landscape" />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/settings/sap/landscape/profiles/$profileId")({
  component: SapProfileSettingsRoute,
});
