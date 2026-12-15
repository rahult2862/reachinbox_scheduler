"use client";

import { api, errorMessage } from '@/lib/api';
import type { EmailMessage } from '@/lib/types';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { ComposeModal } from '@/components/compose-modal';
import { EmailTable } from '@/components/email-table';
import { RequireAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { TextInput } from '@/components/ui/field';
import { Spinner } from '@/components/ui/states';

type View = 'scheduled' | 'sent';

export default function DashboardPage() {
  const [view, setView] = useState<View>('scheduled');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [rows, setRows] = useState<EmailMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const load = async () => {
      try {
        if (view === 'scheduled') {
          const [scheduled, sending] = await Promise.all([
            api.listEmails({ status: 'scheduled', query: debouncedQuery, pageSize: 50, signal: controller.signal }),
            api.listEmails({ status: 'sending', query: debouncedQuery, pageSize: 50, signal: controller.signal }),
          ]);
          setRows([...scheduled.items, ...sending.items].sort((a, b) =>
            new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
          ));
        } else {
          const [sent, failed] = await Promise.all([
            api.listEmails({ status: 'sent', query: debouncedQuery, pageSize: 50, signal: controller.signal }),
            api.listEmails({ status: 'failed', query: debouncedQuery, pageSize: 50, signal: controller.signal }),
          ]);
          setRows([...sent.items, ...failed.items].sort((a, b) =>
            new Date(b.sentAt || b.scheduledAt).getTime() - new Date(a.sentAt || a.scheduledAt).getTime(),
          ));
        }
      } catch (caught) {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(errorMessage(caught));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [view, debouncedQuery, refreshKey]);

  return (
    <RequireAuth>
      <AppShell>
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.16em] text-copper">Campaign activity</p>
            <h1 className="mt-2 font-display text-4xl text-ink">Your email queue</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">Schedule campaigns and follow each recipient through delivery.</p>
          </div>
          <Button onClick={() => setComposeOpen(true)}>Compose new email</Button>
        </section>
        <section className="mt-8 rounded-3xl border border-line bg-card shadow-card">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-4 sm:px-6">
            <div className="flex rounded-full bg-paper p-1" role="tablist" aria-label="Email status">
              {(['scheduled', 'sent'] as const).map((tab) => (
                <button key={tab} type="button" role="tab" aria-selected={view === tab}
                  onClick={() => setView(tab)}
                  className={`rounded-full px-4 py-2 text-sm font-semibold capitalize ${view === tab ? 'bg-ink text-white' : 'text-muted hover:text-ink'}`}>
                  {tab === 'sent' ? 'Sent & failed' : 'Scheduled'}
                </button>
              ))}
            </div>
            <div className="ml-auto flex min-w-[230px] items-center gap-3">
              <TextInput aria-label="Search emails" placeholder="Search recipient or subject" value={query} onChange={(event) => setQuery(event.target.value)} />
              {loading ? <Spinner label="Loading" /> : null}
            </div>
          </div>
          {error ? <p className="px-6 pt-4 text-sm text-danger" role="alert">{error}</p> : null}
          <EmailTable mode={view} rows={rows} loading={loading} error={error} onRetry={() => setRefreshKey((n) => n + 1)} />
        </section>
        <ComposeModal open={composeOpen} onClose={() => setComposeOpen(false)} onScheduled={() => {
          setView('scheduled'); setRefreshKey((n) => n + 1); setComposeOpen(false);
        }} />
      </AppShell>
    </RequireAuth>
  );
}
