/**
 * Row of headline numbers above a list. Tiles with `onClick` act as filters
 * (`active` marks the one applied).
 */
export function SummaryTiles({ tiles, label }) {
  return (
    <div className="overview-tiles summary-tiles" role="group" aria-label={label}>
      {tiles.map((tile) => {
        const Icon = tile.icon;
        const content = (
          <>
            <span className="overview-tile__label">
              {Icon && <Icon aria-hidden="true" />}
              {tile.label}
            </span>
            <span className="overview-tile__value">{tile.value}</span>
            {tile.hint && <span className="overview-tile__hint">{tile.hint}</span>}
          </>
        );
        return tile.onClick ? (
          <button
            key={tile.label}
            type="button"
            className={`overview-tile ${tile.active ? "is-active" : ""}`}
            aria-pressed={Boolean(tile.active)}
            onClick={tile.onClick}
          >
            {content}
          </button>
        ) : (
          <div key={tile.label} className="overview-tile overview-tile--static">
            {content}
          </div>
        );
      })}
    </div>
  );
}
