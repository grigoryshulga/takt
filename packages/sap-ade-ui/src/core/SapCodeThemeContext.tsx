import type { ThemesType } from "@pierre/diffs";
import { createContext, useContext, type ReactNode } from "react";

export const DEFAULT_SAP_CODE_THEMES: ThemesType = {
  dark: "pierre-dark",
  light: "pierre-light",
};

const SapCodeThemeContext = createContext<ThemesType>(DEFAULT_SAP_CODE_THEMES);

export function SapCodeThemeProvider(props: {
  readonly value: ThemesType;
  readonly children: ReactNode;
}) {
  return (
    <SapCodeThemeContext.Provider value={props.value}>
      {props.children}
    </SapCodeThemeContext.Provider>
  );
}

export function useSapCodeThemes(): ThemesType {
  return useContext(SapCodeThemeContext);
}
