"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

const ADVANCED_DATA_STORAGE_KEY = "vault-eng-advanced-data";

interface PreferencesContextValue {
  advancedData: boolean;
  mounted: boolean;
  setAdvancedData: (next: boolean) => void;
  toggleAdvancedData: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue>({
  advancedData: false,
  mounted: false,
  setAdvancedData: () => {},
  toggleAdvancedData: () => {},
});

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [advancedData, setAdvancedDataState] = useState<boolean>(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(ADVANCED_DATA_STORAGE_KEY);
      if (stored === "true") {
        setAdvancedDataState(true);
      } else {
        setAdvancedDataState(false);
      }
    } catch {
      setAdvancedDataState(false);
    }
    setMounted(true);
  }, []);

  const setAdvancedData = useCallback((next: boolean) => {
    setAdvancedDataState(next);
    try {
      window.localStorage.setItem(
        ADVANCED_DATA_STORAGE_KEY,
        next ? "true" : "false",
      );
    } catch {
      // Ignora erro caso localStorage esteja indisponível
    }
  }, []);

  const toggleAdvancedData = useCallback(() => {
    setAdvancedDataState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          ADVANCED_DATA_STORAGE_KEY,
          next ? "true" : "false",
        );
      } catch {
        // Ignora erro caso localStorage esteja indisponível
      }
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ advancedData, mounted, setAdvancedData, toggleAdvancedData }),
    [advancedData, mounted, setAdvancedData, toggleAdvancedData],
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

export function useAdvancedData(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
