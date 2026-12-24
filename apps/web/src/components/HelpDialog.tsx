import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BEST_PICK_MIN_SCORE, DEFAULT_MIN_SCORE, formatShortDate } from "../format";

const RELEASES_URL = "https://github.com/miloli-git/auscinema-seatfinder/releases";

/** Opens the help from anywhere, such as from inside the seat map, which covers the header on a phone. */
export const OpenHelp = createContext<() => void>(() => {});

function Scoring() {
  return (
    <dl className="help__list">
      <dt>The score</dt>
      <dd>
        0 to 100 for where a free seat is in the room, not for the screen or sound. {DEFAULT_MIN_SCORE} or more
        counts as good, unless you change it under More.
      </dd>
      <dt>How it is worked out</dt>
      <dd>
        How far back, times how close to the middle. About two thirds back is best. A good row cannot rescue a
        seat by the wall. The sliders in Search another cinema change this. Front section seats get 45 at most.
      </dd>
      <dt>Best pick</dt>
      <dd>
        Outlined in white: the best free seat or seats. A single seat under {BEST_PICK_MIN_SCORE} is
        never picked.
      </dd>
      <dt>Sitting together</dt>
      <dd>
        <b>Together:</b> good seats side by side for everyone, scored by the worst one. <b>Nearby:</b> only
        some of you side by side, such as “92 for 2 of 4”. <b>Split:</b> no two good seats side by side, shown as a dash.
      </dd>
      <dt>On the map</dt>
      <dd>
        Brighter is better. An empty outline is free but scores under 40. Hatched is sold, or set aside, such as
        for wheelchair users and carers. Ask the cinema about those.
      </dd>
      <dt>Hoyts is approximate</dt>
      <dd>It gives the order of its seats, not their positions.</dd>
      <dt>Still being adjusted</dt>
      <dd>Scores will change as we tune them.</dd>
    </dl>
  );
}

function WhatsNew() {
  return (
    <>
      {__RELEASES__.map(({ version, date, summary }) => (
        <section key={version} className="help__release">
          <h3>
            <a href={`${RELEASES_URL}/tag/v${version}`} target="_blank" rel="noopener noreferrer">
              Version {version} ↗
            </a>
            <small>
              {formatShortDate(date)} {date.slice(0, 4)}
            </small>
          </h3>
          {summary.length === 1 ? (
            <p>{summary[0]}</p>
          ) : (
            <ul>
              {summary.map((entry) => (
                <li key={entry}>{entry}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}

const PAGES = [
  { tab: "Scores", name: "How scores work", Content: Scoring },
  { tab: "What’s new", name: "What’s new", Content: WhatsNew },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [page, setPage] = useState(0);
  const { name, Content } = PAGES[page]!;

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Going back changes the page underneath, so do not stay on top of it.
  useEffect(() => {
    const close = (): void => ref.current?.close();
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, []);

  return (
    <dialog ref={ref} className="help" aria-label={name} onClose={onClose}>
      <div className="help__head">
        {PAGES.map((p, i) => (
          <button
            key={p.name}
            type="button"
            className={`btn btn--ghost${i === page ? " btn--on" : ""}`}
            aria-pressed={i === page}
            onClick={() => setPage(i)}
          >
            {p.tab}
          </button>
        ))}
        <button type="button" className="btn btn--ghost" onClick={() => ref.current?.close()}>
          Close
        </button>
      </div>
      <Content />
    </dialog>
  );
}
