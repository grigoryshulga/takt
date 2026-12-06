import { createFileRoute } from "@tanstack/react-router";

import { SapSettingsRoutePage } from "../sapAde";

export const Route = createFileRoute("/_chat/settings/sap")({
  component: SapSettingsRoutePage,
});
