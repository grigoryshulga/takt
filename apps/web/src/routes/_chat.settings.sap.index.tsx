import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/sap/")({
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/settings/sap/landscape",
      search,
      replace: true,
    });
  },
});
