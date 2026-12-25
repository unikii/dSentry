import { createContext, useContext } from "react";
import type { UserResponse } from "@/client";

export interface AuthContextValue {
  token: string | null;
  user: UserResponse | null;
  ready: boolean;
  signIn: (token: string, user: UserResponse) => void;
  signOut: (opts?: { revokeServer?: boolean }) => void;
  setUser: (user: UserResponse) => void;
  refreshUser: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  token: null,
  user: null,
  ready: false,
  signIn: () => {},
  signOut: () => {},
  setUser: () => {},
  refreshUser: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}
