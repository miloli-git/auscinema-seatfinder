import { LENSES, type Lens } from "./lenses";
import { Stepper } from "./Stepper";

interface Props {
  /** "Party", or the day whose own count is being set in Plan group. */
  partyLabel: string;
  party: number;
  minParty: number;
  onPartyChange: (n: number) => void;
  lens: Lens;
  onLensChange: (lens: Lens) => void;
  groupMode: boolean;
  onGroupModeChange: (on: boolean) => void;
}

/** The film screen's one row of controls. */
export function FilmControls({
  partyLabel,
  party,
  minParty,
  onPartyChange,
  lens,
  onLensChange,
  groupMode,
  onGroupModeChange,
}: Props) {
  return (
    <div className="filmcontrols">
      <Stepper label={partyLabel} value={party} onChange={onPartyChange} min={minParty} ariaLabelPrefix={partyLabel} />
      <label className="field filmcontrols__sort">
        <span>Sort</span>
        <select value={lens} onChange={(e) => onLensChange(e.target.value as Lens)}>
          {LENSES.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={`btn btn--ghost${groupMode ? " btn--on" : ""}`}
        aria-pressed={groupMode}
        onClick={() => onGroupModeChange(!groupMode)}
      >
        Plan group
      </button>
    </div>
  );
}
