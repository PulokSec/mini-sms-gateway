"use client";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState } from "react";

type LiveState = "connecting" | "live" | "offline";
const LiveContext = createContext<LiveState>("connecting");
export const useLive = () => useContext(LiveContext);

/**
 * One EventSource for the whole app. Each server event invalidates the cached
 * queries; invalidation is throttled so a 10k campaign (hundreds of events per
 * second) costs at most ~1 refetch per second per visible query.
 */
export function LiveUpdates({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>("connecting");

  useEffect(() => {
    const es = new EventSource("/api/admin/stream");
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const touchedIds = new Set<string>();

    const flush = () => {
      pending = false;
      qc.invalidateQueries({ queryKey: ["messages"] });
      qc.invalidateQueries({ queryKey: ["tenants"] });
      touchedIds.forEach((id) => qc.invalidateQueries({ queryKey: ["message", id] }));
      touchedIds.clear();
    };

    es.onopen = () => setState("live");
    es.onerror = () => setState("offline"); // EventSource reconnects by itself
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data) as { id?: string };
        if (ev.id) touchedIds.add(ev.id);
      } catch { /* ignore keep-alives */ }
      if (!pending) {
        pending = true;
        timer = setTimeout(flush, 1000);
      }
    };
    return () => { es.close(); if (timer) clearTimeout(timer); };
  }, [qc]);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}
