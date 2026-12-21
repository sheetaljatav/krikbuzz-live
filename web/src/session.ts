import { useSyncExternalStore } from "react";
import { getSession, onSession } from "./api.ts";

export const useSession = () => useSyncExternalStore(onSession, getSession);
