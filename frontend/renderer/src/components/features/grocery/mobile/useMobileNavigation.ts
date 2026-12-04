import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

interface BackEntry {
  id: string;
  onClose: () => void;
}

interface MobileNavContextValue {
  pushEntry: (id: string, onClose: () => void) => void;
  removeEntry: (id: string) => void;
  releaseEntryForNavigation: (id: string) => void;
  updateEntryCallback: (id: string, onClose: () => void) => void;
  handlePopState: () => boolean;
  triggerBack: () => boolean;
  hasActiveEntries: () => boolean;
}

const MobileNavContext = createContext<MobileNavContextValue | null>(null);

export function MobileNavProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const entriesRef = useRef<BackEntry[]>([]);
  const ignoreNextPopCountRef = useRef(0);

  const pushEntry = useCallback((id: string, onClose: () => void) => {
    const existingIdx = entriesRef.current.findIndex((e) => e.id === id);
    if (existingIdx !== -1) {
      entriesRef.current[existingIdx].onClose = onClose;
      return;
    }
    entriesRef.current.push({ id, onClose });
    try {
      window.history.pushState(
        { ...(window.history.state || {}), __mobileBackId: id },
        "",
        window.location.href,
      );
    } catch {
      // Ignore history push errors in restricted environments
    }
  }, []);

  const removeEntry = useCallback((id: string) => {
    const idx = entriesRef.current.findIndex((e) => e.id === id);
    if (idx === -1) return;
    entriesRef.current.splice(idx, 1);
    ignoreNextPopCountRef.current += 1;
    try {
      window.history.back();
    } catch {
      ignoreNextPopCountRef.current = Math.max(
        0,
        ignoreNextPopCountRef.current - 1,
      );
    }
  }, []);

  // A destination replaces the overlay's history entry; do not go back asynchronously.
  const releaseEntryForNavigation = useCallback((id: string) => {
    const idx = entriesRef.current.findIndex((entry) => entry.id === id);
    if (idx !== -1) entriesRef.current.splice(idx, 1);
  }, []);

  const updateEntryCallback = useCallback((id: string, onClose: () => void) => {
    const entry = entriesRef.current.find((e) => e.id === id);
    if (entry) {
      entry.onClose = onClose;
    }
  }, []);

  const handlePopState = useCallback((): boolean => {
    if (ignoreNextPopCountRef.current > 0) {
      ignoreNextPopCountRef.current -= 1;
      return true;
    }
    const top = entriesRef.current.pop();
    if (!top) {
      return false;
    }
    top.onClose();
    return true;
  }, []);

  const triggerBack = useCallback((): boolean => {
    const top = entriesRef.current.pop();
    if (!top) {
      return false;
    }
    ignoreNextPopCountRef.current += 1;
    top.onClose();
    try {
      window.history.back();
    } catch {
      ignoreNextPopCountRef.current = Math.max(
        0,
        ignoreNextPopCountRef.current - 1,
      );
    }
    return true;
  }, []);

  const hasActiveEntries = useCallback(
    () => entriesRef.current.length > 0,
    [],
  );

  const value = useMemo<MobileNavContextValue>(
    () => ({
      pushEntry,
      removeEntry,
      releaseEntryForNavigation,
      updateEntryCallback,
      handlePopState,
      triggerBack,
      hasActiveEntries,
    }),
    [
      pushEntry,
      removeEntry,
      releaseEntryForNavigation,
      updateEntryCallback,
      handlePopState,
      triggerBack,
      hasActiveEntries,
    ],
  );

  return React.createElement(
    MobileNavContext.Provider,
    { value },
    children,
  );
}

export function useMobileNav(): MobileNavContextValue | null {
  return useContext(MobileNavContext);
}

/**
 * Registers an open mobile sub-screen, drawer, or modal onto the mobile
 * navigation stack so hardware/gesture/browser Back closes it in LIFO order.
 * Safe no-op when rendered outside MobileNavProvider (e.g. isolated unit tests).
 */
export function useMobileBackEntry(
  isOpen: boolean,
  onClose: () => void,
  id: string,
): void {
  const ctx = useMobileNav();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!ctx) return;
    ctx.updateEntryCallback(id, () => onCloseRef.current());
  }, [ctx, id, onClose]);

  useEffect(() => {
    if (!ctx || !isOpen) return;
    ctx.pushEntry(id, () => onCloseRef.current());
    return () => {
      ctx.removeEntry(id);
    };
  }, [ctx, isOpen, id]);
}
