import { useLayoutEffect, useRef, type ReactNode } from "react";
import { SEAT_PANEL_TITLE_ID } from "./OptionSeatMapPanel";

interface Props {
  /** Runs once the dialog has closed, however it was closed, so the page behind can take focus again. */
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}

/** A full-screen modal for narrow screens. Escape closes it natively. It adds no history entry, so going back leaves the site. */
export function SeatSheet({ onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    document.getElementById(SEAT_PANEL_TITLE_ID)?.focus();
  }, []);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby={SEAT_PANEL_TITLE_ID} onClose={onClose}>
      {children(() => ref.current?.close())}
    </dialog>
  );
}
