import { createContext, useContext } from "react";

export type NavSide = "left" | "right";

export interface PrefsContextValue {
  navSide: NavSide;
  navSlim: boolean;
  setNavSide: (side: NavSide) => void;
  setNavSlim: (slim: boolean) => void;
}

export const PrefsContext = createContext<PrefsContextValue>({
  navSide: "left",
  navSlim: false,
  setNavSide: () => {},
  setNavSlim: () => {},
});

export function usePrefs() {
  return useContext(PrefsContext);
}
