"use client";

import { api, errorMessage, onUnauthorized } from "@/lib/api";
import type { SessionUser } from "@/lib/types";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ScreenLoading } from "./ui/states";
import { LoginScreen } from "./login-screen";

type Status = "loading" | "ready" | "guest" | "error";

interface AuthContextValue {
  user: SessionUser | null;
  status: Status;
  error: string | null;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const next = await api.me();
      setUser(next);
      setStatus(next ? "ready" : "guest");
    } catch (caught) {
      setUser(null);
      setError(errorMessage(caught));
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void refresh();
    return onUnauthorized(() => {
      setUser(null);
      setStatus("guest");
    });
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
    setStatus("guest");
  }, []);

  const value = useMemo(() => ({ user, status, error, refresh, logout }), [user, status, error, refresh, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { status, error, refresh } = useAuth();
  if (status === "loading") return <ScreenLoading label="Checking your session" />;
  if (status === "error") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
        <h1 className="font-display text-4xl text-ink">ReachInbox is offline</h1>
        <p className="mt-3 max-w-md text-sm leading-6 text-muted">{error}</p>
        <button type="button" onClick={() => void refresh()} className="mt-6 rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white">
          Retry
        </button>
      </div>
    );
  }
  if (status === "guest") return <LoginScreen />;
  return children;
}
