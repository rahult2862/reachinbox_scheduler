"use client";

import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { RequireAuth } from '@/components/auth-provider';
import { SenderForm } from '@/components/sender-form';
import { api, errorMessage } from '@/lib/api';
import type { Sender, SlackStatus } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { EmptyState, Spinner } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast';

export default function SettingsPage() {
  const toast = useToast();
  const [senders, setSenders] = useState<Sender[]>([]);
  const [slack, setSlack] = useState<SlackStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [senderRows, slackStatus] = await Promise.all([api.listSenders(), api.slackStatus()]);
      setSenders(senderRows); setSlack(slackStatus);
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  async function disconnectSlack() {
    setPending(true);
    try { await api.disconnectSlack(); setSlack({ connected: false }); toast('Slack disconnected.'); }
    catch (caught) { toast(errorMessage(caught), 'error'); }
    finally { setPending(false); }
  }

  return <RequireAuth><AppShell>
    <div>
      <p className="text-sm font-semibold uppercase tracking-[0.16em] text-copper">Workspace</p>
      <h1 className="mt-2 font-display text-4xl text-ink">Settings</h1>
      <p className="mt-2 text-sm text-muted">Manage the sender accounts and Slack workspace used by your campaigns.</p>
    </div>
    {error ? <p className="mt-5 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">{error} <button className="ml-2 underline" onClick={() => void refresh()}>Retry</button></p> : null}
    <section className="mt-8 rounded-3xl border border-line bg-card p-6 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-display text-2xl text-ink">Ethereal senders</h2><p className="mt-1 text-sm text-muted">Credentials are encrypted before they are saved.</p></div>
        {loading ? <Spinner label="Loading settings" /> : null}
      </div>
      <div className="mt-5">
        {senders.length ? <div className="divide-y divide-line">{senders.map((sender) => <div key={sender.id} className="flex flex-wrap items-center gap-3 py-4">
          <div className="min-w-0 flex-1"><p className="font-semibold text-ink">{sender.fromName}</p><p className="text-sm text-muted">{sender.fromEmail} · {sender.smtpHost}:{sender.smtpPort}</p></div>
          <StatusBadge status={sender.active ? 'sent' : 'failed'} />
          <Button variant="secondary" disabled={pending} onClick={async () => {
            setPending(true); try { const result = await api.testSender(sender.id); toast(result.ok ? 'SMTP connection verified.' : result.error || 'Sender check failed.', result.ok ? 'ok' : 'error'); }
            catch (caught) { toast(errorMessage(caught), 'error'); } finally { setPending(false); }
          }}>Test connection</Button>
        </div>)}</div> : <EmptyState title="No senders connected" body="Add an Ethereal test sender to schedule your first campaign." />}
      </div>
      <div className="mt-4 rounded-2xl border border-line bg-paper/50 p-4"><SenderForm onCreated={(sender) => { setSenders((current) => [sender, ...current]); }} /></div>
    </section>
    <section className="mt-6 rounded-3xl border border-line bg-card p-6 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="font-display text-2xl text-ink">Slack notifications</h2><p className="mt-1 text-sm text-muted">Get one notification when a sender fills its hourly quota.</p></div>
        <StatusBadge status={slack?.connected ? 'sent' : 'scheduled'} />
      </div>
      <p className="mt-3 text-sm text-muted">{slack?.connected ? `Connected to ${slack.workspaceName || 'your Slack workspace'}.` : 'No Slack workspace connected.'}</p>
      <div className="mt-5 flex gap-2">
        {slack?.connected ? <Button variant="secondary" disabled={pending} onClick={() => void disconnectSlack()}>{pending ? 'Disconnecting…' : 'Disconnect Slack'}</Button>
          : <a href={api.slackConnectUrl()} className="inline-flex items-center justify-center rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-white hover:bg-black">Connect Slack</a>}
        <a href={api.queueDashboardUrl()} className="inline-flex items-center justify-center rounded-full border border-line px-4 py-2.5 text-sm font-semibold text-ink hover:bg-paper">Open queue dashboard</a>
      </div>
    </section>
  </AppShell></RequireAuth>;
}
