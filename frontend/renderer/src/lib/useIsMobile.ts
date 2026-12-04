import { useState, useEffect } from "react";

export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 768;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 768px)");

    const updateMatches = () => {
      setIsMobile(window.innerWidth < 768);
    };

    updateMatches();
    media.addEventListener("change", updateMatches);
    window.addEventListener("resize", updateMatches);

    // Clean up any legacy sticky key that disabled mobile view
    try {
      localStorage.removeItem("branchwise_grocery_display_mode");
    } catch {
      // ignore
    }

    return () => {
      media.removeEventListener("change", updateMatches);
      window.removeEventListener("resize", updateMatches);
    };
  }, []);

  return isMobile;
}
