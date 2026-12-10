/** Admin only: check what was entered on the floor, then add it to inventory. Manage PINs. */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, fmtDate, fmtMoney, formatApiError } from "@/lib/api";
import { CATEGORIES, CONDITIONS } from "@/lib/brand";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Copy } from "lucide-react";

const card = "rounded-[11px] border border-[var(--ee-sidebar-border)] bg-white p-4 space-y-2.5";
const small = "text-[10px] tracking-[0.16em] uppercase font-semibold text-neutral-500";
const primary = "ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white";

const FLAG_TEXT = {
  no_consignor: () => "No consignor has this ID. Edit it before approving.",
  over_60_days: () => "Tag date is 60 or more days old. Approving it will show it as owed to the consignor.",
  possible_duplicate: (row) => `Duplicate of ${row.duplicate_of}, already in inventory. Approving keeps both and marks them.`,
  entered_twice: () => "Looks like this one was entered twice.",
};

const EDITABLE = [
  ["consignor_id", "Consignor ID", { inputMode: "numeric", maxLength: 4 }],
  ["tag_date", "Date on tag", { type: "date" }],
  ["price", "Price", { type: "number", inputMode: "decimal", step: "0.01", min: "0" }],
  ["size", "Size", { maxLength: 20 }],
  ["category", "Item", { options: CATEGORIES }],
  ["style", "Style", { maxLength: 40 }],
  ["color", "Color", { maxLength: 30 }],
  ["pattern", "Pattern", { maxLength: 30 }],
  ["brand", "Brand", { maxLength: 60 }],
  ["condition", "Condition", { options: ["", ...CONDITIONS] }],
  ["rack", "Rack", { maxLength: 20 }],
  ["notes", "Notes", { maxLength: 300 }],
];

const errorText = (e) => formatApiError(e?.response?.data?.detail) || e.message;

function EditForm({ row, busy, onSave, onCancel }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(EDITABLE.map(([k]) => [k, row[k] ?? ""])));
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ ...draft, price: Number(draft.price) });
      }}
    >
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {EDITABLE.map(([key, label, { options, ...props }]) => (
          <div key={key} className="min-w-0">
            <Label htmlFor={`${row.id}-${key}`} className={small}>{label}</Label>
            {options ? (
              <select
                id={`${row.id}-${key}`} value={draft[key]}
                onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                className="mt-1 h-9 w-full rounded-md border border-input bg-white px-2 text-[16px] md:text-[13px]"
              >
                {options.map((o) => <option key={o} value={o}>{o || "Not set"}</option>)}
              </select>
            ) : (
              <Input id={`${row.id}-${key}`} className="mt-1" value={draft[key]} {...props} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} />
            )}
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy} className={primary}>Save changes</Button>
      </div>
    </form>
  );
}

function ReviewCard({ row, onChanged }) {
  const [mode, setMode] = useState("view");
  const [busy, setBusy] = useState(false);
  const blocked = row.flags.includes("no_consignor");

  const run = async (request, done) => {
    setBusy(true);
    try {
      const { data } = await request();
      if (done) toast.success(done(data));
      setMode("view");
      await onChanged();
    } catch (e) {
      toast.error(errorText(e));
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={card} data-testid={`intake-review-${row.id}`}>
      <div className="rounded-[10px] bg-[var(--ee-magenta-soft)] px-3 py-2">
        <div className={small}>Consignor</div>
        <div className="text-[13px] mt-0.5 break-words">
          {row.consignor
            ? [row.consignor.name, `ID ${row.consignor.consignor_id}`, row.consignor.email].filter(Boolean).join(" · ")
            : `ID typed: ${row.consignor_id}`}
        </div>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <div className="font-medium text-[15px] break-words">{row.description}</div>
        <div className="text-[13px] tabular-nums">{row.size} · {fmtMoney(row.price)}</div>
      </div>
      <div className="text-[12px] text-neutral-500">
        {[
          `Tag date ${fmtDate(row.tag_date)}`,
          row.rack && `Rack ${row.rack}`,
          row.condition,
          `Added by ${row.added_by}`,
        ].filter(Boolean).join(" · ")}
      </div>
      {row.notes ? <div className="text-[12px] text-neutral-600 break-words">Note: {row.notes}</div> : null}
      {row.flags.map((flag) => (
        <div key={flag} className="rounded-md bg-[var(--ee-warning-bg)] px-3 py-2 text-[12px] flex items-start gap-2">
          {flag === "possible_duplicate" || flag === "entered_twice" ? <Copy size={13} className="mt-0.5 shrink-0 text-amber-700" /> : null}
          <span>{FLAG_TEXT[flag]?.(row) || flag}</span>
        </div>
      ))}

      {mode === "edit" ? (
        <EditForm
          row={row} busy={busy} onCancel={() => setMode("view")}
          onSave={(changes) => run(() => api.patch(`/intake/review/${row.id}`, changes))}
        />
      ) : mode === "reject" ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-[13px] mr-auto">Reject this item? It won't go into inventory.</span>
          <Button variant="outline" onClick={() => setMode("view")}>Keep it</Button>
          <Button disabled={busy} className="ee-btn-label bg-[#9a3b3b] hover:bg-[#7f2f2f] text-white" onClick={() => run(() => api.post(`/intake/review/${row.id}/reject`), () => "Rejected")}>
            Reject
          </Button>
        </div>
      ) : (
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setMode("reject")}>Reject</Button>
          <Button variant="outline" onClick={() => setMode("edit")}>Edit</Button>
          <Button disabled={busy || blocked} className={primary} onClick={() => run(() => api.post(`/intake/review/${row.id}/approve`), (d) => `Added as ${d.item_id}`)}>
            Approve
          </Button>
        </div>
      )}
    </li>
  );
}

function PinForm({ label, withName, onSave, onCancel }) {
  const [form, setForm] = useState({ name: "", pin: "", expires_on: "" });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const ready = form.pin.length === 6 && (!withName || form.name.trim());
  const submit = async (e) => {
    e.preventDefault();
    if (await onSave(form)) setForm({ name: "", pin: "", expires_on: "" });
  };
  return (
    <form onSubmit={submit} className="w-full grid grid-cols-2 gap-2 items-end">
      {withName ? (
        <label className={`${small} col-span-2`}>
          First name
          <Input className="mt-1 normal-case tracking-normal font-normal" maxLength={40} value={form.name} onChange={set("name")} />
        </label>
      ) : null}
      <label className={small}>
        6-digit PIN
        <Input
          autoFocus={!withName} className="mt-1 tracking-normal font-normal" inputMode="numeric" maxLength={6} autoComplete="off"
          value={form.pin} onChange={(e) => setForm((f) => ({ ...f, pin: e.target.value.replace(/\D/g, "") }))}
        />
      </label>
      <label className={small}>
        Last day (optional)
        <Input type="date" className="mt-1 normal-case tracking-normal font-normal" value={form.expires_on} onChange={set("expires_on")} />
      </label>
      <div className="col-span-2 flex gap-2 justify-end">
        {onCancel ? <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button> : null}
        <Button type="submit" disabled={!ready} className={primary}>{label}</Button>
      </div>
    </form>
  );
}

function PinRow({ name, record, onAdd, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState("");
  const update = async (changes, done) => {
    try {
      await api.patch(`/intake/pins/${record.id}`, changes);
      toast.success(done);
      setEditing(false);
      setPin("");
      await onChanged();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const status = !record
    ? "No PIN yet"
    : record.usable ? "Can sign in" : !record.on_team ? "No longer on the team" : record.active ? "Last day has passed" : "Switched off";
  return (
    <li className="py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 mr-auto">
        <div className="text-[14px] font-medium break-words">{name}</div>
        <div className="text-[12px] text-neutral-500">{status}</div>
      </div>
      {!record ? (
        editing ? null : <Button variant="outline" onClick={() => setEditing(true)}>Set PIN</Button>
      ) : (
        <>
          {editing ? null : <Button variant="outline" onClick={() => setEditing(true)}>New PIN</Button>}
          <Switch
            checked={record.active} aria-label={`${name} can sign in`}
            onCheckedChange={(active) => update({ active }, active ? "Switched on" : "Switched off and signed out")}
          />
          <label className="w-full flex items-center justify-between gap-2 text-[12px] text-neutral-600">
            Last day
            <Input
              type="date" className="w-[175px]" defaultValue={record.expires_on || ""}
              onBlur={(e) => {
                const day = e.target.value || null;
                if (day !== (record.expires_on || null)) update({ expires_on: day }, "Last day saved");
              }}
            />
          </label>
        </>
      )}
      {editing && !record ? (
        <PinForm label="Save PIN" onCancel={() => setEditing(false)} onSave={onAdd} />
      ) : null}
      {editing && record ? (
        <form className="w-full flex items-center justify-end gap-2" onSubmit={(e) => { e.preventDefault(); update({ pin }, "PIN changed"); }}>
          <Input autoFocus className="w-[110px]" inputMode="numeric" maxLength={6} placeholder="6 digits" aria-label={`New PIN for ${name}`} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
          <Button type="submit" disabled={pin.length !== 6} className={primary}>Save</Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </form>
      ) : null}
    </li>
  );
}

const firstName = (person) => (person.name || person.email || "").split(" ")[0];

function Pins() {
  const [pins, setPins] = useState([]);
  const [team, setTeam] = useState([]);
  const load = useCallback(async () => {
    try {
      const [p, u] = await Promise.all([api.get("/intake/pins"), api.get("/auth/users")]);
      setPins(p.data);
      setTeam([...u.data].sort((a, b) => firstName(a).localeCompare(firstName(b))));
    } catch (e) {
      toast.error(errorText(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const add = async (body) => {
    try {
      await api.post("/intake/pins", { ...body, expires_on: body.expires_on || null });
      toast.success("PIN added");
      await load();
      return true;
    } catch (err) {
      toast.error(errorText(err));
      return false;
    }
  };

  const link = `${window.location.origin}/floor`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copied");
    } catch {
      toast.message(link);
    }
  };

  const others = pins.filter((p) => !p.user_id || !p.on_team);
  const list = "divide-y divide-[var(--ee-sidebar-border)]";

  return (
    <section className={card} aria-labelledby="intake-pins">
      <h2 id="intake-pins" className="ee-section-header text-lg">Team PINs</h2>
      <p className="text-[12px] text-neutral-500">
        Everyone adds items with their own PIN. Switch it off when someone leaves.
      </p>
      <Button type="button" variant="outline" onClick={copy}>Copy sign-in link</Button>
      <h3 className={`${small} pt-2`}>Team</h3>
      <ul className={list}>
        {team.map((person) => (
          <PinRow
            key={person.id} name={firstName(person)} record={pins.find((p) => p.user_id === person.id)}
            onAdd={({ pin, expires_on }) => add({ user_id: person.id, pin, expires_on })} onChanged={load}
          />
        ))}
      </ul>
      <h3 className={`${small} pt-2`}>Interns</h3>
      <ul className={list}>
        {others.map((p) => <PinRow key={p.id} name={p.name} record={p} onChanged={load} />)}
      </ul>
      <PinForm label="Add intern" withName onSave={add} />
    </section>
  );
}

export default function IntakeReview() {
  const [rows, setRows] = useState(null);
  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/intake/review");
      setRows(data);
    } catch (e) {
      toast.error(errorText(e));
      setRows((r) => r || []);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="px-4 sm:px-6 md:px-10 py-6 md:py-8 space-y-4 min-w-0 max-w-6xl">
      <Link to="/inventory" className="inline-block text-[13px] font-medium text-[var(--ee-magenta)] hover:underline">← Inventory</Link>
      <PageHeader
        title="Intake review"
        testid="intake-review-title"
        subtitle={rows ? `${rows.length} waiting` : "Loading…"}
        actions={<Button variant="outline" onClick={load}>Refresh</Button>}
      />
      {/* Wide screens: items on the left, PINs alongside. Otherwise stacked, two items across on landscape tablets. */}
      <div className="grid gap-4 items-start xl:grid-cols-[minmax(0,1fr)_380px]">
        {rows?.length === 0 ? (
          <div className={`${card} text-[13px] text-neutral-500`}>Nothing is waiting for review.</div>
        ) : (
          <ul className="grid gap-3 items-start lg:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
            {(rows || []).map((row) => <ReviewCard key={row.id} row={row} onChanged={load} />)}
          </ul>
        )}
        <Pins />
      </div>
    </div>
  );
}
