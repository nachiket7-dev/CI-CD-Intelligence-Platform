import { useState } from "react";
import { NavLink, Outlet, useLocation, useSearchParams } from "react-router-dom";

import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { useAuthSession, useHealth, useLogin, useLogout } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { SyntheticBanner } from "../domain/SyntheticBanner";

const NAV = [
  { to: "/", label: "Overview", end: true },
  { to: "/runs", label: "Runs" },
  { to: "/predict", label: "Risk check" },
  { to: "/monitor", label: "Monitor" },
  { to: "/models", label: "Models" },
];

/** A new shell is a top bar. A sidebar is earned by more than about seven destinations. */
export function AppShell() {
  const health = useHealth();
  const session = useAuthSession();
  const login = useLogin();
  const logout = useLogout();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { workspace, setWorkspace, hasUser } = useWorkspace();

  const [showAuth, setShowAuth] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const nav = import.meta.env.DEV ? [...NAV, { to: "/design", label: "Design system" }] : NAV;

  const authRequired = Boolean(session.data?.auth_required);
  const authenticated = Boolean(session.data?.authenticated);
  const githubOAuthEnabled = Boolean(session.data?.github_oauth_enabled);
  const user = session.data?.user ?? null;
  const hasOperatorSession = authRequired && authenticated && !user;
  const showAdminOverride = searchParams.get("admin") === "1";
  const showLegacyTokenAuth = (!githubOAuthEnabled && authRequired) || showAdminOverride;

  const nextTarget =
    location.pathname === "/" && !location.search
      ? "/monitor?tab=integrations"
      : `${location.pathname}${location.search}`;
  const loginHref = `/api/auth/github/login?next=${encodeURIComponent(nextTarget)}`;

  const activeModelText = health.data
    ? health.data.active_model
      ? `Active model ${health.data.active_model}`
      : "No active model"
    : "";

  const showUtilityStrip = Boolean(
    activeModelText || user || githubOAuthEnabled || showLegacyTokenAuth || hasOperatorSession,
  );

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-pill focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-ink focus:shadow-none focus:outline-none"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-(--z-sticky-nav) max-w-full overflow-x-clip border-b border-rule bg-paper">
        <div className="container flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 xl:h-14 xl:flex-nowrap xl:gap-x-6 xl:py-0">
          <NavLink
            to={hasUser ? `/?ws=${workspace}` : "/"}
            aria-label="CI/CD Intelligence, home"
            className="order-1 shrink-0 font-display text-title font-medium text-ink no-underline"
          >
            CI/CD Intelligence
          </NavLink>
          <nav
            aria-label="Main"
            className="order-3 flex w-full flex-wrap items-center gap-1 border-t border-rule pt-2 sm:order-2 sm:w-auto sm:flex-1 sm:border-t-0 sm:pt-0 xl:flex-none xl:shrink-0 xl:flex-nowrap"
          >
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={hasUser ? `${item.to}?ws=${workspace}` : item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    "inline-flex h-9 items-center rounded-pill px-2.5 text-sm font-medium whitespace-nowrap no-underline transition-colors duration-(--dur-micro) sm:px-3 pointer-coarse:h-11",
                    isActive ? "bg-paper-3 text-ink" : "text-ink-2 hover:bg-paper-3 hover:text-ink",
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          {showUtilityStrip && (
            <div
              className={cn(
                "order-2 flex flex-wrap items-center gap-2 sm:order-3 sm:w-full sm:justify-between sm:border-t sm:border-rule sm:pt-2 xl:w-auto xl:shrink-0 xl:justify-end xl:border-t-0 xl:pt-0",
                user || hasOperatorSession
                  ? "w-full justify-between border-t border-rule pt-2"
                  : "ml-auto justify-end sm:ml-0",
              )}
            >
              {activeModelText && (
                <p className={cn("hidden truncate text-xs text-muted sm:block xl:text-sm", user && "sm:hidden 2xl:block")}>
                  {activeModelText}
                </p>
              )}
              {user ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div role="group" aria-label="Workspace" className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={workspace === "public"}
                      onClick={() => setWorkspace("public")}
                      className={cn(
                        "inline-flex h-9 items-center rounded-pill px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--dur-micro) pointer-coarse:h-11",
                        workspace === "public"
                          ? "bg-accent-soft text-accent"
                          : "text-ink-2 hover:bg-paper-3 hover:text-ink active:bg-paper",
                      )}
                    >
                      Public showcase
                    </button>
                    <button
                      type="button"
                      aria-pressed={workspace === "mine"}
                      onClick={() => setWorkspace("mine")}
                      className={cn(
                        "inline-flex h-9 items-center rounded-pill px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--dur-micro) pointer-coarse:h-11",
                        workspace === "mine"
                          ? "bg-accent-soft text-accent"
                          : "text-ink-2 hover:bg-paper-3 hover:text-ink active:bg-paper",
                      )}
                    >
                      My workspace
                    </button>
                  </div>
                  <span className="max-w-36 truncate text-sm text-ink-2">@{user.login}</span>
                  <Button type="button" variant="quiet" onClick={() => logout.mutate()}>
                    Sign out
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {githubOAuthEnabled && !user && (
                    <a
                      href={loginHref}
                      className="inline-flex h-9 items-center justify-center rounded-pill border border-rule-2 px-3 text-sm font-medium whitespace-nowrap text-ink no-underline transition-colors duration-(--dur-micro) hover:bg-paper-3 active:bg-paper sm:px-3.5 pointer-coarse:h-11"
                    >
                      Sign in with GitHub
                    </a>
                  )}
                  {hasOperatorSession ? (
                    <>
                      <span className="text-xs text-muted sm:text-sm">Operator session</span>
                      <Button type="button" variant="quiet" onClick={() => logout.mutate()}>
                        Sign out
                      </Button>
                    </>
                  ) : (
                    showLegacyTokenAuth && (
                      <Button type="button" onClick={() => setShowAuth((s) => !s)}>
                        Operator sign in
                      </Button>
                    )
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {showLegacyTokenAuth && !authenticated && showAuth && (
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
      <SyntheticBanner
        mode={health.data?.mode}
        connectedRepos={health.data?.connected_repos}
        workspace={workspace}
      />
      <main id="main-content" tabIndex={-1} className="container min-w-0 max-w-full py-8 focus:outline-none">
        <Outlet />
      </main>
    </>
  );
}
