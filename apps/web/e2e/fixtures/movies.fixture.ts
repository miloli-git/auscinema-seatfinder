// Fixed data for the browser tests. Only the dates move: they are
// counted from today, so the suite does not start failing once a hard-coded day has passed.

const isoDay = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export const MOVIE = { id: "4242", name: "The Fixture" };
export const CINEMA = { id: "7", name: "Event Test Plaza" };
export const DAY = isoDay(3);
export const EVENING = {
  id: "s-evening",
  startTime: `${DAY}T19:30:00.000Z`,
  label: "7:30 PM",
  bookingUrl: "https://chain.example.test/book/s-evening",
};
export const MATINEE = {
  id: "s-matinee",
  startTime: `${DAY}T14:00:00.000Z`,
  bookingUrl: "https://chain.example.test/book/s-matinee",
};

const fetchedAt = new Date().toISOString();

export function catalogResponse() {
  return {
    movies: [{ ...MOVIE, chain: "event" }],
    cinemas: [{ ...CINEMA, chain: "event" }],
    dates: [DAY],
    titles: [
      {
        movieKey: `event:${MOVIE.id}`,
        chain: "event",
        title: MOVIE.name,
        sessionCount: 2,
        posterUrl: null,
      },
    ],
  };
}

export function optionsResponse(party: number, minScore: number) {
  const option = (s: { id: string; startTime: string; bookingUrl: string }, score: number) => ({
    chain: "event",
    cinemaId: CINEMA.id,
    cinemaName: CINEMA.name,
    sessionId: s.id,
    startsAt: s.startTime,
    date: DAY,
    format: "",
    isLargeFormat: false,
    formatRank: 0,
    bestBlockScore: score,
    bestBlockSize: party,
    fitTier: "together",
    togetherCount: party,
    geometryConfidence: "exact",
    freshness: { asOf: fetchedAt, state: "fresh" },
    bookingUrl: s.bookingUrl,
  });
  return {
    movieKey: `event:${MOVIE.id}`,
    movieTitle: MOVIE.name,
    party,
    minScore,
    count: 2,
    options: [option(EVENING, 92), option(MATINEE, 81)],
    freshness: {
      oldestFetchedAt: fetchedAt,
      newestFetchedAt: fetchedAt,
      lastSuccessfulIngestAt: fetchedAt,
      coverage: { event: "cached" },
    },
  };
}

export function availabilityResponse(party: number, minScore: number, cinemaId: string | null) {
  const day = {
    date: DAY,
    state: "good-block",
    leadDays: 3,
    bestBlockScore: 92,
    soldHeldPct: 40,
    asOf: fetchedAt,
  };
  return {
    movieKey: `event:${MOVIE.id}`,
    cinemaId,
    party,
    minScore,
    horizonDate: isoDay(35),
    maxCachedDate: DAY,
    earliest: day,
    earliestLeadDays: 3,
    earliestStale: null,
    dates: [day],
  };
}

const ROWS = ["A", "B", "C", "D", "E", "F"];

/** Six rows, best at the centre of row E. Best first, as the API sends them. */
export function seatmapResponse(sessionId: string, seatsPerRow = 10) {
  const seats = ROWS.flatMap((rowLabel, row) =>
    Array.from({ length: seatsPerRow }, (_, col) => ({
      id: `${rowLabel}${col + 1}`,
      name: `${rowLabel}${col + 1}`,
      rowLabel,
      row,
      col,
      status: "available",
      areaId: "a1",
    })),
  );
  return {
    chain: "event",
    sessionId,
    geometryConfidence: "exact",
    areas: [{ id: "a1", name: "Stalls", kind: "standard" }],
    seats,
    scored: seats
      .map((seat) => {
        const offCentre = Math.abs(seat.col - (seatsPerRow - 1) / 2) / (seatsPerRow / 2);
        return { seat, score: Math.round(97 - Math.abs(seat.row - 4) * 7 - offCentre * 25) };
      })
      .sort((a, b) => b.score - a.score),
  };
}

export function bestResponse() {
  return {
    sessions: [
      {
        session: {
          chain: "event",
          id: EVENING.id,
          movieId: MOVIE.id,
          movieName: MOVIE.name,
          cinemaId: CINEMA.id,
          cinemaName: CINEMA.name,
          startTime: EVENING.startTime,
          format: { kind: "standard", raw: "Standard" },
          seatsAvailable: 60,
          seatAllocation: true,
          bookingUrl: EVENING.bookingUrl,
        },
        bestScore: 90,
        bookingUrl: EVENING.bookingUrl,
        topSeats: [],
      },
    ],
    skipped: [],
    consideredSessions: 1,
    droppedSessions: 0,
    errors: [],
  };
}
