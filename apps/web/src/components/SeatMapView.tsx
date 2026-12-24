import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import type { AreaKind, ScoredSeatMap, Seat } from "../types";
import { seatQuality } from "../format";
import { bestSeats } from "../seatPick";
import { OpenHelp } from "./HelpDialog";

interface Props {
  map: ScoredSeatMap;
  /** How many of the best single seats to outline. */
  topN: number;
  /** Seat ids to outline as one block for a party. */
  highlightSeatIds?: string[];
}

/** SOLD / unavailable / special / companion all read as "not selectable" on the heatmap. */
function isTaken(status: Seat["status"]): boolean {
  return status === "sold" || status === "unavailable" || status === "special" || status === "companion";
}

/**
 * Direction G (#47c): class-driven seat width comes from the seat's OWN area kind (live data),
 * never a re-derived score — collapses the area taxonomy to the mock's three physical buckets.
 */
function widthClass(kind: AreaKind | undefined): "standard" | "recliner" | "daybed" {
  if (kind === "daybed") return "daybed";
  if (kind === "recliner" || kind === "premium" || kind === "goldclass") return "recliner";
  return "standard";
}

type WidthClass = ReturnType<typeof widthClass>;

// Widths and gap in standard seats. Keep in step with .seat and .seats in styles.css.
const SEAT_WIDTH: Record<WidthClass, number> = { standard: 1, recliner: 1.4, daybed: 2.3 };
const SEAT_GAP = 0.18;

/** A room bigger than its box opens on the pick, not on the left wall or the front row. */
function showPick(box: HTMLElement): void {
  const picks = [...box.querySelectorAll(".seat--hi, [data-best]")].map((el) => el.getBoundingClientRect());
  const view = box.getBoundingClientRect();
  if (picks.length === 0) {
    box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    return;
  }
  const centre = (Math.min(...picks.map((r) => r.left)) + Math.max(...picks.map((r) => r.right))) / 2;
  box.scrollLeft += centre - (view.left + view.width / 2);

  const body = box.closest(".optionseatmap__body");
  if (!body) return;
  const { top, bottom } = body.getBoundingClientRect();
  const first = Math.min(...picks.map((r) => r.top));
  const last = Math.max(...picks.map((r) => r.bottom));
  // On wide screens the panel can run below the window, so aim for the part that shows.
  const shown = Math.min(bottom, window.innerHeight);
  const floor = shown - top > last - first ? shown : bottom;
  if (first < top || last > floor) body.scrollTop += (first + last) / 2 - (top + floor) / 2;
}

export function SeatMapView({ map, topN, highlightSeatIds }: Props) {
  const openHelp = useContext(OpenHelp);
  const highlightIds = useMemo(() => new Set(highlightSeatIds ?? []), [highlightSeatIds]);

  const scoreById = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of map.scored) m.set(s.seat.id, s.score);
    return m;
  }, [map.scored]);

  const topIds = useMemo(() => new Set(bestSeats(map.scored, topN).map((s) => s.seat.id)), [map.scored, topN]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (scrollRef.current) showPick(scrollRef.current);
  }, [map, topIds, highlightIds]);

  // Turning a phone lays the room out again. Width only: a phone's address bar changes the height mid-scroll.
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      showPick(box);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [map]);

  const bounds = useMemo(() => {
    let minRow = Infinity;
    let maxRow = -Infinity;
    let minCol = Infinity;
    let maxCol = -Infinity;
    for (const s of map.seats) {
      if (s.row < minRow) minRow = s.row;
      if (s.row > maxRow) maxRow = s.row;
      if (s.col < minCol) minCol = s.col;
      if (s.col > maxCol) maxCol = s.col;
    }
    return { minRow, maxRow, minCol, maxCol };
  }, [map.seats]);

  if (!Number.isFinite(bounds.minRow)) {
    return <p className="hint">No seat geometry for this session.</p>;
  }

  const cols = bounds.maxCol - bounds.minCol + 1;
  const rows = new Map<number, (Seat | undefined)[]>();
  for (const s of map.seats) {
    const r = s.row - bounds.minRow;
    let arr = rows.get(r);
    if (!arr) {
      arr = new Array<Seat | undefined>(cols).fill(undefined);
      rows.set(r, arr);
    }
    arr[s.col - bounds.minCol] = s;
  }
  const orderedRows = [...rows.entries()].sort((a, b) => a[0] - b[0]);
  const areaName = (areaId: string) => map.areas.find((a) => a.id === areaId)?.name ?? "";
  const areaKind = (areaId: string) => map.areas.find((a) => a.id === areaId)?.kind;

  const rowWidth = (arr: (Seat | undefined)[]): number =>
    arr.reduce(
      (sum, s) => sum + (s && s.status !== "spacer" ? SEAT_WIDTH[widthClass(areaKind(s.areaId))] : 1),
      SEAT_GAP * (arr.length - 1),
    );
  const widest = Math.max(...orderedRows.map(([, arr]) => rowWidth(arr)));

  const approximate = map.geometryConfidence === "approximate";

  return (
    <>
      {approximate && (
        <button
          type="button"
          className="chipbtn"
          title="Hoyts doesn't publish seat coordinates; positions are inferred from order."
          onClick={openHelp}
        >
          <span className="confidence-chip">Seat positions approximate ?</span>
        </button>
      )}
      <div className="screen" aria-hidden="true">
        SCREEN
      </div>

      <div className="mapscroll" ref={scrollRef}>
        <div
          className="grid"
          style={{ "--room": widest.toFixed(2) } as CSSProperties}
          role="img"
          aria-label={
            "Auditorium seat map. The best available seats are outlined; colour shows seat quality from bright gold (best) to dim (poor)." +
            (approximate ? " Seat positions are approximate, inferred from listing order." : "")
          }
        >
          {orderedRows.map(([r, arr]) => {
            const label = arr.find((s) => s)?.rowLabel ?? "";
            return (
              <div className="row" key={r}>
                <span className="row__lab">{label}</span>
                <div className="seats">
                  {arr.map((seat, ci) => {
                    if (!seat || seat.status === "spacer") {
                      return <span key={ci} className="seat" data-q="gap" aria-hidden />;
                    }
                    if (isTaken(seat.status)) {
                      return (
                        <span
                          key={ci}
                          className="seat"
                          data-q="sold"
                          data-class={widthClass(areaKind(seat.areaId))}
                          aria-hidden
                        />
                      );
                    }
                    const score = scoreById.get(seat.id);
                    const q = typeof score === "number" ? seatQuality(score) : "weak";
                    const isTop = topIds.has(seat.id);
                    const isHi = highlightIds.has(seat.id);
                    const title = [
                      seat.name ?? `${seat.rowLabel}${seat.col}`,
                      areaName(seat.areaId),
                      typeof score === "number" ? `score ${score}` : seat.status,
                      isTop ? "best pick" : "",
                      isHi ? "together block" : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <span
                        key={ci}
                        className={isHi ? "seat seat--hi" : "seat"}
                        data-seat-id={seat.id}
                        data-q={q}
                        data-class={widthClass(areaKind(seat.areaId))}
                        {...(isTop ? { "data-best": "" } : {})}
                        {...(isHi ? { "data-highlight": "" } : {})}
                        {...(seat.paired ? { "data-paired": "" } : {})}
                        title={title}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="hero__foot">
        <span className="ramp">
          poor
          <span className="ramp__bar" aria-hidden="true">
            <i style={{ boxShadow: "inset 0 0 0 1px var(--q-weak)" }} />
            <i style={{ background: "var(--q-ok)" }} />
            <i style={{ background: "var(--q-good)" }} />
            <i style={{ background: "var(--q-great)" }} />
            <i style={{ background: "var(--q-elite)" }} />
          </span>
          best
        </span>
        <span className="legend">
          {topIds.size > 0 && (
            <span>
              <span className="sw sw--best" /> best pick
            </span>
          )}
          {highlightIds.size > 0 && (
            <span>
              <span className="sw sw--best" /> best {highlightIds.size} together
            </span>
          )}
          <span>
            <span className="sw sw--weak" /> free, low score
          </span>
          <span>
            <span className="sw sw--sold" /> sold or set aside
          </span>
        </span>
        <span className="classes">
          {map.areas.map((a) => (
            <span key={a.id} className="tag">
              {a.name}
            </span>
          ))}
        </span>
      </div>
    </>
  );
}
