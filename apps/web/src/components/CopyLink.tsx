import { useEffect, useState } from "react";

const DONE_MS = 2000;

/** Copies a link to the view on screen. */
export function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard over plain http or without permission, so show the link to copy by hand.
      window.prompt("Copy this link", url);
    }
  };

  return (
    <button type="button" className="btn btn--ghost copylink" onClick={() => void copy()}>
      <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
    </button>
  );
}
