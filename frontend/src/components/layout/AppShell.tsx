import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";

import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { useAuthSession, useHealth, useLogin, useLogout } from "@/lib/hooks";
import { SyntheticBanner } from "../domain/SyntheticBanner";

const NAV = [
  { to: "/", label: "Runs", end: true },
  { to: "/models", label: "Models" },
  { to: "/tracker", label: "Tracker" },
  { to: "/drift", label: "Drift" },
  { to: "/integrations", label: "Integrations" },
  { to: "/predict", label: "Risk check" },
];

/** A new shell is a top bar. A sidebar is earned by more than about seven destinations. */
export function AppShell() {
  const health = useHealth();
  const session = useAuthSession();
  const login = useLogin();
  const logout = useLogout();
  const [showAuth, setShowAuth] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const nav = import.meta.env.DEV ? [...NAV, { to: "/design", label: "Design system" }] : NAV;

  const authRequired = Boolean(session.data?.auth_required);
  const authenticated = Boolean(session.data?.authenticated);

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-pill focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-ink focus:shadow-none focus:outline-none"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-(--z-sticky-nav) max-w-full overflow-hidden border-b border-rule bg-paper">
        <div className="container flex h-14 items-center gap-3 sm:gap-6">
          <NavLink to="/" aria-label="CI/CD Intelligence, home" className="shrink-0 font-display text-title font-medium text-ink no-underline">
            CI/CD Intelligence
          </NavLink>
          <nav aria-label="Main" className="-mx-2 flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    "inline-flex h-9 items-center rounded-pill px-3 text-sm font-medium whitespace-nowrap no-underline transition-colors duration-(--dur-micro) pointer-coarse:h-11",
                    isActive ? "bg-paper-3 text-ink" : "text-ink-2 hover:bg-paper-3 hover:text-ink",
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="hidden items-center gap-3 sm:flex">
            <p className="text-sm text-muted">
              {health.data ? (health.data.active_model ? `Active model ${health.data.active_model}` : "No active model") : ""}
            </p>
            {authRequired && (
              authenticated ? (
                <Button type="button" variant="quiet" onClick={() => logout.mutate()}>
                  Sign out
                </Button>
              ) : (
                <Button type="button" onClick={() => setShowAuth((s) => !s)}>
                  Operator sign in
                </Button>
              )
            )}
          </div>
        </div>
        {authRequired && !authenticated && showAuth && (
          <div className="border-t border-rule bg-paper-2 py-2.5">
            <form
              className="container flex flex-wrap items-center gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!tokenInput.trim()) return;
                login.mutate(tokenInput.trim(), {
                  onSuccess: () => {
                    setTokenInput("");
                    setShowAuth(false);
                  },
                });
              }}
            >
              <label htmlFor="operator-token" className="text-sm text-muted">
                Operator token
              </label>
              <input
                id="operator-token"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                className="h-9 w-56 rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
              />
              <Button type="submit" variant="primary" busy={login.isPending}>
                Sign in
              </Button>
              {login.isError && (
                <span role="alert" className="text-sm text-bad">
                  {login.error.message}
                </span>
              )}
            </form>
          </div>
        )}
      </header>
      <SyntheticBanner mode={health.data?.mode} connectedRepos={health.data?.connected_repos} />
      <main id="main-content" tabIndex={-1} className="container min-w-0 max-w-full py-8 focus:outline-none">
        <Outlet />
      </main>
    </>
  );
}
