import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Table, TD, TH } from "@/components/ui/Table";
import { formatDateTime, formatPercent } from "@/lib/format";
import type {
  AlertDelivery,
  AvailableGitHubRepo,
  RepositoryCreateRequest,
  RepositoryIntegration,
  Workspace,
} from "@/lib/types";

interface IntegrationPanelProps {
  reposQuery: UseQueryResult<RepositoryIntegration[], Error>;
  alertsQuery: UseQueryResult<AlertDelivery[], Error>;
  workspaceData?: Workspace;
  availableReposQuery?: UseQueryResult<AvailableGitHubRepo[], Error>;
  canEdit: boolean;
  isBusy?: boolean;
  connectingRepoName?: string | null;
  syncingRepoId?: number | null;
  onAddRepo: (body: RepositoryCreateRequest) => void;
  onSyncRepo: (id: number) => void;
  onDeleteRepo: (id: number) => void;
}

export function IntegrationPanel({
  reposQuery,
  alertsQuery,
  workspaceData,
  availableReposQuery,
  canEdit,
  isBusy = false,
  connectingRepoName = null,
  syncingRepoId = null,
  onAddRepo,
  onSyncRepo,
  onDeleteRepo,
}: IntegrationPanelProps) {
  const [fullName, setFullName] = useState("");
  const [threshold, setThreshold] = useState("0.45");
  const [slackUrl, setSlackUrl] = useState("");
  const [discordUrl, setDiscordUrl] = useState("");
  const [postPrComment, setPostPrComment] = useState(false);
  const [copied, setCopied] = useState(false);
  const [secretVisible, setSecretVisible] = useState(false);
  const [secretCopied, setSecretCopied] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  useEffect(() => {
    if (reposQuery.data && reposQuery.data.length === 0 && canEdit) {
      setSetupOpen(true);
    }
  }, [reposQuery.data, canEdit]);

  const connectedRepos = reposQuery.data ?? [];
  const connectedNames = new Set(connectedRepos.map((r) => r.full_name.toLowerCase()));
  const maxRepos = workspaceData?.max_repos;
  const atRepoLimit = maxRepos !== undefined && connectedRepos.length >= maxRepos;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || atRepoLimit) return;
    const parsed = parseFloat(threshold);
    onAddRepo({
      full_name: fullName.trim(),
      alert_threshold: !isNaN(parsed) ? Math.max(0.01, Math.min(0.99, parsed)) : 0.5,
      slack_webhook_url: slackUrl.trim() || null,
      discord_webhook_url: discordUrl.trim() || null,
      post_pr_comment: postPrComment,
    });
    setFullName("");
    setSlackUrl("");
    setDiscordUrl("");
    setPostPrComment(false);
  };

  const rawWebhook = workspaceData?.webhook_url ?? "/api/webhooks/github";
  const webhookUrl = rawWebhook.startsWith("http")
    ? rawWebhook
    : typeof window !== "undefined"
      ? `${window.location.origin}${rawWebhook}`
      : rawWebhook;

  const copyWebhook = async () => {
    try {
      await navigator.clipboard?.writeText(webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  const copySecret = async () => {
    if (!workspaceData?.webhook_secret) return;
    try {
      await navigator.clipboard?.writeText(workspaceData.webhook_secret);
      setSecretCopied(true);
      setTimeout(() => setSecretCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <Panel title="Connected repositories" description="Repositories synced from GitHub Actions.">
        <DataState
          query={reposQuery}
          skeleton={<SkeletonRows rows={3} label="Loading repositories" />}
          isEmpty={(d) => d.length === 0}
          empty={
            <EmptyState
              title="No connected repositories"
              body="Open setup below to connect a GitHub repository or run the CLI sync command to import workflow runs."
            />
          }
        >
          {(repos) => (
            <>
              <div className="divide-y divide-rule sm:hidden">
                {repos.map((r) => (
                  <article key={r.id} className="py-3.5 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <span className="font-medium text-ink">{r.full_name}</span>
                      <span className="num font-outlier text-sm text-cool">
                        {r.alert_threshold !== null ? formatPercent(r.alert_threshold) : "Default"}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {r.has_slack_webhook && <Badge>Slack</Badge>}
                      {r.has_discord_webhook && <Badge>Discord</Badge>}
                      {r.post_pr_comment && <Badge>PR comment</Badge>}
                      {!r.has_slack_webhook && !r.has_discord_webhook && !r.post_pr_comment && (
                        <span className="text-sm text-muted">No alert channels</span>
                      )}
                    </div>
                    {canEdit && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          type="button"
                          busy={syncingRepoId === r.id}
                          onClick={() => onSyncRepo(r.id)}
                        >
                          Sync runs
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => onDeleteRepo(r.id)}>
                          Remove
                        </Button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <div className="hidden sm:block">
                <Table caption="Connected GitHub repositories and alert destinations">
                  <thead>
                    <tr>
                      <TH>Repository</TH>
                      <TH className="text-right">Threshold</TH>
                      <TH>Channels</TH>
                      <TH>Last synced</TH>
                      {canEdit && (
                        <TH className="text-right">
                          <span className="visually-hidden">Actions</span>
                        </TH>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {repos.map((r) => (
                      <tr key={r.id}>
                        <TD className="font-medium text-ink">{r.full_name}</TD>
                        <TD className="num text-right font-outlier text-cool">
                          {r.alert_threshold !== null ? formatPercent(r.alert_threshold) : "Default"}
                        </TD>
                        <TD>
                          <div className="flex flex-wrap gap-1.5">
                            {r.has_slack_webhook && <Badge>Slack</Badge>}
                            {r.has_discord_webhook && <Badge>Discord</Badge>}
                            {r.post_pr_comment && <Badge>PR comment</Badge>}
                            {!r.has_slack_webhook && !r.has_discord_webhook && !r.post_pr_comment && (
                              <span className="text-sm text-muted">None</span>
                            )}
                          </div>
                        </TD>
                        <TD className="num font-outlier text-ink-2">
                          {r.last_synced_at ? formatDateTime(r.last_synced_at) : "Never"}
                        </TD>
                        {canEdit && (
                          <TD className="text-right">
                            <span className="inline-flex gap-2">
                              <Button
                                type="button"
                                busy={syncingRepoId === r.id}
                                onClick={() => onSyncRepo(r.id)}
                              >
                                Sync runs
                              </Button>
                              <Button type="button" variant="quiet" onClick={() => onDeleteRepo(r.id)}>
                                Remove
                              </Button>
                            </span>
                          </TD>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </>
          )}
        </DataState>
      </Panel>

      <Panel title="Alert delivery log" description="Notifications recorded when live build risk exceeded the threshold.">
        <DataState
          query={alertsQuery}
          skeleton={<SkeletonRows rows={3} label="Loading alert deliveries" />}
          isEmpty={(d) => d.length === 0}
          empty={
            <EmptyState
              title="No alerts delivered yet"
              body="Alerts appear here when an incoming CI run scores at or above its configured threshold."
            />
          }
        >
          {(alerts) => (
            <Table caption="Recent threshold alert deliveries">
              <thead>
                <tr>
                  <TH>Run</TH>
                  <TH>Channel</TH>
                  <TH className="text-right">Risk</TH>
                  <TH className="text-right">Threshold</TH>
                  <TH>Status</TH>
                  <TH className="hidden sm:table-cell">Sent</TH>
                </tr>
              </thead>
              <tbody>
                {alerts.map((a) => (
                  <tr key={a.id}>
                    <TD>
                      <Link to={`/runs/${a.run_id}`} className="num font-outlier text-ink hover:underline">
                        #{a.run_id}
                      </Link>
                    </TD>
                    <TD className="text-ink-2">{a.channel}</TD>
                    <TD className="num text-right font-outlier text-cool">{formatPercent(a.probability)}</TD>
                    <TD className="num text-right font-outlier text-ink-2">{formatPercent(a.threshold_used)}</TD>
                    <TD>
                      <Badge tone={a.status === "sent" ? "ok" : a.status === "failed" ? "bad" : "neutral"}>
                        {a.status}
                      </Badge>
                    </TD>
                    <TD className="hidden num font-outlier text-ink-2 sm:table-cell">
                      {formatDateTime(a.created_at)}
                    </TD>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </DataState>
      </Panel>

      <Panel>
        <details open={setupOpen} onToggle={(e) => setSetupOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer text-sm font-medium text-ink">
            Connect a repository and webhook setup
          </summary>
          <div className="mt-4 divide-y divide-rule">
            <div className="pb-5">
              <h3 className="text-sm font-medium text-ink">GitHub webhook receiver</h3>
              <p className="mt-1 text-sm text-muted">
                Point repository <code className="text-ink">workflow_run</code> events here to score pending builds
                and record outcomes automatically. Content type <code className="text-ink">application/json</code>,
                signed with <code className="text-ink">X-Hub-Signature-256</code>.
              </p>
              <div className="mt-3 flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <code className="num max-w-full break-all rounded-pill border border-rule bg-paper-3 px-3 py-1.5 font-outlier text-sm text-ink">
                  {webhookUrl}
                </code>
                <Button type="button" variant="secondary" onClick={copyWebhook}>
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              {workspaceData?.webhook_secret && (
                <div className="mt-4 border-t border-rule pt-3">
                  <div className="text-sm text-muted">Webhook secret</div>
                  <div className="mt-2 flex min-w-0 max-w-full flex-wrap items-center gap-2">
                    <code className="num max-w-full break-all rounded-pill border border-rule bg-paper-3 px-3 py-1.5 font-outlier text-sm text-ink">
                      {secretVisible ? workspaceData.webhook_secret : "••••••••••••••••••••••••"}
                    </code>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setSecretVisible((v) => !v)}
                    >
                      {secretVisible ? "Hide" : "Reveal"}
                    </Button>
                    <Button type="button" variant="secondary" onClick={copySecret}>
                      {secretCopied ? "Copied" : "Copy"}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {canEdit && availableReposQuery && (
              <div className="py-5">
                <h3 className="text-sm font-medium text-ink">Import from GitHub</h3>
                <p className="mt-1 text-sm text-muted">
                  Connect one of your repositories in one click.{" "}
                  {maxRepos !== undefined && (
                    <>
                      Using <span className="num font-outlier text-ink">{connectedRepos.length}</span> of{" "}
                      <span className="num font-outlier text-ink">{maxRepos}</span> repository slots.
                    </>
                  )}
                </p>
                {atRepoLimit && (
                  <p role="status" className="mt-2 text-sm text-muted">
                    Repository limit reached ({maxRepos}/{maxRepos}). Remove a connected repository above to import another.
                  </p>
                )}
                <div className="mt-3">
                  <DataState
                    query={availableReposQuery}
                    skeleton={<SkeletonRows rows={3} label="Loading GitHub repositories" />}
                    isEmpty={(d) => d.length === 0}
                    empty={
                      <EmptyState
                        title="No GitHub repositories listed"
                        body="No recent repositories were returned for this account. Use the form below to connect by owner/name."
                      />
                    }
                  >
                    {(available) => (
                      <ul className="m-0 list-none divide-y divide-rule p-0">
                        {available.map((repo) => {
                          const isConnected = connectedNames.has(repo.full_name.toLowerCase());
                          return (
                            <li
                              key={repo.full_name}
                              className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-ink">{repo.full_name}</span>
                                  {repo.private && <Badge>Private</Badge>}
                                </div>
                                <p className="mt-0.5 text-xs text-muted">
                                  Default branch {repo.default_branch}
                                </p>
                              </div>
                              {isConnected ? (
                                <Badge tone="ok">Connected</Badge>
                              ) : (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  disabled={atRepoLimit || isBusy}
                                  busy={connectingRepoName === repo.full_name}
                                  onClick={() =>
                                    onAddRepo({
                                      full_name: repo.full_name,
                                      alert_threshold: 0.45,
                                      post_pr_comment: false,
                                    })
                                  }
                                >
                                  Connect
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </DataState>
                </div>
              </div>
            )}

            {canEdit && (
              <div className="pt-5">
                <h3 className="text-sm font-medium text-ink">Connect a repository</h3>
                <p className="mt-1 mb-4 text-sm text-muted">
                  Register a GitHub repository to backfill workflow history and route high-risk alerts.
                </p>
                {atRepoLimit && !availableReposQuery && (
                  <p role="status" className="mb-4 text-sm text-muted">
                    Repository limit reached ({maxRepos}/{maxRepos}). Remove a connected repository above to add another.
                  </p>
                )}
                <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="repo-full-name" className="block text-sm text-muted">
                      Repository (owner/name)
                    </label>
                    <input
                      id="repo-full-name"
                      type="text"
                      required
                      disabled={atRepoLimit}
                      placeholder="owner/repository"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink disabled:opacity-55 pointer-coarse:h-11"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-threshold" className="block text-sm text-muted">
                      Alert threshold (0.01 to 0.99)
                    </label>
                    <input
                      id="repo-threshold"
                      type="number"
                      min={0.01}
                      max={0.99}
                      step={0.01}
                      disabled={atRepoLimit}
                      value={threshold}
                      onChange={(e) => setThreshold(e.target.value)}
                      className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink disabled:opacity-55 pointer-coarse:h-11"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-slack" className="block text-sm text-muted">
                      Slack incoming webhook URL (optional)
                    </label>
                    <input
                      id="repo-slack"
                      type="url"
                      disabled={atRepoLimit}
                      placeholder="https://hooks.slack.com/services/..."
                      value={slackUrl}
                      onChange={(e) => setSlackUrl(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink disabled:opacity-55 pointer-coarse:h-11"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-discord" className="block text-sm text-muted">
                      Discord webhook URL (optional)
                    </label>
                    <input
                      id="repo-discord"
                      type="url"
                      disabled={atRepoLimit}
                      placeholder="https://discord.com/api/webhooks/..."
                      value={discordUrl}
                      onChange={(e) => setDiscordUrl(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink disabled:opacity-55 pointer-coarse:h-11"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-4 sm:col-span-2">
                    <label htmlFor="repo-pr-comment" className="flex items-center gap-2 text-sm text-ink-2">
                      <input
                        id="repo-pr-comment"
                        type="checkbox"
                        disabled={atRepoLimit}
                        checked={postPrComment}
                        onChange={(e) => setPostPrComment(e.target.checked)}
                        className="size-4 accent-accent"
                      />
                      Post risk summary comment on pull requests
                    </label>
                    <Button type="submit" variant="primary" disabled={atRepoLimit} busy={isBusy}>
                      Connect repository
                    </Button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </details>
      </Panel>
    </div>
  );
}
