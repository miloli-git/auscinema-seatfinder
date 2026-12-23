import type { ReactNode } from "react";

interface Props {
  bookingUrl: string;
  /** Which session the button books, so the handoff never appears without it. */
  label: ReactNode;
  cta: string;
  /** Put the label above the button, for labels too long to sit beside it. */
  stacked?: boolean;
}

/** Fixed Book bar, shown only at phone width (styles.css), where the hero's own Book is hidden. */
export function StickyBook({ bookingUrl, label, cta, stacked = false }: Props) {
  // An empty href would reopen this app instead of the chain's site.
  if (!bookingUrl) return null;
  return (
    <div className={`stickybook stickybook--on${stacked ? " stickybook--stacked" : ""}`}>
      <span className="lbl">{label}</span>
      <a className="btn btn--primary" href={bookingUrl} target="_blank" rel="noopener noreferrer">
        {cta} ↗
      </a>
    </div>
  );
}
