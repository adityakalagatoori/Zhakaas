import { fmtNum } from "../../lib/format.js";

// Tone: 0 is OK, up to 5% of the base is Watch, anything more is Action. No count means "No feed".
function toneOf(item) {
  if (item.count == null) return { tone: "na", label: "No feed", rate: null };
  const rate = item.base ? item.count / item.base : null;
  if (item.count === 0) return { tone: "ok", label: "OK", rate };
  if (rate != null && rate <= 0.05) return { tone: "warn", label: "Watch", rate };
  return { tone: "bad", label: "Action", rate };
}

export default function QualityList({ items }) {
  return (
    <ul className="ops-dq-list" aria-label="Data quality checks">
      {items.map((it) => {
        const { tone, label, rate } = toneOf(it);
        const countText = it.count == null ? "n/a" : fmtNum(it.count);
        const rateText = rate == null ? "" : " · " + fmtNum(rate * 100, 1) + "%";
        return (
          <li key={it.name} className="ops-dq-row">
            <div>
              <p className="ops-dq-name">{it.name}</p>
              <p className="ops-dq-note">{it.note}</p>
            </div>
            <div className="ops-dq-right">
              <span className={`ops-pill tone-${tone}`}>{label}</span>
              <span className="ops-dq-count">
                {countText}
                {rateText}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
