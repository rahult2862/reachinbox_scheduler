"use client";

import { api, errorMessage } from "@/lib/api";
import type { Sender } from "@/lib/types";
import { useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { Field, TextInput } from "./ui/field";
import { useToast } from "./ui/toast";

const emptyForm = {
  fromName: "",
  fromEmail: "",
  smtpHost: "smtp.ethereal.email",
  smtpPort: "587",
  smtpUsername: "",
  smtpPassword: "",
};

export function SenderForm({ onCreated }: { onCreated: (sender: Sender) => void }) {
  const toast = useToast();
  const [form, setForm] = useState(emptyForm);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setField(key: keyof typeof emptyForm, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const port = Number(form.smtpPort);
    if (!form.fromName.trim() || !form.fromEmail.trim() || !form.smtpUsername.trim() || !form.smtpPassword) {
      setError("Name, from address, SMTP username, and password are required.");
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError("SMTP port must be a whole number from 1 to 65535.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const sender = await api.createSender({
        fromName: form.fromName.trim(),
        fromEmail: form.fromEmail.trim(),
        smtpHost: form.smtpHost.trim(),
        smtpPort: port,
        smtpUsername: form.smtpUsername.trim(),
        smtpPassword: form.smtpPassword,
      });
      setForm(emptyForm);
      toast(`Sender ${sender.fromEmail} saved.`);
      onCreated(sender);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="grid gap-4 sm:grid-cols-2">
      <Field label="From name">
        <TextInput value={form.fromName} onChange={(event) => setField("fromName", event.target.value)} autoComplete="name" />
      </Field>
      <Field label="From email">
        <TextInput type="email" value={form.fromEmail} onChange={(event) => setField("fromEmail", event.target.value)} autoComplete="email" />
      </Field>
      <Field label="SMTP host">
        <TextInput value={form.smtpHost} onChange={(event) => setField("smtpHost", event.target.value)} />
      </Field>
      <Field label="SMTP port">
        <TextInput inputMode="numeric" value={form.smtpPort} onChange={(event) => setField("smtpPort", event.target.value)} />
      </Field>
      <Field label="SMTP username">
        <TextInput value={form.smtpUsername} onChange={(event) => setField("smtpUsername", event.target.value)} autoComplete="off" />
      </Field>
      <Field label="SMTP password">
        <TextInput type="password" value={form.smtpPassword} onChange={(event) => setField("smtpPassword", event.target.value)} autoComplete="new-password" />
      </Field>
      {error ? <p className="text-sm text-danger sm:col-span-2">{error}</p> : null}
      <div className="sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving sender…" : "Save Ethereal sender"}
        </Button>
      </div>
    </form>
  );
}
