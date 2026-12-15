import type { EmailStatus } from "@/lib/types";

const styles: Record<EmailStatus, string> = {
  scheduled: "bg-amber-soft text-amber",
  sending: "bg-[#e7eef8] text-[#1d4e89]",
  sent: "bg-pine-soft text-pine",
  failed: "bg-danger-soft text-danger",
  cancelled: "bg-black/5 text-muted",
};

export function StatusBadge({ status }: { status: EmailStatus }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${styles[status]}`}>
      {status}
    </span>
  );
}
