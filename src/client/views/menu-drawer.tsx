import { MENU_DESTINATIONS, type MenuDestination } from "../pure.ts";

export interface MenuDrawerBodyProps {
  campaignTitle: string;
  onSelect: (destination: MenuDestination) => void;
}

// The masthead Menu drawer. Rows open the matching full-height subview, or
// leave the campaign for All campaigns. Tavola settings is added by a later
// checkpoint and deliberately absent here.
export function MenuDrawerBody({ campaignTitle, onSelect }: MenuDrawerBodyProps) {
  return (
    <div className="menu-panel" data-testid="menu-panel">
      <p className="drawer-meta" data-testid="menu-campaign-name">
        {campaignTitle}
      </p>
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
