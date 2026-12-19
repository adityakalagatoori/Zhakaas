import { NavLink, Link } from "react-router-dom";

// Same nav order as the old web/landing.html header: Home, Factory, Supplier, Ops, Map.
export const NAV_LINKS = [
  { to: "/", label: "Home", end: true },
  { to: "/factory", label: "Factory" },
  { to: "/supplier", label: "Supplier" },
  { to: "/ops", label: "Ops" },
  { to: "/map", label: "Map" },
];

export default function Header() {
  return (
    <header className="site-header">
      <Link className="brand" to="/">SpareSetu</Link>
      <nav aria-label="Primary">
        <ul>
          {NAV_LINKS.map((link) => (
            <li key={link.to}>
              <NavLink to={link.to} end={link.end}>
                {link.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
