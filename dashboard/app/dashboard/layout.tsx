import type { Metadata } from "next";
import { LiveUpdates } from "@/lib/live";
import { Sidebar } from "../components";

export const metadata: Metadata = {
  title: { default: "Dashboard", template: "%s · Mini SMS Gateway" },
  description: "Operations console: messages, tenant balances, live delivery, analytics and load testing.",
};

// The console: sidebar + one live SSE stream. The homepage (/) stays a plain landing page.
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <LiveUpdates>
      <div className="shell">
        <Sidebar />
        <main className="content">{children}</main>
      </div>
    </LiveUpdates>
  );
}
