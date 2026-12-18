// Hosted enquiry page for campaign links: /enquire?business=…&utm_source=…&utm_campaign=…#t=<form token>.
// The form token rides in the URL fragment, so it never reaches a server log; this page's own origin must be one of
// the form's allowed origins. With the visitor's agreement it records the campaign visit first (touchpoint), then the
// lead, so the lead keeps the advert it came from — and, when the workspace is linked, reaches Concierge with it.
import { useMemo, useState, type FormEvent } from "react";

const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), b => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_"[b % 64]).join("");

function visitorKey(): string {
  try {
    const saved = localStorage.getItem("me-enquiry-visitor");
    if (saved && /^[A-Za-z0-9_-]{8,80}$/.test(saved)) return saved;
    const fresh = randomKey();
    localStorage.setItem("me-enquiry-visitor", fresh);
    return fresh;
  } catch {
    return randomKey();
  }
}

export default function Enquire() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const token = useMemo(() => new URLSearchParams(window.location.hash.slice(1)).get("t") ?? "", []);
  const business = (params.get("business") ?? "").slice(0, 80);
  const [startedAt] = useState(() => Date.now());
  const [keys] = useState(() => ({ anonymousKey: visitorKey(), sessionKey: randomKey() }));
  const utm = useMemo(() => Object.fromEntries(UTM.flatMap(k => (params.get(k) ? [[camel(k), params.get(k)!.slice(0, 180)]] : []))), [params]);
  const [form, setForm] = useState({ customerName: "", email: "", phoneE164: "", message: "", website: "" });
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState<{ kind: "idle" | "sending" | "done" | "error"; text?: string }>({ kind: "idle" });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState({ kind: "sending" });
    const post = (path: string, body: unknown) =>
      fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      if (Object.keys(utm).length) {
        // Campaign visit, recorded only now that the visitor has agreed. A failure here does not stop the enquiry.
        await post("/api/acquisition/touchpoints", {
          token, eventId: crypto.randomUUID(), ...keys, occurredAt: new Date().toISOString(), landingPath: "/enquire",
          referrerHost: document.referrer ? new URL(document.referrer).host.slice(0, 255) : undefined, consentGranted: true, ...utm, clickIds: {},
        }).catch(() => null);
      }
      const res = await post("/api/acquisition/forms/submit", {
        token, submissionId: crypto.randomUUID(), formStartedAt: startedAt, website: form.website,
        customerName: form.customerName.trim(), email: form.email.trim(), phoneE164: form.phoneE164.replace(/[\s()-]/g, ""),
        message: form.message.trim(), privacyAccepted: true, ...keys,
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) setState({ kind: "done" });
      else setState({ kind: "error", text: body.error ?? "Your enquiry could not be sent. Please try again." });
    } catch {
      setState({ kind: "error", text: "Your enquiry could not be sent. Check your connection and try again." });
    }
  };

  if (!token) {
    return <main className="enquire-page"><section className="panel enquire-card"><h1>This enquiry link is incomplete</h1><p>Please use the full link from the advert or message you received.</p></section></main>;
  }
  return (
    <main className="enquire-page">
      <section className="panel enquire-card">
        <span className="eyebrow">{business || "Enquiry"}</span>
        <h1>{state.kind === "done" ? "Thank you, we have your enquiry" : "Tell us what you need"}</h1>
        {state.kind === "done" ? (
          <p>{business || "The team"} will reply to you soon on the email or phone number you gave.</p>
        ) : (
          <form onSubmit={submit} className="enquire-form">
            <label className="field"><span>Your name</span>
              <input id="enquire-name" required minLength={2} maxLength={160} autoComplete="name" value={form.customerName} onChange={e => setForm({ ...form, customerName: e.target.value })} />
            </label>
            <label className="field"><span>Email</span>
              <input id="enquire-email" type="email" maxLength={320} autoComplete="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="field"><span>Phone (with country code, e.g. +351 912 345 678)</span>
              <input id="enquire-phone" type="tel" autoComplete="tel" value={form.phoneE164} onChange={e => setForm({ ...form, phoneE164: e.target.value })} />
            </label>
            <label className="field"><span>What do you need?</span>
              <textarea id="enquire-message" rows={4} maxLength={4000} value={form.message} placeholder="Dates, pick-up and drop-off, number of guests…" onChange={e => setForm({ ...form, message: e.target.value })} />
            </label>
            {/* Left empty by people; bots fill it in. */}
            <input aria-hidden="true" tabIndex={-1} autoComplete="off" className="enquire-trap" value={form.website} onChange={e => setForm({ ...form, website: e.target.value })} />
            <label className="checkbox-row">
              <input id="enquire-privacy" type="checkbox" required checked={agreed} onChange={e => setAgreed(e.target.checked)} />
              <span>{business || "The business"} may use these details to answer this enquiry, and to note which advert brought me here.</span>
            </label>
            {state.kind === "error" ? <p className="form-error" role="alert">{state.text}</p> : null}
            <button className="action-button action-primary" type="submit" disabled={state.kind === "sending" || !agreed || (!form.email.trim() && !form.phoneE164.trim())}>
              {state.kind === "sending" ? "Sending…" : "Send enquiry"}
            </button>
            <small>Give an email or a phone number so we can reply.</small>
          </form>
        )}
      </section>
      <footer className="enquire-footer">Form by Marketing Engine</footer>
    </main>
  );
}
