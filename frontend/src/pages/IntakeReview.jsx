/** Admin only: check what interns entered, then add it to inventory. Manage their PINs. */
import { useCallback, useEffect, useState } from "react";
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

function PinRow({ record, onChanged }) {
  const [pin, setPin] = useState(null);
  const update = async (changes, done) => {
    try {
      await api.patch(`/intake/pins/${record.id}`, changes);
      toast.success(done);
      setPin(null);
      await onChanged();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <li className="py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="min-w-0 mr-auto">
        <div className="text-[14px] font-medium break-words">{record.name}</div>
        <div className="text-[12px] text-neutral-500">
          {record.usable ? "Can sign in" : record.active ? "Last day has passed" : "Switched off"}
        </div>
      </div>
      <label className="flex items-center gap-2 text-[12px] text-neutral-600">
        Last day
        <Input
          type="date" className="w-[175px]" defaultValue={record.expires_on || ""}
          onBlur={(e) => {
            const day = e.target.value || null;
            if (day !== (record.expires_on || null)) update({ expires_on: day }, "Last day saved");
          }}
        />
      </label>
      {pin === null ? (
        <Button variant="outline" onClick={() => setPin("")}>New PIN</Button>
      ) : (
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); update({ pin }, "PIN changed"); }}>
          <Input autoFocus className="w-[110px]" inputMode="numeric" maxLength={6} placeholder="6 digits" aria-label={`New PIN for ${record.name}`} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
          <Button type="submit" disabled={pin.length !== 6} className={primary}>Save</Button>
          <Button type="button" variant="ghost" onClick={() => setPin(null)}>Cancel</Button>
        </form>
      )}
      <Switch
        checked={record.active} aria-label={`${record.name} can sign in`}
        onCheckedChange={(active) => update({ active }, active ? "Switched on" : "Switched off and signed out")}
      />
    </li>
  );
}

function Pins() {
  const [pins, setPins] = useState([]);
  const [form, setForm] = useState({ name: "", pin: "", expires_on: "" });
  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/intake/pins");
      setPins(data);
    } catch (e) {
      toast.error(errorText(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const add = async (e) => {
    e.preventDefault();
    try {
      await api.post("/intake/pins", { name: form.name, pin: form.pin, expires_on: form.expires_on || null });
      setForm({ name: "", pin: "", expires_on: "" });
      toast.success("PIN added");
      await load();
    } catch (err) {
      toast.error(errorText(err));
    }
  };
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <section className={card} aria-labelledby="intake-pins">
      <h2 id="intake-pins" className="ee-section-header text-lg">Intern PINs</h2>
      <p className="text-[12px] text-neutral-500">
        Interns sign in at <span className="break-all">{window.location.origin}/intake</span>. A PIN only lets them add items.
      </p>
      <ul className="divide-y divide-[var(--ee-sidebar-border)]">
        {pins.map((p) => <PinRow key={p.id} record={p} onChanged={load} />)}
      </ul>
      <form onSubmit={add} className="grid grid-cols-1 sm:grid-cols-[1fr_130px_160px_auto] gap-3 items-end">
        <div>
          <Label htmlFor="pin-name" className={small}>Intern's name</Label>
          <Input id="pin-name" className="mt-1" maxLength={40} value={form.name} onChange={set("name")} />
        </div>
        <div>
          <Label htmlFor="pin-code" className={small}>6-digit PIN</Label>
          <Input id="pin-code" className="mt-1" inputMode="numeric" maxLength={6} autoComplete="off" value={form.pin} onChange={(e) => setForm((f) => ({ ...f, pin: e.target.value.replace(/\D/g, "") }))} />
        </div>
        <div>
          <Label htmlFor="pin-last" className={small}>Last day (optional)</Label>
          <Input id="pin-last" type="date" className="mt-1" value={form.expires_on} onChange={set("expires_on")} />
        </div>
        <Button type="submit" disabled={!form.name.trim() || form.pin.length !== 6} className={primary}>Add PIN</Button>
      </form>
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
    <div className="px-4 sm:px-6 md:px-10 py-6 md:py-8 space-y-4 min-w-0 max-w-4xl">
      <PageHeader
        title="Intake review"
        testid="intake-review-title"
        subtitle={rows ? `${rows.length} waiting` : "Loading…"}
        actions={<Button variant="outline" onClick={load}>Refresh</Button>}
      />
      {rows?.length === 0 ? <div className={`${card} text-[13px] text-neutral-500`}>Nothing is waiting for review.</div> : null}
      <ul className="space-y-3">
        {(rows || []).map((row) => <ReviewCard key={row.id} row={row} onChanged={load} />)}
      </ul>
      <Pins />
    </div>
  );
}
