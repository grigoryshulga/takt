import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import type { SapNewThreadRouteSearch } from "../sapAdePanels";

const SapNewThreadRoutePage = lazy(() =>
  import("../sapAdePanels").then((module) => ({ default: module.SapNewThreadRoutePage })),
);

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function validateSapNewSearch(search: Record<string, unknown>): SapNewThreadRouteSearch {
  const rawProjectId = optionalString(search.projectId);
  const trkorr = optionalString(search.trkorr);
  const jiraKey = optionalString(search.jiraKey);
  const jiraTitle = optionalString(search.jiraTitle);
  return {
    ...(rawProjectId ? { projectId: ProjectId.make(rawProjectId) } : {}),
    ...(trkorr ? { trkorr } : {}),
    ...(jiraKey ? { jiraKey } : {}),
    ...(jiraTitle ? { jiraTitle } : {}),
  };
}

function SapNewThreadRoute() {
  const search = Route.useSearch();
  return (
    <Suspense fallback={null}>
      <SapNewThreadRoutePage search={search} />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/sap/new")({
  validateSearch: validateSapNewSearch,
  component: SapNewThreadRoute,
});
