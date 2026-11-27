import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { api, formatApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { isAdmin } from "@/lib/auth";
import { formatPhoneInput, localDateToIso, phoneFieldValue } from "@/lib/consignorForm";
import DateField from "@/components/DateField";
import PhoneLink from "@/components/PhoneLink";
import IntakeDialog from "@/components/IntakeDialog";
import { DropOffStartDialog } from "@/pages/Dashboard";
import {
  addMinutes,
  fmtClock,
  fmtLength,
  purposeStyle,
} from "@/lib/appointments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ResponsiveModal,
  ResponsiveModalContent,
  ResponsiveModalFooter,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
} from "@/components/ResponsiveModal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import {
  CalendarCheck2,
  CalendarClock,
  CalendarPlus,
  CalendarX2,
  ChevronRight,
  PackagePlus,
  RefreshCw,
} from "lucide-react";

const ease = [0.22, 1, 0.36, 1];
const panel =
  "rounded-[11px] border border-[var(--ee-sidebar-border)] bg-[var(--ee-panel)]";
const fieldLabel = "text-[10px] tracking-[0.18em] uppercase font-semibold";

/** Fallback if /appointments/options can't load; order matches the booking menu. */
const DEFAULT_OPTIONS = {
  purposes: [
    { value: "consultation", label: "New consignor consultation" },
    { value: "personal_shopping", label: "Personal shopping" },
    { value: "drop_off", label: "Consignment drop-off" },
    { value: "pickup", label: "Pick up unsold items" },
    { value: "other", label: "Other" },
  ],
  durations: [15, 30, 45, 60, 90],
  default_duration: 30,
};

const VIEWS = [
  { id: "upcoming", label: "Upcoming" },
  { id: "past", label: "Past" },
  { id: "cancelled", label: "Cancelled" },
];

/** 15-minute slots from 8:00 AM to 8:00 PM. */
const TIME_SLOTS = Array.from({ length: 49 }, (_, i) => {
  const mins = 8 * 60 + i * 15;
  const hh = String(Math.floor(mins / 60)).padStart(2, "0");
  const mm = String(mins % 60).padStart(2, "0");
  return `${hh}:${mm}`;
});

function dayLabel(iso) {
  const today = localDateToIso(new Date());
  const tomorrow = localDateToIso(new Date(Date.now() + 86400000));
  if (iso === today) return "Today";
  if (iso === tomorrow) return "Tomorrow";
  const d = new Date(`${iso}T12:00:00`);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function whenLabel(iso) {
  const label = dayLabel(iso);
  return label === "Today" || label === "Tomorrow" ? label.toLowerCase() : `on ${label}`;
}

function groupByDay(rows) {
  const groups = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    if (last && last.date === r.date) last.items.push(r);
    else groups.push({ date: r.date, items: [r] });
  }
  return groups;
}

function savedToast(appt, verb) {
  if (appt.calendar_status === "synced") {
    toast.success(`${verb} · on Google Calendar`);
  } else if (appt.calendar_status === "failed") {
    toast.warning(`${verb}, but Google Calendar wasn't updated. ${appt.calendar_error || ""}`.trim());
  } else if (appt.calendar_status === "removed") {
    toast.success(`${verb} · removed from Google Calendar`);
  } else {
    toast.success(verb);
  }
}

export default function Appointments() {
  const { user } = useAuth();
  const admin = isAdmin(user);
  const [view, setView] = useState("upcoming");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [calendar, setCalendar] = useState(null);
  const [editing, setEditing] = useState(null); // {} = new, appointment = reschedule
  const [cancelling, setCancelling] = useState(null);
  const [retrying, setRetrying] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [dropOffFor, setDropOffFor] = useState(null);
  const [houseIntakeOpen, setHouseIntakeOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/appointments", { params: { view } });
      setRows(data || []);
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api.get("/appointments/options").then((r) => setOptions(r.data)).catch(() => {});
    api.get("/appointments/calendar/status").then((r) => setCalendar(r.data)).catch(() => {});
  }, []);

  const groups = useMemo(() => groupByDay(rows), [rows]);
  const todayIso = localDateToIso(new Date());
  const todayCount = view === "upcoming" ? rows.filter((r) => r.date === todayIso).length : 0;

  const retry = async (appt) => {
    setRetrying(appt.id);
    try {
      const { data } = await api.post(`/appointments/${appt.id}/sync`);
      if (data.calendar_status === "failed") {
        toast.error(data.calendar_error || "Google Calendar still wasn't updated.");
      } else if (data.calendar_status === "not_connected") {
        toast.error("Google Calendar isn't connected.");
      } else {
        toast.success("Google Calendar updated");
      }
      setRows((list) => list.map((r) => (r.id === data.id ? data : r)));
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setRetrying(null);
    }
  };

  const calendarOff = calendar && !calendar.connected;

  return (
    <div className="px-4 sm:px-6 md:px-10 py-6 md:py-8 space-y-4 min-w-0 overflow-x-clip">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease }}
        className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 min-w-0"
      >
        <div className="min-w-0">
          <h1 data-testid="appointments-title" className="ee-page-title text-2xl">
            Appointments
          </h1>
          <p className="text-[13px] text-neutral-500 mt-0.5">
            {view === "upcoming"
              ? `${rows.length} upcoming${todayCount ? ` · ${todayCount} today` : ""}`
              : view === "past"
                ? `${rows.length} past`
                : `${rows.length} cancelled`}
          </p>
        </div>
        <Button
          data-testid="appointments-book"
          onClick={() => setEditing({})}
          className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white shrink-0"
        >
          <CalendarPlus size={14} className="mr-1" /> Book appointment
        </Button>
      </motion.div>

      <div className="flex items-center gap-1.5" role="tablist" aria-label="Appointment list">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            data-testid={`appointments-view-${v.id}`}
            onClick={() => setView(v.id)}
            className={`text-[12px] font-medium px-3 py-1.5 rounded-full border transition-colors ${
              view === v.id
                ? "border-[var(--ee-magenta)] bg-[var(--ee-magenta-soft)] text-[var(--ee-magenta)]"
                : "border-[var(--ee-sidebar-border)] text-neutral-600 hover:border-[var(--ee-magenta)]"
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>

      {calendarOff ? (
        <div
          data-testid="appointments-calendar-banner"
          className="flex items-start gap-2.5 rounded-[10px] border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[13px] text-amber-900"
        >
          <CalendarX2 size={15} className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            {calendar.needs_reconnect
              ? "Google Calendar sign-in expired, so new appointments are saved here only."
              : calendar.configured
                ? "Google Calendar isn't connected, so appointments are saved here only."
                : "Google Calendar isn't set up yet, so appointments are saved here only."}{" "}
            {admin && calendar.configured ? (
              <Link to="/settings" className="font-semibold underline underline-offset-2">
                Connect it in Settings
              </Link>
            ) : calendar.configured ? (
              "Ask an admin to connect it in Settings."
            ) : null}
          </div>
        </div>
      ) : null}

      {loading && rows.length === 0 ? (
        <div className={`${panel} py-12 text-center text-sm text-neutral-400 font-light`}>
          Loading…
        </div>
      ) : groups.length === 0 ? (
        <div
          className={`${panel} py-12 px-6 text-center text-sm text-neutral-400 font-light`}
          data-testid="appointments-empty"
        >
          {view === "upcoming"
            ? "No upcoming appointments. Book one when a new client calls."
            : view === "past"
              ? "No past appointments yet."
              : "No cancelled appointments."}
        </div>
      ) : (
        <div className="space-y-5" data-testid="appointments-list">
          {groups.map((g) => (
            <section key={g.date}>
              <h2 className="ee-section-header text-base mb-2">{dayLabel(g.date)}</h2>
              <ul className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 items-start">
                {g.items.map((a) => (
                  <AppointmentCard
                    key={a.id}
                    appt={a}
                    view={view}
                    calendarConnected={Boolean(calendar?.connected)}
                    retrying={retrying === a.id}
                    open={openId === a.id}
                    onToggle={() => setOpenId((id) => (id === a.id ? null : a.id))}
                    onStartDropOff={() => setDropOffFor(a)}
                    onReschedule={() => setEditing(a)}
                    onCancel={() => setCancelling(a)}
                    onRetry={() => retry(a)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <AppointmentDialog
        appointment={editing}
        options={options}
        onClose={() => setEditing(null)}
        onSaved={(appt, isNew) => {
          setEditing(null);
          savedToast(appt, isNew ? "Appointment booked" : "Appointment updated");
          if (view !== "upcoming") setView("upcoming");
          else load();
        }}
      />

      <DropOffStartDialog
        open={Boolean(dropOffFor)}
        presetSearch={
          /^\d{3,}$/.test((dropOffFor?.notes || "").trim())
            ? dropOffFor.notes.trim()
            : dropOffFor?.client_name || ""
        }
        onClose={() => setDropOffFor(null)}
        onHouseItems={() => {
          setDropOffFor(null);
          setHouseIntakeOpen(true);
        }}
      />
      <IntakeDialog
        open={houseIntakeOpen}
        onClose={() => setHouseIntakeOpen(false)}
        presetMode="house"
        onDone={() => setHouseIntakeOpen(false)}
      />

      <CancelDialog
        appointment={cancelling}
        onClose={() => setCancelling(null)}
        onDone={(appt) => {
          setCancelling(null);
          savedToast(appt, "Appointment cancelled");
          load();
        }}
      />
    </div>
  );
}

const smallBtn =
  "h-8 px-2 sm:px-2.5 inline-flex items-center justify-center gap-1 rounded-[7px] border text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-[0.04em] sm:tracking-[0.06em] whitespace-nowrap shrink-0 transition-colors disabled:opacity-60";

function AppointmentCard({
  appt,
  view,
  calendarConnected,
  retrying,
  open,
  onToggle,
  onStartDropOff,
  onReschedule,
  onCancel,
  onRetry,
}) {
  const end = addMinutes(appt.time, appt.duration_min);
  const cancelled = appt.status === "cancelled";
  const canChange = view === "upcoming" && !cancelled;
  const rescheduled = (appt.history || []).some((h) => h.action === "rescheduled");
  const purpose = purposeStyle(appt);
  const cal = appt.calendar_status;
  const detailsId = `appointment-details-${appt.id}`;

  return (
    <li
      className={`${panel} bg-white min-w-0 overflow-hidden transition-colors ${
        open ? "border-[#e6c6dd]" : ""
      }`}
      data-testid={`appointment-${appt.id}`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className="flex items-start gap-3 sm:gap-4 px-3.5 sm:px-4 py-3.5 cursor-pointer select-none focus-visible:outline-none focus-visible:bg-[var(--ee-magenta-soft)]/40"
      >
        <div className="w-[4.75rem] shrink-0">
          <div
            className={`text-[15px] font-semibold tabular-nums ${
              cancelled ? "text-neutral-400 line-through" : "text-[var(--ee-ink)]"
            }`}
          >
            {fmtClock(appt.time)}
          </div>
          <div className="text-[11px] text-neutral-500 tabular-nums">to {fmtClock(end)}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[15px] leading-tight break-words">{appt.client_name}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              className={`text-[10px] uppercase tracking-[0.12em] font-semibold px-1.5 py-0.5 rounded border ${purpose.tag}`}
            >
              <span className="sm:hidden">{purpose.short}</span>
              <span className="hidden sm:inline">
                {appt.purpose === "other" ? purpose.short : appt.purpose_label}
              </span>
            </span>
            {rescheduled && !cancelled ? (
              <span className="text-[10px] uppercase tracking-[0.12em] font-semibold text-neutral-400">
                Rescheduled
              </span>
            ) : null}
          </div>
          <div className="text-[12px] text-neutral-500 mt-1.5 flex flex-wrap gap-x-1.5">
            <PhoneLink number={appt.phone} />
            <span className="text-neutral-300">·</span>
            <span>{fmtLength(appt.duration_min)}</span>
          </div>
        </div>
        <ChevronRight
          size={16}
          className={`mt-1 shrink-0 text-neutral-300 transition-transform duration-200 ${open ? "rotate-90" : ""}`}
        />
      </div>

      {open ? (
        <div
          id={detailsId}
          className="border-t border-[var(--ee-sidebar-border)] bg-[#fcfbfa] px-3.5 sm:px-4 py-3 space-y-2.5"
        >
          {appt.notes ? (
            <div>
              <div className="text-[10px] tracking-[0.16em] uppercase font-semibold text-neutral-400">
                Notes
              </div>
              <p className="text-[13px] text-neutral-700 mt-1 break-words whitespace-pre-line">{appt.notes}</p>
            </div>
          ) : null}
          {cancelled && appt.cancel_reason ? (
            <p className="text-[12.5px] text-neutral-600 break-words">Cancelled: {appt.cancel_reason}</p>
          ) : null}
          <div className="text-[11.5px] text-neutral-500 flex flex-wrap items-center gap-x-3 gap-y-1">
            {appt.booked_by ? <span>Booked by {appt.booked_by}</span> : null}
            {cal === "synced" && !cancelled ? (
              <span className="inline-flex items-center gap-1 text-neutral-400">
                <CalendarCheck2 size={12} /> On Google Calendar
              </span>
            ) : null}
            {cal === "failed" ? (
              <span className="inline-flex items-center gap-1 text-amber-800">
                <CalendarX2 size={12} /> {appt.calendar_error || "Google Calendar wasn't updated."}
                <button
                  type="button"
                  onClick={onRetry}
                  disabled={retrying}
                  data-testid={`appointment-retry-${appt.id}`}
                  className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 disabled:opacity-60"
                >
                  <RefreshCw size={11} className={retrying ? "animate-spin" : ""} /> Try again
                </button>
              </span>
            ) : null}
            {cal === "not_connected" && calendarConnected && !cancelled ? (
              <button
                type="button"
                onClick={onRetry}
                disabled={retrying}
                data-testid={`appointment-retry-${appt.id}`}
                className="inline-flex items-center gap-1 font-semibold text-[var(--ee-magenta)] hover:underline disabled:opacity-60"
              >
                <CalendarPlus size={12} /> Add to Google Calendar
              </button>
            ) : null}
          </div>

          {canChange ? (
            <div className="flex flex-nowrap items-center gap-1.5 pt-0.5">
              {appt.purpose === "drop_off" ? (
                <button
                  type="button"
                  data-testid={`appointment-dropoff-${appt.id}`}
                  onClick={onStartDropOff}
                  className={`${smallBtn} border-[var(--ee-magenta)] bg-[var(--ee-magenta)] text-white hover:bg-[#6f1655]`}
                >
                  <PackagePlus size={12} className="shrink-0" /> Start drop-off
                </button>
              ) : null}
              <button
                type="button"
                data-testid={`appointment-reschedule-${appt.id}`}
                onClick={onReschedule}
                className={`${smallBtn} border-[var(--ee-sidebar-border)] bg-white text-neutral-700 hover:text-[var(--ee-magenta)] hover:border-[var(--ee-magenta)]/50`}
              >
                <CalendarClock size={13} className="shrink-0 hidden sm:block" /> Reschedule
              </button>
              <button
                type="button"
                data-testid={`appointment-cancel-${appt.id}`}
                onClick={onCancel}
                className={`${smallBtn} border-[var(--ee-sidebar-border)] bg-white text-neutral-600 hover:text-[#9a3b3b] hover:border-[#9a3b3b]/40`}
              >
                Cancel
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function emptyForm(options) {
  return {
    client_name: "",
    phone: "",
    purpose: "consultation",
    purpose_other: "",
    date: localDateToIso(new Date(Date.now() + 86400000)),
    time: "11:00",
    duration_min: options.default_duration || 30,
    notes: "",
  };
}

function AppointmentDialog({ appointment, options, onClose, onSaved }) {
  const open = appointment != null;
  const isNew = open && !appointment.id;
  const [form, setForm] = useState(() => emptyForm(options));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (isNew) {
      setForm(emptyForm(options));
    } else {
      setForm({
        client_name: appointment.client_name || "",
        phone: phoneFieldValue(appointment.phone),
        purpose: appointment.purpose || "consultation",
        purpose_other: appointment.purpose_other || "",
        date: appointment.date || "",
        time: appointment.time || "11:00",
        duration_min: appointment.duration_min || 30,
        notes: appointment.notes || "",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointment]);

  if (!open) return null;

  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  // Keep an off-grid time (e.g. 7:50 AM) selectable when rescheduling.
  const slots = TIME_SLOTS.includes(form.time) ? TIME_SLOTS : [...TIME_SLOTS, form.time].sort();

  const submit = async () => {
    if (!form.client_name.trim()) return toast.error("Add the client's name");
    if (form.phone.replace(/\D/g, "").length < 10) return toast.error("Add a 10-digit phone number");
    if (form.purpose === "other" && !form.purpose_other.trim()) {
      return toast.error("Describe the purpose of the visit");
    }
    if (!form.date) return toast.error("Choose a date");
    setBusy(true);
    try {
      const payload = { ...form, duration_min: Number(form.duration_min) };
      const { data } = isNew
        ? await api.post("/appointments", payload)
        : await api.put(`/appointments/${appointment.id}`, payload);
      onSaved(data, isNew);
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ResponsiveModal open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveModalContent className="max-w-lg" data-testid="appointment-dialog">
        <ResponsiveModalHeader>
          <ResponsiveModalTitle className="ee-section-header text-xl flex items-center gap-2">
            {isNew ? (
              <>
                <CalendarPlus size={18} className="text-[var(--ee-magenta)]" /> Book appointment
              </>
            ) : (
              <>
                <CalendarClock size={18} className="text-[var(--ee-magenta)]" /> Reschedule
              </>
            )}
          </ResponsiveModalTitle>
        </ResponsiveModalHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="appt-name" className={fieldLabel}>
                Client name
              </Label>
              <Input
                id="appt-name"
                data-testid="appointment-name"
                value={form.client_name}
                onChange={(e) => set("client_name")(e.target.value)}
                placeholder="First and last name"
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="appt-phone" className={fieldLabel}>
                Phone
              </Label>
              <Input
                id="appt-phone"
                data-testid="appointment-phone"
                type="tel"
                inputMode="tel"
                value={form.phone}
                onChange={(e) => set("phone")(formatPhoneInput(e.target.value))}
                placeholder="(000) 000-0000"
                className="mt-1"
              />
            </div>
          </div>

          <div>
            <Label className={fieldLabel}>Purpose</Label>
            <Select value={form.purpose} onValueChange={set("purpose")}>
              <SelectTrigger data-testid="appointment-purpose" className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.purposes.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {form.purpose === "other" ? (
              <Input
                id="appt-purpose-other"
                data-testid="appointment-purpose-other"
                value={form.purpose_other}
                onChange={(e) => set("purpose_other")(e.target.value)}
                placeholder="What's the visit for?"
                className="mt-2"
                autoFocus
              />
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className={fieldLabel}>Date</Label>
              <DateField value={form.date} onChange={set("date")} testId="appointment-date" />
            </div>
            <div>
              <Label className={fieldLabel}>Time</Label>
              <Select value={form.time} onValueChange={set("time")}>
                <SelectTrigger data-testid="appointment-time" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {slots.map((t) => (
                    <SelectItem key={t} value={t}>
                      {fmtClock(t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className={fieldLabel}>Length</Label>
              <Select
                value={String(form.duration_min)}
                onValueChange={(v) => set("duration_min")(Number(v))}
              >
                <SelectTrigger data-testid="appointment-length" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.durations.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {fmtLength(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-[12px] text-neutral-500 -mt-1">
            {fmtClock(form.time)} to {fmtClock(addMinutes(form.time, form.duration_min))}
          </p>

          <div>
            <Label htmlFor="appt-notes" className={fieldLabel}>
              Notes
            </Label>
            <Textarea
              id="appt-notes"
              data-testid="appointment-notes"
              value={form.notes}
              onChange={(e) => set("notes")(e.target.value)}
              rows={2}
              placeholder="Optional"
              className="mt-1"
            />
          </div>
        </div>
        <ResponsiveModalFooter>
          <Button variant="outline" className="ee-btn-label" onClick={onClose}>
            Close
          </Button>
          <Button
            data-testid="appointment-save"
            disabled={busy}
            onClick={submit}
            className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
          >
            {busy ? "Saving…" : isNew ? "Book appointment" : "Save changes"}
          </Button>
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  );
}

function CancelDialog({ appointment, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (appointment) setReason("");
  }, [appointment]);

  const confirm = async () => {
    if (!appointment) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/appointments/${appointment.id}/cancel`, { reason });
      onDone(data);
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={appointment != null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent data-testid="appointment-cancel-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel appointment</AlertDialogTitle>
          <AlertDialogDescription>
            {appointment
              ? `Cancel ${appointment.client_name}'s ${fmtClock(appointment.time)} appointment ${whenLabel(
                  appointment.date
                )}? It's removed from Google Calendar too.`
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div>
          <Label htmlFor="appt-cancel-reason" className={fieldLabel}>
            Reason
          </Label>
          <Textarea
            id="appt-cancel-reason"
            data-testid="appointment-cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder="Optional"
            className="mt-1"
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="appointment-cancel-keep">Keep it</AlertDialogCancel>
          <Button
            type="button"
            data-testid="appointment-cancel-confirm"
            disabled={busy}
            onClick={confirm}
            className="ee-btn-label bg-[#9a3b3b] hover:bg-[#7f2f2f] text-white"
          >
            {busy ? "Cancelling…" : "Cancel appointment"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
