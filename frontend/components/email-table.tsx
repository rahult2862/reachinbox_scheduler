"use client";

import { formatTimestamp } from "@/lib/format";
import type { EmailMessage } from "@/lib/types";
import { StatusBadge } from "./ui/badge";
import { EmptyState, ErrorState, TableSkeleton } from "./ui/states";

export function EmailTable({
  mode,
  rows,
  loading,
  error,
  onRetry,
}: {
  mode: "scheduled" | "sent";
  rows: EmailMessage[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading && rows.length === 0) {
    return (
      <div aria-busy="true" aria-live="polite">
        <p className="sr-only">Loading emails</p>
        <TableSkeleton />
      </div>
    );
  }

  if (error && rows.length === 0) return <ErrorState message={error} onRetry={onRetry} />;

  if (rows.length === 0) {
    return (
      <EmptyState
        title={mode === "scheduled" ? "Nothing is queued" : "No sent mail yet"}
        body={
          mode === "scheduled"
            ? "Scheduled messages show up here with the time the worker should send them. Compose a campaign to fill the queue."
            : "Delivered and failed messages appear here after the worker finishes them. Failures stay listed so you can read the error."
        }
      />
    );
  }

  const timeHeader = mode === "scheduled" ? "Scheduled time" : "Sent time";

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">Email</th>
            <th scope="col" className="px-4 py-3 font-semibold">Subject</th>
            <th scope="col" className="px-4 py-3 font-semibold">{timeHeader}</th>
            <th scope="col" className="px-4 py-3 font-semibold">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const when = mode === "scheduled" ? row.scheduledAt : row.sentAt || row.scheduledAt;
            return (
              <tr key={row.id} className="border-b border-line/80 last:border-0">
                <td className="px-4 py-3 align-top">
                  <div className="font-medium text-ink">{row.recipient}</div>
                  <div className="text-xs text-muted">{row.senderEmail}</div>
                </td>
                <td className="px-4 py-3 align-top text-ink">{row.subject}</td>
                <td className="px-4 py-3 align-top text-ink" title={when || undefined}>
                  {formatTimestamp(when)}
                </td>
                <td className="px-4 py-3 align-top">
                  <StatusBadge status={row.status} />
                  {row.lastError ? <p className="mt-1 max-w-xs text-xs text-danger">{row.lastError}</p> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
