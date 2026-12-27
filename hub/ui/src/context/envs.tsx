import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { getEnvs } from "@/client";
import { EnvsContext, type ServerEnvs } from "@/context/envs-context";
import { unwrap } from "@/lib/api";
import { storageGet, storageSet } from "@/lib/storage";

const ENVS_KEY = "dsentry.envs";

function loadCached(): ServerEnvs | null {
  try {
    const raw = storageGet(ENVS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { envs?: ServerEnvs } | ServerEnvs;
    const envs = "envs" in parsed && parsed.envs ? parsed.envs : (parsed as ServerEnvs);
    return typeof envs?.run_mode === "string" ? envs : null;
  } catch {
    return null;
  }
}

export function EnvsProvider({ children }: { children: ReactNode }) {
  const [envs, setEnvs] = useState<ServerEnvs | null>(loadCached);
  const [loading, setLoading] = useState(() => loadCached() === null);

  const refresh = useCallback(async () => {
    try {
      const e = await unwrap(getEnvs());
      storageSet(ENVS_KEY, JSON.stringify({ at: Date.now(), envs: e }));
      setEnvs(e);
      return e;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ envs, loading, refresh }), [envs, loading, refresh]);
  return <EnvsContext.Provider value={value}>{children}</EnvsContext.Provider>;
}
