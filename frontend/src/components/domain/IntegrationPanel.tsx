import { useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Table, TD, TH } from "@/components/ui/Table";
import { formatDateTime, formatPercent } from "@/lib/format";
import type { AlertDelivery, RepositoryCreateRequest, RepositoryIntegration } from "@/lib/types";
import type { UseQueryResult } from "@tanstack/react-query";

interface IntegrationPanelProps {
  reposQuery: UseQueryResult<RepositoryIntegration[], Error>;
  alertsQuery: UseQueryResult<AlertDelivery[], Error>;
  canEdit: boolean;
  isBusy?: boolean;
  syncingRepoId?: number | null;
  onAddRepo: (body: RepositoryCreateRequest) => void;
  onSyncRepo: (id: number) => void;
  onDeleteRepo: (id: number) => void;
}

export function IntegrationPanel({
  reposQuery,
  alertsQuery,
  canEdit,
  isBusy = false,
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return;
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

  const webhookUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/webhooks/github` : "/api/webhooks/github";

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <Panel
        title="GitHub webhook receiver"
        description="Point repository workflow_run events here to score pending builds and record outcomes automatically."
      >
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-3">
          <code className="num max-w-full break-all rounded-pill border border-rule bg-paper-3 px-3 py-1.5 font-outlier text-sm text-ink">
            {webhookUrl}
          </code>
          <span className="text-sm text-muted">
            Content type application/json, signed with X-Hub-Signature-256.
          </span>
        </div>
      </Panel>

      {canEdit && (
        <Panel
          title="Connect a repository"
          description="Register a GitHub repository to backfill workflow history and route high-risk alerts."
        >
          <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="repo-full-name" className="block text-sm text-muted">
                Repository (owner/name)
              </label>
              <input
                id="repo-full-name"
                type="text"
                required
                placeholder="owner/repository"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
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
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
              />
            </div>
            <div>
              <label htmlFor="repo-slack" className="block text-sm text-muted">
                Slack incoming webhook URL (optional)
              </label>
              <input
                id="repo-slack"
                type="url"
                placeholder="https://hooks.slack.com/services/..."
                value={slackUrl}
                onChange={(e) => setSlackUrl(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
              />
            </div>
            <div>
              <label htmlFor="repo-discord" className="block text-sm text-muted">
                Discord webhook URL (optional)
              </label>
              <input
                id="repo-discord"
                type="url"
                placeholder="https://discord.com/api/webhooks/..."
                value={discordUrl}
                onChange={(e) => setDiscordUrl(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 sm:col-span-2">
              <label htmlFor="repo-pr-comment" className="flex items-center gap-2 text-sm text-ink-2">
                <input
                  id="repo-pr-comment"
                  type="checkbox"
                  checked={postPrComment}
                  onChange={(e) => setPostPrComment(e.target.checked)}
                  className="size-4 accent-accent"
                />
                Post risk summary comment on pull requests
              </label>
              <Button type="submit" variant="primary" busy={isBusy}>
                Connect repository
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <Panel title="Connected repositories" description="Repositories synced from GitHub Actions.">
        <DataState
          query={reposQuery}
          skeleton={<SkeletonRows rows={3} label="Loading repositories" />}
          isEmpty={(d) => d.length === 0}
          empty={
            <EmptyState
              title="No connected repositories"
              body="Connect a GitHub repository above or run the CLI sync command to import real workflow runs."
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
                    <TD className="num font-outlier text-ink">#{a.run_id}</TD>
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
    </div>
  );
}
