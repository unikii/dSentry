import { createContext, useContext } from "react";
import type { EnvsResponse } from "@/client";

export type ServerEnvs = EnvsResponse;

export interface EnvsContextValue {
  envs: ServerEnvs | null;
  loading: boolean;
  refresh: () => Promise<ServerEnvs | null>;
}

export const EnvsContext = createContext<EnvsContextValue>({
  envs: null,
  loading: true,
  refresh: async () => null,
});

export function useEnvs() {
  return useContext(EnvsContext);
}
