import { useEffect, useId, useState } from "react";
import { post } from "../../lib/api.js";
import { specSummary } from "../../lib/portalFormat.js";
import { FieldError } from "../Form.jsx";

const SUGGEST_MS = 250; // debounce between the last keystroke and the lookup

// Accepts { candidates: [{ part, score }] } or a bare list of parts or candidates.
export function normalizeCandidates(body) {
  const list = Array.isArray(body)
    ? body
    : body && Array.isArray(body.candidates) ? body.candidates
    : body && Array.isArray(body.matches) ? body.matches
    : body && Array.isArray(body.results) ? body.results
    : body && Array.isArray(body.items) ? body.items
    : [];
  return list
    .map((item) => {
      const part = item && item.part && typeof item.part === "object" ? item.part : item;
      const score = Number.isFinite(item && item.score) ? item.score : Number.isFinite(part && part.score) ? part.score : null;
      return part && part.id ? { part, score } : null;
    })
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * Part name box with live suggestions from POST /parts/match.
 * The parent owns `text` and `selected`; picking a suggestion calls onPick(part).
 */
export default function PartSearch({ text, onTextChange, selected, onPick, error }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState([]);
  const [status, setStatus] = useState("idle"); // idle | loading | ok | error
  const [active, setActive] = useState(-1);

  useEffect(() => {
    const q = text.trim();
    if (!open || q.length < 2) {
      setCandidates([]);
      setStatus("idle");
      return undefined;
    }
    let cancelled = false;
    setStatus("loading");
    const timer = setTimeout(async () => {
      try {
        const body = await post("/parts/match", { text: q });
        if (cancelled) return;
        setCandidates(normalizeCandidates(body));
        setStatus("ok");
        setActive(-1);
      } catch {
        if (cancelled) return;
        setCandidates([]);
        setStatus("error");
      }
    }, SUGGEST_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text, open]);

  const showList = open && text.trim().length >= 2 && status !== "idle";

  function pick(index) {
    const part = candidates[index]?.part;
    if (!part) return;
    setOpen(false);
    setActive(-1);
    onPick(part);
  }

  function onKeyDown(e) {
    if (!showList || status !== "ok" || candidates.length === 0) return;
    const n = candidates.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i < 0 ? 0 : (i + 1) % n));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i < 0 ? n - 1 : (i - 1 + n) % n));
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  }

  let items;
  if (status === "loading") {
    items = [<li key="loading" role="presentation" className="muted-note">Searching… [खोज रहे हैं]</li>];
  } else if (status === "error") {
    items = [
      <li key="error" role="presentation" className="suggestion-note">
        Part search is unavailable right now. Your words will be sent as typed. [पार्ट खोज उपलब्ध नहीं — आपके शब्द भेजे जाएंगे]
      </li>,
    ];
  } else if (candidates.length === 0) {
    items = [
      <li key="none" role="presentation" className="muted-note">
        No close match. Your words will be sent as typed. [कोई मेल नहीं — आपके शब्द भेजे जाएंगे]
      </li>,
    ];
  } else {
    items = candidates.map((c, i) => {
      const p = c.part;
      const meta = [p.category, p.part_number, specSummary(p.spec)].filter(Boolean).join(" · ");
      const match = Number.isFinite(c.score) ? ` · match ${Math.round(c.score * 100)}%` : "";
      return (
        <li
          key={p.id ?? i}
          id={`${listId}-${i}`}
          role="option"
          aria-selected={i === active}
          className="suggestion"
          onMouseDown={(e) => { e.preventDefault(); pick(i); }}
        >
          <strong>{p.canonical_name || p.id}</strong>
          <small className="muted-note">{`${meta}${match}`}</small>
        </li>
      );
    });
  }

  return (
    <div className="combobox">
      <input
        id="part-search"
        className="input"
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        aria-describedby="part-help part-error"
        aria-invalid={error ? "true" : undefined}
        placeholder="e.g. bearing 6205, बेयरिंग, belt"
        value={text}
        onChange={(e) => { onTextChange(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        onFocus={() => setOpen(true)}
      />
      <small id="part-help" className="muted-note">
        Type at least 2 letters and pick a match. Hindi, Marathi and English names all work. <span lang="hi">[कम से कम 2 अक्षर लिखें]</span>
      </small>
      {showList ? (
        <ul id={listId} role="listbox" aria-label="Part suggestions [पार्ट सुझाव]" className="suggestions">
          {items}
        </ul>
      ) : null}
      <p id="part-selected" aria-live="polite" className="selected-part">
        {selected ? (
          <small>{`Selected [चुना गया]: ${selected.canonical_name || selected.id}${selected.part_number ? ` · ${selected.part_number}` : ""}`}</small>
        ) : (
          <small className="muted-note">No part chosen yet. [अभी कोई पार्ट नहीं चुना गया]</small>
        )}
      </p>
      <FieldError id="part-error">{error}</FieldError>
    </div>
  );
}
