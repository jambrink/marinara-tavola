import { MENU_DESTINATIONS, type MenuDestination } from "../pure.ts";

export interface MenuDrawerBodyProps {
  onSelect: (destination: MenuDestination) => void;
}

// The masthead Menu drawer. The drawer title already names the campaign, so
// the body lists only the destination rows. Rows open the matching full-height
// subview, or leave the campaign for All campaigns. Tavola settings is added
// by a later checkpoint and deliberately absent here.
export function MenuDrawerBody({ onSelect }: MenuDrawerBodyProps) {
  return (
    <div className="menu-panel" data-testid="menu-panel">
      <ul className="menu-list" role="list">
        {MENU_DESTINATIONS.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className="menu-row"
              data-testid={entry.testId}
              onClick={() => onSelect(entry.id)}
            >
              {entry.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
