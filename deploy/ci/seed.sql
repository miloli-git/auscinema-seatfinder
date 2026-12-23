-- One made-up film with two sessions, dated from today in Sydney so it never goes stale.
-- No watches row on purpose: the API must then report coverage as not_cached.
BEGIN;

INSERT INTO sessions (id, chain, movie_id, movie_name, cinema_id, cinema_name, date, start_time,
                      format, screen, seats_available, booking_url, seat_allocation, total_seats)
SELECT s.id, 'event', 'ci-film', 'CI Test Film', 'ci-cinema', 'CI Test Cinema', s.day,
       (s.day + s.at) AT TIME ZONE 'UTC', 'Standard', '1', 10, 'https://chain.example.test/' || s.id,
       TRUE, 40
  FROM (VALUES
         ('ci-1', (now() AT TIME ZONE 'Australia/Sydney')::date + 1, TIME '14:00'),
         ('ci-2', (now() AT TIME ZONE 'Australia/Sydney')::date + 2, TIME '19:30')
       ) AS s (id, day, at);

INSERT INTO session_seats (session_id, seat_id, row_label, row, col, area_kind, score)
SELECT s.id, 'F' || c, 'F', 5, c, 'standard', 90
  FROM (VALUES ('ci-1'), ('ci-2')) AS s (id), generate_series(1, 10) AS c;

COMMIT;
