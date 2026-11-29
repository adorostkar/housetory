import * as React from "react";

interface ShellState {
  /** The phone layout with the room rail (below the desktop breakpoint). */
  compact: boolean;
  /** The rail lies over the page until one choice is made. It is not remembered. */
  railOpen: boolean;
  setRailOpen: (open: boolean) => void;
}

const ShellContext = React.createContext<ShellState | null>(null);

export const ShellProvider = ShellContext.Provider;

/** Null outside the app shell, for example in tests that render one page. */
export function useShell(): ShellState | null {
  return React.useContext(ShellContext);
}
