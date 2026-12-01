import { createFileRoute, redirect } from "@tanstack/react-router";
import { isAdminLoggedIn } from "@/lib/store";
import { createRouteMeta } from "@/lib/route-meta";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: createRouteMeta(
      "Tempo Track Pay | Staff Attendance and Pay",
      "Manage daily attendance, tempo assignments, salaries, advances, and leave records for your transport team.",
    ),
  }),
  loader: () => {
    throw redirect({ to: "/login" });
  },
  component: () => null,
});
