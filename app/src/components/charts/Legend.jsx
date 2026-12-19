export default function Legend({ items, vertical = false }) {
  return (
    <ul className={`chart-legend${vertical ? " vertical" : ""}`} aria-label="Legend">
      {items.map((it, i) => (
        <li key={i}>
          <i style={{ background: it.color }} aria-hidden="true" />
          {it.text}
        </li>
      ))}
    </ul>
  );
}
