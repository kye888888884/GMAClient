import { createContext } from "react";
import type { ResourceRef } from "./types";

// Kept until the lazy tab has loaded its list and selected the requested item.
export const GmaOpenContext = createContext<{
  request: ResourceRef | null;
  complete: (request: ResourceRef) => void;
} | null>(null);
