import { createFileRoute, redirect } from "@tanstack/react-router";
import { createRouteMeta } from "@/lib/route-meta";

// Old _worker layout is no longer used.
// Workers now go to /worker (src/routes/worker.tsx)
export const Route = createFileRoute("/_worker")({
  head: () => ({
    meta: createRouteMeta(
      "Worker Attendance | Tempo Track Pay",
      "Access worker attendance tools and personal attendance records.",
    ),
  }),
  loader: () => {
    throw redirect({ to: "/worker" });
  },
  component: () => null,
});
