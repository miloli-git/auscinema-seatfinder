import { useContext } from "react";
import { OpenHelp } from "./HelpDialog";

/** Hoyts seats have no published position. Opens the help, which explains it. */
export function ApproximateNote() {
  const openHelp = useContext(OpenHelp);
  return (
    <button
      type="button"
      className="chipbtn"
      title="Hoyts doesn't publish seat coordinates; positions are inferred from order."
      onClick={openHelp}
    >
      <span className="confidence-chip">Seat positions approximate ?</span>
    </button>
  );
}
