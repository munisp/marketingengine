import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useLocation } from "react-router";
import { PAGE_COPY } from "@/lib/plain-copy";
import { AlertCircle, ArrowUpRight, LoaderCircle, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLocale } from "@/providers/locale";
import { LocalizedView } from "./localized-view";
import { localizeNode } from "@/lib/localize-node";

export function ActionButton({ className, variant = "primary", loading, children, disabled, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  loading?: boolean;
}) {
  const { t } = useLocale();
  return (
    <button
      className={cn("action-button", `action-${variant}`, className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
      {localizeNode(children, t)}
    </button>
  );
}

export function Panel({ children, className, as: Element = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" }) {
  return <Element className={cn("panel", className)}><LocalizedView>{children}</LocalizedView></Element>;
}

export function PageTitle({ eyebrow, title, description, actions }: { eyebrow: string; title: string; description: string; actions?: ReactNode }) {
  const { t } = useLocale();
  // Plain-language heading for the current page when one is defined (src/lib/plain-copy.ts).
  const plain = PAGE_COPY[useLocation().pathname.replace(/\/+$/, "") || "/"];
  return (
    <header className="page-title">
      <div>
        <div className="eyebrow">{t(plain ? plain.group : eyebrow)}</div>
        <h1>{t(plain ? plain.title : title)}</h1>
        <p>{t(plain ? plain.description : description)}</p>
      </div>
      {actions ? <div className="page-actions"><LocalizedView>{actions}</LocalizedView></div> : null}
    </header>
  );
}

export function StatusBadge({ value }: { value: string }) {
  const { t } = useLocale();
  const tone = ["active", "approved", "completed", "connected", "posted", "published", "cleared", "eligible", "verified", "ready", "paid"].includes(value)
    ? "good"
    : ["failed", "rejected", "error", "restricted", "ineligible", "disputed"].includes(value)
      ? "bad"
      : ["blocked", "action_required", "pending", "pending_evidence", "partially_supported", "insufficient", "insufficient_data", "waiting_review", "in_review", "paused"].includes(value)
        ? "warn"
        : "neutral";
  return <span className={`status status-${tone}`}><span aria-hidden="true" />{t(value.replaceAll("_", " "))}</span>;
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warning" | "error" | "success"; title: string; children: ReactNode }) {
  const { t } = useLocale();
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div><strong>{t(title)}</strong><div><LocalizedView>{children}</LocalizedView></div></div>
    </div>
  );
}

export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="empty-state">
      <div className="empty-mark" aria-hidden="true">∅</div>
      <h3>{t(title)}</h3>
      <p>{t(description)}</p>
      {action}
    </div>
  );
}

export function LoadingState({ label = "Reconciling workspace facts…" }: { label?: string }) {
  const { t } = useLocale();
  return <div className="loading-state" role="status"><LoaderCircle className="size-5 animate-spin" />{t(label)}</div>;
}

export function ErrorState({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : "The workspace request failed.";
  return <Notice tone="error" title="Unable to load this view">{message}</Notice>;
}

export function Modal({ open, onClose, title, description, children, wide = false }: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const titleId = useId();
  const { t } = useLocale();
  useEffect(() => {
    if (!open) return;
    const listener = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", listener);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", listener);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={cn("modal", wide && "modal-wide")} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-header">
          <div><h2 id={titleId}>{t(title)}</h2>{description ? <p>{t(description)}</p> : null}</div>
          <button className="icon-button" onClick={onClose} aria-label={t("Close dialog")} autoFocus><X className="size-5" /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const { t } = useLocale();
  return <label className="field"><span>{t(label)}</span><LocalizedView>{children}</LocalizedView>{hint ? <small>{t(hint)}</small> : null}</label>;
}

export function TextLink({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center gap-1">{children}<ArrowUpRight className="size-3.5" /></span>;
}

export function DotField() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const circles = Array.from({ length: 42 }, (_, index) => ({
    x: (index % 7) * 54 + 20,
    y: Math.floor(index / 7) * 54 + 20,
    delay: (index % 9) * 0.35,
  }));
  return (
    <svg className="dot-field" viewBox="0 0 364 344" aria-hidden="true">
      {circles.map((circle, index) => (
        <circle key={index} cx={circle.x} cy={circle.y} r={index % 6 === 0 ? 3 : 1.7} fill="currentColor" opacity={index % 6 === 0 ? 0.65 : 0.24}>
          {!reduced && index % 6 === 0 ? <animate attributeName="r" values="2;5;2" dur="4.8s" begin={`${circle.delay}s`} repeatCount="indefinite" /> : null}
        </circle>
      ))}
    </svg>
  );
}

export function Bar({ value, max, tone = "cyan" }: { value: number; max: number; tone?: "cyan" | "green" | "muted" }) {
  const width = max > 0 ? Math.max(2, Math.min(100, Math.abs(value) / max * 100)) : 0;
  return <div className="bar-track" aria-hidden="true"><div className={`bar-fill bar-${tone}`} style={{ width: `${width}%` }} /></div>;
}

// Translates one interface string where the surrounding JSX is not inside a LocalizedView host element.
export function Localized({ text }: { text: string }) {
  const { t } = useLocale();
  return <>{t(text)}</>;
}
