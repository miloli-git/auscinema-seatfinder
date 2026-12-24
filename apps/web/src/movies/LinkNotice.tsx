/** What a link asked for and could not have. Takes no space when there is nothing to say. */
export function LinkNotice({ notices }: { notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <div className="banner banner--honest linknotice" role="status">
      {notices.join(" ")}
    </div>
  );
}
