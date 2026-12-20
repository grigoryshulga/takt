import { createFileRoute, Outlet } from "@tanstack/react-router";

function SapSettingsLayoutRoute() {
  return <Outlet />;
}

export const Route = createFileRoute("/_chat/settings/sap")({
  component: SapSettingsLayoutRoute,
});
