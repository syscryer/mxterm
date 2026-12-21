import { useSyncExternalStore } from "react";
import { getLanguage, subscribeLanguage } from "./language";

export function useLanguage() {
  return useSyncExternalStore(subscribeLanguage, getLanguage);
}
