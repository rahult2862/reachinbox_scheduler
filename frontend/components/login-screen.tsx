"use client";

import { api } from "@/lib/api";

export function LoginScreen() {
  return (
    <main className="mx-auto grid min-h-screen max-w-6xl items-center gap-12 px-6 py-16 lg:grid-cols-[1.1fr_0.9fr]">
      <section>
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-copper">ReachInbox</p>
        <h1 className="mt-4 max-w-xl font-display text-5xl leading-tight text-ink sm:text-6xl">
          Schedule every send. Keep the queue honest.
        </h1>
        <p className="mt-5 max-w-lg text-base leading-7 text-muted">
          Sign in with Google to compose a campaign, queue recipients, and watch scheduled mail move to sent. Delivery
          times survive a server restart, and hourly caps defer mail into the next UTC hour instead of dropping it.
        </p>
      </section>
      <section className="rounded-3xl border border-line bg-card p-8 shadow-card">
        <h2 className="font-display text-3xl text-ink">Continue to the dashboard</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          This starts the real Google OAuth flow on the API. After approval you land back here with a session cookie.
        </p>
        <a
          href={api.googleStartUrl()}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-full bg-ink px-4 py-3 text-sm font-semibold text-white transition hover:bg-black"
        >
          <GoogleMark />
          Continue with Google
        </a>
      </section>
    </main>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#fff" d="M17.6 9.2c0-.6-.1-1.2-.2-1.8H9v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5Z" />
      <path fill="#fff" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.6-1.9.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3A9 9 0 0 0 9 18Z" />
      <path fill="#fff" d="M3.9 10.7A5.4 5.4 0 0 1 3.6 9c0-.6.1-1.2.3-1.7V5H.9a9 9 0 0 0 0 8l3-2.3Z" />
      <path fill="#fff" d="M9 3.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 0 0 .9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6Z" />
    </svg>
  );
}
