import { createFileRoute, redirect } from "@tanstack/react-router";
import { setAdminLoggedIn } from "@/lib/store";
import { createRouteMeta } from "@/lib/route-meta";

export const Route = createFileRoute("/logout")({
  head: () => ({
    meta: createRouteMeta(
      "Admin Logout | Tempo Track Pay",
      "End the current administrator session for Tempo Track Pay.",
    ),
  }),
  loader: () => {
    if (typeof window !== "undefined") setAdminLoggedIn(false);
    throw redirect({ to: "/login" });
  },
  component: () => null,
});
