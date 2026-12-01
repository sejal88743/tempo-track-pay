import { createFileRoute, redirect } from "@tanstack/react-router";
import { createRouteMeta } from "@/lib/route-meta";

// Redirect to new worker page
export const Route = createFileRoute("/_worker/my")({
  head: () => ({
    meta: createRouteMeta(
      "My Attendance | Tempo Track Pay",
      "Review your recent attendance details and attendance-based pay information.",
    ),
  }),
  loader: () => {
    throw redirect({ to: "/worker" });
  },
  component: () => null,
});
