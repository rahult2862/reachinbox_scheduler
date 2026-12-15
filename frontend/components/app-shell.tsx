"use client";

import { api, errorMessage } from "@/lib/api";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "./auth-provider";
import { useToast } from "./ui/toast";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const toast = useToast();
  const pathname = usePathname();
  const [slackLabel, setSlackLabel] = useState("Slack");

  useEffect(() => {
    let cancelled = false;
    api
      .slackStatus()
      .then((status) => {
        if (cancelled) return;
        setSlackLabel(status.connected ? status.workspaceName || "Slack connected" : "Slack off");
      })
      .catch(() => {
        if (!cancelled) setSlackLabel("Slack");
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  async function onLogout() {
    try {
      await logout();
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-line/80 bg-paper/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-3 sm:px-6">
          <Link href="/" className="font-display text-2xl text-ink">
            ReachInbox
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            <NavLink href="/" active={pathname === "/"}>
              Emails
            </NavLink>
            <NavLink href="/settings" active={pathname === "/settings"}>
              Settings
            </NavLink>
            <a href={api.queueDashboardUrl()} className="rounded-full px-3 py-1.5 text-muted hover:bg-black/5 hover:text-ink">
              Queues
            </a>
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <Link href="/settings" className="hidden rounded-full border border-line bg-card px-3 py-1 text-xs font-semibold text-muted sm:inline">
              {slackLabel}
            </Link>
            {user ? (
              <div className="flex items-center gap-3">
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt="" className="h-9 w-9 rounded-full object-cover" />
                ) : (
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-sm font-semibold text-white">
                    {user.name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="hidden leading-tight sm:block">
                  <div className="text-sm font-semibold text-ink">{user.name}</div>
                  <div className="text-xs text-muted">{user.email}</div>
                </div>
                <button type="button" onClick={() => void onLogout()} className="rounded-full px-3 py-1.5 text-sm font-semibold text-ink hover:bg-black/5">
                  Log out
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}

function NavLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} className={`rounded-full px-3 py-1.5 ${active ? "bg-ink text-white" : "text-muted hover:bg-black/5 hover:text-ink"}`}>
      {children}
    </Link>
  );
}
