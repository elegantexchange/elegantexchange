/** Intern intake: PIN, one folding form, saved, end of shift.
 *
 * Nothing is stored on the phone. The token and the half-filled form live in
 * memory, so closing the page or ending the shift clears them, and there is no
 * way here to look at anything already saved.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { isBackendConfigured } from "@/lib/api";
import { WORDMARK_URL, CONDITIONS } from "@/lib/brand";
import {
  BRANDS, COMMON_PATTERNS, MONTHS, PATTERNS, STYLES, TAG_COLORS,
  intakeApi, intakeError, newRef, shortDate, tagSizes, toIso,
} from "@/lib/intake";
import "@/pages/Intake.css";

const END_SCREEN_MS = 4000;
const PRICE_RE = /^\d{0,5}(\.\d{0,2})?$/;

const blankForm = () => ({
  ref: newRef(),
  id: "", date: "", category: "", style: "", color: "", pattern: "",
  size: "", brand: "", condition: "", price: "", notes: "",
  styleOther: "", colorOther: "", patternOther: "", sizeOther: "",
});

const pieceName = (f) => {
  const pattern = val(f, "pattern");
  return [val(f, "color"), pattern === "Solid" ? "" : pattern.toLowerCase(), (val(f, "style") || f.styleOther || f.category).toLowerCase()]
    .filter(Boolean).join(" ");
};

/** A choice, or what was typed after tapping "Other". */
const val = (f, key) => (f[key] === "Other" ? f[`${key}Other`].trim() : f[key]);

const itemLabel = (f) =>
  f.category && [f.category, val(f, "style")].filter(Boolean).join(" · ");

const FIELDS = [
  { key: "id", title: "Consignor ID", required: true, show: (f) => f.id, done: (f) => f.id.length === 4 },
  { key: "date", title: "Date on tag", required: true, show: (f) => shortDate(f.date), done: (f) => !!f.date },
  {
    key: "item", title: "Item", required: true, show: itemLabel,
    done: (f) => !!f.category && (f.category === "Other" ? !!f.styleOther.trim() : !!val(f, "style")),
  },
  {
    key: "color", title: "Color and pattern", required: true,
    show: (f) => `${val(f, "color")} · ${val(f, "pattern")}`,
    done: (f) => !!val(f, "color") && !!val(f, "pattern"),
  },
  { key: "size", title: "Size", required: true, show: (f) => val(f, "size"), done: (f) => !!val(f, "size") },
  { key: "brand", title: "Brand", show: (f) => f.brand, done: (f) => !!f.brand },
  { key: "condition", title: "Condition", show: (f) => f.condition, done: (f) => !!f.condition },
  { key: "price", title: "Price", required: true, show: (f) => f.price && `$${f.price}`, done: (f) => Number(f.price) > 0 },
  { key: "notes", title: "Notes (optional)", show: (f) => f.notes, done: (f) => !!f.notes },
];

const REQUIRED = FIELDS.filter((x) => x.required);
const missingFrom = (f) => REQUIRED.filter((x) => !x.done(f));

/** The next empty row after this one, else the first required one still empty. */
function nextOpen(f, key) {
  const from = FIELDS.findIndex((x) => x.key === key);
  const later = FIELDS.find((x, i) => i > from && x.key !== "notes" && !x.done(f));
  return (later || missingFrom(f)[0])?.key || "";
}

function Choices({ value, options, onPick, columns = 3, label }) {
  return (
    <div className="ik-grid" role="group" aria-label={label} style={{ "--cols": columns }}>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} className={`ik-opt ${value === o ? "is-on" : ""}`} onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function Typed({ value, onChange, onNext, placeholder, maxLength = 30, inputMode }) {
  return (
    <>
      <input
        className="ik-input" value={value} placeholder={placeholder} aria-label={placeholder}
        maxLength={maxLength} inputMode={inputMode} autoFocus
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && value.trim() && onNext()}
      />
      <button type="button" className={`ik-cta ${value.trim() ? "" : "is-off"}`} onClick={() => value.trim() && onNext()}>
        Next
      </button>
    </>
  );
}

function Calendar({ value, onPick }) {
  const today = new Date();
  const start = value ? new Date(`${value}T00:00:00`) : today;
  const [view, setView] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const step = (by) => {
    const d = new Date(view.y, view.m + by, 1);
    setView({ y: d.getFullYear(), m: d.getMonth() });
  };
  const todayIso = toIso(today.getFullYear(), today.getMonth(), today.getDate());
  const atLatest = view.y === today.getFullYear() && view.m === today.getMonth();
  const lead = new Date(view.y, view.m, 1).getDay();
  const days = new Date(view.y, view.m + 1, 0).getDate();
  return (
    <>
      <div className="ik-row">
        <button type="button" className="ik-arrow" aria-label="Previous month" onClick={() => step(-1)}>‹</button>
        <b>{MONTHS[view.m]} {view.y}</b>
        <button type="button" className="ik-arrow" aria-label="Next month" disabled={atLatest} onClick={() => step(1)}>›</button>
      </div>
      <div className="ik-cal">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => <span key={d}>{d}</span>)}
        {Array.from({ length: lead }, (_, i) => <i key={`x${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const iso = toIso(view.y, view.m, i + 1);
          return (
            <button key={iso} type="button" className={value === iso ? "is-on" : ""} disabled={iso > todayIso} onClick={() => onPick(iso)}>
              {i + 1}
            </button>
          );
        })}
      </div>
    </>
  );
}

// The end screen has its own large logo, so it turns the top one off.
function Shell({ children, left, right, wide }) {
  return (
    <main className={`ik ${wide ? "ik-wide" : ""}`}>
      <div className="ik-top">
        {left}
        <img className="ik-mark" src={WORDMARK_URL} alt="Elegant Exchange" />
        {right}
      </div>
      {children}
    </main>
  );
}

// Tablet and desktop only (hidden on phones): what this person has logged so far.
// Built from what they typed on this screen; nothing is read back from the server.
function ShiftLog({ form, log }) {
  const now = pieceName(form);
  return (
    <aside className="ik-side" aria-label="This shift">
      <div className="ik-lab">This shift</div>
      <div className="ik-log">
        <div className="ik-log-row is-now">
          <span>{now || "New piece"}<small>{[form.id, val(form, "size"), form.price && `$${form.price}`].filter(Boolean).join(" · ") || "\u00a0"}</small></span>
          <em>Now</em>
        </div>
        {log.map((r) => (
          <div className="ik-log-row" key={r.ref}>
            <span>{r.name}<small>{[r.id, r.size, `$${r.price}`].filter(Boolean).join(" · ")}</small></span>
            <em>Saved</em>
          </div>
        ))}
      </div>
    </aside>
  );
}

function PinScreen({ onSignedIn, notice }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const type = async (raw) => {
    const next = raw.replace(/\D/g, "").slice(0, 6);
    setPin(next);
    setError("");
    if (next.length < 6) return;
    setBusy(true);
    try {
      const { data } = await intakeApi.post("/intake/login", { pin: next });
      onSignedIn(data.token);
    } catch (e) {
      setError(intakeError(e));
      setPin("");
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="ik-body">
        <div className="ik-mid">
          <div className="ik-title">Enter your PIN</div>
          <div className="ik-pin">
            <div className="ik-boxes" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <i key={i} className={i === pin.length ? "is-cur" : ""}>{i < pin.length ? "•" : ""}</i>
              ))}
            </div>
            <input
              data-testid="intake-pin" value={pin} inputMode="numeric" autoComplete="off" autoFocus
              disabled={busy || !isBackendConfigured} aria-label="Enter your 6 digit PIN"
              onChange={(e) => type(e.target.value)}
            />
          </div>
          <div className="ik-small" role="status">{busy ? "Checking…" : "Your own 6 digits"}</div>
          {error || notice ? <div className="ik-error" role="alert">{error || notice}</div> : null}
        </div>
      </div>
    </Shell>
  );
}

export default function Intake() {
  const [token, setToken] = useState("");
  const [screen, setScreen] = useState("pin");
  const [form, setForm] = useState(blankForm);
  const [open, setOpen] = useState("id");
  const [morePatterns, setMorePatterns] = useState(false);
  const [colorQuery, setColorQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [log, setLog] = useState([]);
  // Set after "Next piece": a different consignor means a different tag date.
  const carriedId = useRef("");
  const openRow = useRef(null);

  useEffect(() => {
    document.title = "Intake · Elegant Exchange";
    // Lets the notch and home-bar padding work on this page only, and paints
    // the page background edge to edge on wide screens.
    const meta = document.querySelector('meta[name="viewport"]');
    const prev = meta ? meta.getAttribute("content") : null;
    if (meta && prev && !prev.includes("viewport-fit")) meta.setAttribute("content", `${prev}, viewport-fit=cover`);
    document.documentElement.classList.add("ik-on");
    return () => {
      if (meta && prev) meta.setAttribute("content", prev);
      document.documentElement.classList.remove("ik-on");
    };
  }, []);

  useEffect(() => {
    openRow.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [open, screen]);

  useEffect(() => {
    if (screen !== "end") return undefined;
    const timer = setTimeout(() => setScreen("pin"), END_SCREEN_MS);
    return () => clearTimeout(timer);
  }, [screen]);

  const reset = useCallback(() => {
    setForm(blankForm());
    setOpen("id");
    setColorQuery("");
    setMorePatterns(false);
    setError("");
    carriedId.current = "";
  }, []);

  const endShift = () => {
    setLog([]);
    setToken("");
    setNotice("");
    reset();
    setScreen("end");
  };

  /** Any edit gets a new reference, so a changed item is never mistaken for a retry. */
  const change = (patch) => {
    const next = { ...form, ...patch, ref: newRef() };
    setForm(next);
    setError("");
    return next;
  };
  const pick = (patch, key, advance = true) => {
    const next = change(patch);
    if (advance) setOpen(nextOpen(next, key));
  };

  const typeId = (raw) => {
    const id = raw.replace(/\D/g, "").slice(0, 4);
    if (id.length === 4 && carriedId.current && id !== carriedId.current) {
      carriedId.current = "";
      change({ id, date: "" });
      setOpen("date");
      return;
    }
    pick({ id }, "id", id.length === 4);
  };

  const save = async () => {
    const missing = missingFrom(form);
    if (missing.length) {
      setOpen(missing[0].key);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await intakeApi.post(
        "/intake/items",
        {
          client_ref: form.ref,
          consignor_id: form.id,
          tag_date: form.date,
          category: form.category,
          style: form.category === "Other" ? form.styleOther.trim() : val(form, "style"),
          color: val(form, "color"),
          pattern: val(form, "pattern"),
          size: val(form, "size"),
          brand: form.brand.trim(),
          condition: form.condition,
          price: Number(form.price),
          notes: form.notes.trim(),
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setLog((l) => [{ ref: form.ref, name: pieceName(form) || form.category, id: form.id, size: val(form, "size"), price: form.price }, ...l].slice(0, 100));
      setScreen("saved");
    } catch (e) {
      if (e?.response?.status === 401) {
        // Keep what they typed; it comes back once they sign in again.
        setToken("");
        setNotice(intakeError(e));
        setScreen("pin");
      } else {
        setError(intakeError(e));
      }
    } finally {
      setSaving(false);
    }
  };

  const nextPiece = () => {
    const { id, date } = form;
    carriedId.current = id;
    setForm({ ...blankForm(), id, date });
    setColorQuery("");
    setMorePatterns(false);
    setOpen("item");
    setScreen("form");
  };

  if (screen === "pin") {
    return (
      <PinScreen
        notice={isBackendConfigured ? notice : "This app isn't connected to its server."}
        onSignedIn={(t) => {
          setToken(t);
          setNotice("");
          setScreen("form");
        }}
      />
    );
  }

  const count = (
    <span className="ik-cnt" data-testid="intake-count">
      <b>{log.length}</b><span className="ik-cnt-w"> {log.length === 1 ? "piece" : "pieces"}</span> this shift
    </span>
  );

  if (screen === "end") {
    return (
      <main className="ik ik-done">
        <img className="ik-logo" src={WORDMARK_URL} alt="Elegant Exchange" />
        <div className="ik-rule" />
        <div className="ik-title">Thank you for today.</div>
      </main>
    );
  }

  if (screen === "saved") {
    const rows = [
      ["Item", [val(form, "color"), val(form, "pattern") === "Solid" ? "" : val(form, "pattern").toLowerCase(), (val(form, "style") || form.styleOther || form.category).toLowerCase()].filter(Boolean).join(" ")],
      ["Size", val(form, "size")],
      ["Price", `$${form.price}`],
      ["Consignor ID", form.id],
    ];
    return (
      <Shell left={count}>
        <div className="ik-body">
          <div className="ik-mid" data-testid="intake-saved">
            <svg className="ik-check" viewBox="0 0 80 80" aria-hidden="true">
              <path pathLength="1" d="M40 4a36 36 0 1 1-.1 0" />
              <path pathLength="1" d="M25 41l11 11 21-23" />
            </svg>
            <div className="ik-title" role="status">Saved</div>
            <div className="ik-lines">
              {rows.map(([k, v]) => <div key={k}>{k}<b>{v}</b></div>)}
            </div>
          </div>
          <div className="ik-low">
            <button type="button" className="ik-cta" onClick={nextPiece}>Next piece</button>
            <button type="button" className="ik-sec" onClick={endShift}>End shift</button>
          </div>
        </div>
      </Shell>
    );
  }

  const missing = missingFrom(form);
  // After typing an "Other", move on only once that whole row is filled in.
  const finishRow = (key) => {
    if (FIELDS.find((x) => x.key === key).done(form)) setOpen(nextOpen(form, key));
  };
  const typedField = (key, placeholder, extra = {}) =>
    form[key] === "Other" ? (
      <Typed
        value={form[`${key}Other`]} placeholder={placeholder} {...extra}
        onChange={(v) => change({ [`${key}Other`]: v })}
        onNext={() => finishRow(key === "style" ? "item" : key === "pattern" ? "color" : key)}
      />
    ) : null;

  const controls = {
    id: () => (
      <input
        className="ik-input" data-testid="intake-consignor-id" value={form.id} inputMode="numeric" autoFocus
        maxLength={4} placeholder="4 digits from the tag" aria-label="Consignor ID" autoComplete="off"
        onChange={(e) => typeId(e.target.value)}
      />
    ),
    date: () => <Calendar value={form.date} onPick={(date) => pick({ date }, "date")} />,
    item: () => (
      <>
        <Choices
          label="Item" value={form.category} options={Object.keys(STYLES)}
          onPick={(category) => change({ category, style: "", styleOther: "", size: tagSizes(category)[0] === "One size" ? "One size" : "", sizeOther: "" })}
        />
        {form.category && STYLES[form.category].length ? (
          <>
            <div className="ik-sub">Style</div>
            <Choices label="Style" value={form.style} options={[...STYLES[form.category], "Other"]} onPick={(style) => pick({ style }, "item", style !== "Other")} />
            {typedField("style", "Type the style", { maxLength: 40 })}
          </>
        ) : null}
        {form.category === "Other" ? (
          <Typed value={form.styleOther} placeholder="Type the item" maxLength={40} onChange={(styleOther) => change({ styleOther })} onNext={() => finishRow("item")} />
        ) : null}
      </>
    ),
    color: () => {
      const q = colorQuery.trim().toLowerCase();
      const shown = (q ? TAG_COLORS.filter((c) => c.toLowerCase().includes(q)) : TAG_COLORS).slice(0, 8);
      if (form.color && form.color !== "Other" && !shown.includes(form.color)) shown.splice(7, 1, form.color);
      const patterns = morePatterns ? PATTERNS : [...PATTERNS.slice(0, COMMON_PATTERNS), "Other"];
      if (form.pattern && !patterns.includes(form.pattern)) patterns.splice(COMMON_PATTERNS, 0, form.pattern);
      const both = (patch) => {
        const next = change(patch);
        const settled = val(next, "color") && val(next, "pattern") && next.color !== "Other" && next.pattern !== "Other";
        if (settled) setOpen(nextOpen(next, "color"));
      };
      return (
        <>
          <div className="ik-sub">Color</div>
          <input className="ik-input" value={colorQuery} placeholder="Type to find a color" aria-label="Type to find a color" onChange={(e) => setColorQuery(e.target.value)} />
          <Choices label="Color" value={form.color} options={[...shown, "Other"]} onPick={(color) => { setColorQuery(""); both({ color }); }} />
          {typedField("color", "Type the color")}
          <div className="ik-sub">Pattern</div>
          <Choices label="Pattern" value={form.pattern} options={patterns} onPick={(pattern) => both({ pattern })} />
          {typedField("pattern", "Type the pattern")}
          <button type="button" className="ik-link" onClick={() => setMorePatterns((v) => !v)}>
            {morePatterns ? "Fewer patterns" : "More patterns"}
          </button>
        </>
      );
    },
    size: () =>
      form.category ? (
        <>
          <Choices label="Size" columns={4} value={form.size} options={tagSizes(form.category)} onPick={(size) => pick({ size }, "size", size !== "Other")} />
          {typedField("size", "Type the size", { maxLength: 20 })}
        </>
      ) : (
        <div className="ik-sub">Pick the item first to see its sizes.</div>
      ),
    brand: () => (
      <>
        <input
          className="ik-input" value={form.brand} list="ik-brands" maxLength={60} placeholder="Start typing, if shown" aria-label="Brand"
          onChange={(e) => change({ brand: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && setOpen(nextOpen(form, "brand"))}
        />
        <datalist id="ik-brands">{BRANDS.map((b) => <option key={b} value={b} />)}</datalist>
        <button type="button" className="ik-cta" onClick={() => setOpen(nextOpen(form, "brand"))}>
          {form.brand ? "Next" : "No brand, skip"}
        </button>
      </>
    ),
    condition: () => <Choices label="Condition" value={form.condition} options={CONDITIONS} onPick={(condition) => pick({ condition }, "condition")} />,
    price: () => (
      <Typed
        value={form.price} placeholder="$ from the tag" inputMode="decimal" maxLength={8}
        onChange={(v) => PRICE_RE.test(v) && change({ price: v })}
        onNext={() => setOpen(nextOpen(form, "price"))}
      />
    ),
    notes: () => (
      <>
        <input
          className="ik-input" value={form.notes} maxLength={300} placeholder="Flaws, set, details" aria-label="Notes"
          onChange={(e) => change({ notes: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && setOpen("")}
        />
        <button type="button" className="ik-cta" onClick={() => setOpen("")}>Done</button>
      </>
    ),
  };

  const group = (title, fields) => (
    <>
      <div className="ik-lab">{title}</div>
      <div className="ik-group">
        {fields.map((field) => {
          const isOpen = open === field.key;
          const shown = field.done(form) ? field.show(form) : "";
          return (
            <div key={field.key} ref={isOpen ? openRow : null} className={`ik-item ${isOpen ? "is-open" : ""}`}>
              <button type="button" className="ik-head" aria-expanded={isOpen} data-testid={`intake-row-${field.key}`} onClick={() => setOpen(isOpen ? "" : field.key)}>
                <span>{field.title}</span>
                {!isOpen && shown ? <b>{shown}</b> : null}
              </button>
              {isOpen ? <div className="ik-inner">{controls[field.key]()}</div> : null}
            </div>
          );
        })}
      </div>
    </>
  );

  return (
    <Shell wide left={count} right={<button type="button" className="ik-end" onClick={endShift}>End shift</button>}>
      <div className="ik-bar"><i style={{ width: `${((REQUIRED.length - missing.length) / REQUIRED.length) * 100}%` }} /></div>
      <div className="ik-split">
        <ShiftLog form={form} log={log} />
        <div className="ik-body">
          {group("From the tag", FIELDS.slice(0, 2))}
          {group("The piece", FIELDS.slice(2))}
        </div>
      </div>
      <div className="ik-foot">
        {error ? <div className="ik-error" role="alert">{error}</div> : null}
        <button type="button" data-testid="intake-save" className={`ik-cta ${missing.length ? "is-off" : ""}`} disabled={saving} onClick={save}>
          {saving ? "Saving…" : missing.length ? `${missing.length} left to fill in` : "Save item"}
        </button>
      </div>
    </Shell>
  );
}
