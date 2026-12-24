import type { FocusEvent } from "react";

const RING_ROOM = 8;

/** Browsers leave a focused item half outside its scroll box, which cuts its focus ring. */
export function revealFocused(e: FocusEvent<HTMLElement>): void {
  // Keyboard focus only: moving a button between mouse down and mouse up loses the click.
  if (!e.target.matches(":focus-visible")) return;
  const box = e.currentTarget;
  const outer = box.getBoundingClientRect();
  const item = e.target.getBoundingClientRect();
  if (item.left < outer.left + RING_ROOM) box.scrollLeft -= outer.left + RING_ROOM - item.left;
  else if (item.right > outer.right - RING_ROOM) box.scrollLeft += item.right - outer.right + RING_ROOM;
}
