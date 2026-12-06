import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { api } from "./api";
import type { WorkspaceScope } from "./types";

const STORAGE_KEY = "ci_intel_workspace_pref";

interface WorkspaceContextValue {
  workspace: WorkspaceScope;
  setWorkspace: (next: WorkspaceScope) => void;
  clearWorkspacePreference: () => void;
  hasUser: boolean;
  isAdmin: boolean;
  canOperateWorkspace: boolean;
}

const DEFAULT_CONTEXT: WorkspaceContextValue = {
  workspace: "public",
  setWorkspace: () => undefined,
  clearWorkspacePreference: () => undefined,
  hasUser: false,
  isAdmin: false,
  canOperateWorkspace: true,
};

const WorkspaceContext = createContext<WorkspaceContextValue>(DEFAULT_CONTEXT);

function readStoredPref(): WorkspaceScope | null {
  try {
    const val = window.sessionStorage.getItem(STORAGE_KEY);
    return val === "public" || val === "mine" ? val : null;
  } catch {
    return null;
  }
}

function writeStoredPref(next: WorkspaceScope | null) {
  try {
    if (next === null) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* sessionStorage unavailable */
  }
}

function parseScope(value: string | null): WorkspaceScope | null {
  return value === "public" || value === "mine" ? value : null;
}

/**
 * Resolves the active workspace ("public" showcase vs signed-in user's "mine" workspace),
 * keeping explicit switches synced with `?ws=` and sessionStorage across route changes.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const session = useQuery({ queryKey: ["auth", "session"], queryFn: api.authSession });
  const [params, setParams] = useSearchParams();
  const [pref, setPref] = useState<WorkspaceScope | null>(() => readStoredPref());

  const hasUser = Boolean(session.data?.user);
  const isAdmin = Boolean(session.data?.is_admin);
  const authRequired = Boolean(session.data?.auth_required);
  const authenticated = Boolean(session.data?.authenticated);

  const urlWs = parseScope(params.get("ws"));
  const workspace: WorkspaceScope = hasUser ? (urlWs ?? pref ?? "mine") : "public";

  useEffect(() => {
    if (hasUser && urlWs && urlWs !== pref) {
      setPref(urlWs);
      writeStoredPref(urlWs);
    }
  }, [hasUser, urlWs, pref]);

  const setWorkspace = useCallback(
    (next: WorkspaceScope) => {
      setPref(next);
      writeStoredPref(next);
      setParams(
        (prev) => {
          const copy = new URLSearchParams(prev);
          copy.set("ws", next);
          return copy;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const clearWorkspacePreference = useCallback(() => {
    setPref(null);
    writeStoredPref(null);
    setParams(
      (prev) => {
        if (!prev.has("ws")) return prev;
        const copy = new URLSearchParams(prev);
        copy.delete("ws");
        return copy;
      },
      { replace: true },
    );
  }, [setParams]);

  const canOperateWorkspace =
    workspace === "mine" ? hasUser : !authRequired || (authenticated && (!hasUser || isAdmin));

  return (
    <WorkspaceContext.Provider
      value={{
        workspace,
        setWorkspace,
        clearWorkspacePreference,
        hasUser,
        isAdmin,
        canOperateWorkspace,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  return useContext(WorkspaceContext);
}
