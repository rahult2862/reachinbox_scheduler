"use client";

import { api, errorMessage } from "@/lib/api";
import { datetimeLocalToIso, formatTimestamp, toDatetimeLocalValue } from "@/lib/format";
import { parseRecipients, submissionFingerprint, type RecipientParseResult } from "@/lib/recipients";
import type { ScheduleCampaignResponse, Sender } from "@/lib/types";
import { useEffect, useRef, useState } from "react";
import { SenderForm } from "./sender-form";
import { Button } from "./ui/button";
import { Field, SelectInput, TextArea, TextInput } from "./ui/field";
import { Modal } from "./ui/modal";
import { useToast } from "./ui/toast";

interface ComposeModalProps {
  open: boolean;
  onClose: () => void;
  onScheduled: (result: ScheduleCampaignResponse) => void;
}

export function ComposeModal({ open, onClose, onScheduled }: ComposeModalProps) {
  const toast = useToast();
  const [senders, setSenders] = useState<Sender[]>([]);
  const [sendersError, setSendersError] = useState<string | null>(null);
  const [senderId, setSenderId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<RecipientParseResult | null>(null);
  const [startLocal, setStartLocal] = useState("");
  const [delayMs, setDelayMs] = useState("2000");
  const [hourlyLimit, setHourlyLimit] = useState("50");
  const [addingSender, setAddingSender] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotency = useRef<{ key: string; fingerprint: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStartLocal((current) => current || toDatetimeLocalValue(new Date(Date.now() + 60_000)));
    let cancelled = false;
    api
      .listSenders()
      .then((items) => {
        if (cancelled) return;
        setSenders(items);
        setSendersError(null);
        const active = items.find((sender) => sender.active);
        setSenderId((current) => current || active?.id || "");
      })
      .catch((caught) => {
        if (!cancelled) setSendersError(errorMessage(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    setFileName(file.name);
    setParsed(parseRecipients(text));
    setError(null);
  }

  async function onSchedule() {
    const startAt = datetimeLocalToIso(startLocal);
    const delayBetweenEmailsMs = Number(delayMs);
    const limit = Number(hourlyLimit);
    const recipients = parsed?.accepted ?? [];
    if (!senderId) {
      setError("Choose a sender. Add an Ethereal account if the list is empty.");
      return;
    }
    if (!subject.trim() || !body.trim()) {
      setError("Subject and body are required.");
      return;
    }
    if (recipients.length === 0) {
      setError("Upload a CSV or text file with at least one valid email address.");
      return;
    }
    if (!startAt) {
      setError("Choose a valid start time.");
      return;
    }
    if (!Number.isInteger(delayBetweenEmailsMs) || delayBetweenEmailsMs < 0) {
      setError("Delay must be a whole number of milliseconds, zero or more.");
      return;
    }
    if (!Number.isInteger(limit) || limit < 1) {
      setError("Hourly limit must be a positive whole number.");
      return;
    }

    const payload = {
      senderId,
      subject: subject.trim(),
      body: body.trim(),
      recipients,
      startAt,
      delayBetweenEmailsMs,
      hourlyLimit: limit,
    };
    const fingerprint = submissionFingerprint(payload);
    if (!idempotency.current || idempotency.current.fingerprint !== fingerprint) {
      idempotency.current = { key: crypto.randomUUID(), fingerprint };
    }

    setPending(true);
    setError(null);
    try {
      const result = await api.scheduleCampaign(payload, idempotency.current.key);
      idempotency.current = null;
      setParsed(null);
      setFileName(null);
      toast(`Scheduled ${result.recipientCount} emails. Last slot ${formatTimestamp(result.estimatedLastScheduledAt)}.`);
      onScheduled(result);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(false);
    }
  }

  const activeSenders = senders.filter((sender) => sender.active);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compose new email"
      description="Recipients are parsed in the browser. One request schedules the whole list, and a retry of the same form reuses its idempotency key."
    >
      <div className="space-y-4">
        <Field label="Sender" error={sendersError || undefined} hint="The hourly cap and spacing apply per sender.">
          <SelectInput value={senderId} onChange={(event) => setSenderId(event.target.value)}>
            <option value="">Select a sender</option>
            {activeSenders.map((sender) => (
              <option key={sender.id} value={sender.id}>
                {sender.fromName} · {sender.fromEmail}
              </option>
            ))}
          </SelectInput>
        </Field>
        <button type="button" className="text-sm font-semibold text-copper" onClick={() => setAddingSender((value) => !value)}>
          {addingSender ? "Hide sender form" : "Add Ethereal sender"}
        </button>
        {addingSender ? (
          <div className="rounded-2xl border border-line bg-paper/60 p-4">
            <SenderForm
              onCreated={(sender) => {
                setSenders((current) => [sender, ...current]);
                setSenderId(sender.id);
                setAddingSender(false);
              }}
            />
          </div>
        ) : null}
        <Field label="Subject">
          <TextInput value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={500} />
        </Field>
        <Field label="Body">
          <TextArea value={body} onChange={(event) => setBody(event.target.value)} />
        </Field>
        <Field
          label="Recipients file"
          hint="CSV or text. Addresses are normalized to lowercase. Duplicates in the file are removed before scheduling."
        >
          <input
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            onChange={(event) => void onFile(event.target.files?.[0])}
            className="block w-full text-sm text-muted file:mr-3 file:rounded-full file:border-0 file:bg-ink file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white"
          />
        </Field>
        <RecipientSummary fileName={fileName} parsed={parsed} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Start time" hint="Interpreted in your local timezone and sent as UTC.">
            <TextInput type="datetime-local" value={startLocal} onChange={(event) => setStartLocal(event.target.value)} />
          </Field>
          <Field label="Delay (ms)" hint="2000 is 2 seconds between sends.">
            <TextInput inputMode="numeric" value={delayMs} onChange={(event) => setDelayMs(event.target.value)} />
          </Field>
          <Field label="Hourly limit" hint="Fixed UTC hours. Overflow waits for the next hour.">
            <TextInput inputMode="numeric" value={hourlyLimit} onChange={(event) => setHourlyLimit(event.target.value)} />
          </Field>
        </div>
        <p className="rounded-2xl bg-paper px-4 py-3 text-sm leading-6 text-muted">
          The server keeps the lower of this hourly limit and its configured per-sender maximum. A connected Slack
          workspace is notified once when a sender first fills a UTC hour. Missing Slack does not stop scheduling.
        </p>
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void onSchedule()} disabled={pending}>
            {pending ? "Scheduling…" : "Schedule"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RecipientSummary({ fileName, parsed }: { fileName: string | null; parsed: RecipientParseResult | null }) {
  if (!parsed) return null;
  return (
    <div className="rounded-2xl border border-line px-4 py-3 text-sm" aria-live="polite">
      <p className="font-medium text-ink">{fileName}</p>
      <p className="mt-1 text-muted">
        {parsed.accepted.length} email {parsed.accepted.length === 1 ? "address" : "addresses"} detected
        {parsed.rejected.length ? ` · ${parsed.rejected.length} rejected` : ""}
        {parsed.duplicateCount ? ` · ${parsed.duplicateCount} duplicates removed` : ""}
      </p>
      {parsed.accepted.length > 0 ? (
        <p className="mt-2 text-ink">{parsed.accepted.slice(0, 5).join(", ")}{parsed.accepted.length > 5 ? "…" : ""}</p>
      ) : null}
      {parsed.rejected.length > 0 ? <p className="mt-1 text-danger">Rejected: {parsed.rejected.slice(0, 5).join(", ")}</p> : null}
    </div>
  );
}
