"use client";
import { useEffect } from "react";

/** On the sign-in page: drop cached inspection pages so a shared device never shows another user's pages. */
export function ClearOfflinePages() {
  useEffect(() => {
    navigator.serviceWorker?.controller?.postMessage("clear-pages");
  }, []);
  return null;
}
