import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

/**
 * Subscribe to realtime changes on a table filtered by a column, and refetch
 * the matching rows. Returns { data, loading, error, refresh }.
 */
export function useRealtime<T extends { id: string }>(opts: {
  table: string;
  filterColumn?: string;
  filterValue?: string;
  enabled?: boolean;
  select?: string;
  orderBy?: { column: string; ascending?: boolean };
}) {
  const { table, filterColumn, filterValue, enabled = true, select = "*", orderBy } = opts;
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestVersion = useRef(0);

  async function refresh() {
    const version = ++requestVersion.current;
    try {
      let q = supabase.from(table).select(select);
      if (filterColumn && filterValue) q = q.eq(filterColumn, filterValue);
      if (orderBy) q = q.order(orderBy.column, { ascending: orderBy.ascending ?? true });
      const { data, error } = await q;
      if (version !== requestVersion.current) return;
      if (error) {
        setError(error.message);
      } else {
        setData((data as unknown as T[]) ?? []);
        setError(null);
      }
    } catch (err) {
      if (version !== requestVersion.current) return;
      setError(err instanceof Error ? err.message : "Unable to refresh data");
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!enabled || (filterColumn && !filterValue)) {
      requestVersion.current += 1;
      setData([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    void refresh();
    const channelName = `rt_${table}_${filterValue ?? "all"}`;
    const channel = supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table,
          ...(filterColumn && filterValue
            ? { filter: `${filterColumn}=eq.${filterValue}` }
            : {}),
        },
        () => void refresh()
      )
      .subscribe((status, err) => {
        if (status === "SUBSCRIBED") {
          void refresh();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error(`Realtime subscription ${channelName} ${status.toLowerCase()}`, err);
        }
      });

    function refreshWhenVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    document.addEventListener("visibilitychange", refreshWhenVisible);

    return () => {
      requestVersion.current += 1;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      void supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, filterColumn, filterValue, enabled, select]);

  return { data, loading, error, refresh };
}

export const useRealtimeQuery = useRealtime;
