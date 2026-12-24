// For tests: the list with the state its page holds for it.
import { useState, type ComponentProps } from "react";
import type { CinemaRef } from "./film";
import { MovieList } from "./MovieList";
import type { SortMode } from "./sort";

type ListProps = ComponentProps<typeof MovieList>;
const nothing = (): void => undefined;

export function ListHarness(props: Partial<ListProps>) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("sessions");
  const [cinema, setCinema] = useState<CinemaRef | null>(null);
  const [party, setParty] = useState(1);
  return (
    <MovieList
      titles={[]}
      cinemas={[]}
      rare={[]}
      minScore={74}
      atCinema={{ status: "loading", last: null }}
      onMinScoreReset={nothing}
      onRetry={nothing}
      onSelect={nothing}
      onSelectSession={nothing}
      onSelectRare={nothing}
      onSearchLive={nothing}
      {...{ query, sortMode, cinema, party }}
      onQueryChange={setQuery}
      onSortChange={setSortMode}
      onCinemaChange={setCinema}
      onPartyChange={setParty}
      {...props}
    />
  );
}
