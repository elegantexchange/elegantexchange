import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { api, formatApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { isAdmin } from "@/lib/auth";
import { formatPhoneInput, localDateToIso, phoneFieldValue } from "@/lib/consignorForm";
import DateField from "@/components/DateField";
import PhoneLink from "@/components/PhoneLink";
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

export function fmtClock(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return "";
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

function addMinutes(hhmm, minutes) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  const total = h * 60 + m + Number(minutes || 0);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function fmtLength(minutes) {
  if (minutes < 60) return `${minutes} min`;
  if (minutes === 60) return "1 hour";
  return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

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
              <ul className={`${panel} divide-y divide-[var(--ee-sidebar-border)] overflow-hidden`}>
                {g.items.map((a) => (
                  <AppointmentRow
                    key={a.id}
                    appt={a}
                    view={view}
                    calendarConnected={Boolean(calendar?.connected)}
                    retrying={retrying === a.id}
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

function AppointmentRow({ appt, view, calendarConnected, retrying, onReschedule, onCancel, onRetry }) {
  const end = addMinutes(appt.time, appt.duration_min);
  const cancelled = appt.status === "cancelled";
  const canChange = view === "upcoming" && !cancelled;
  const rescheduled = (appt.history || []).some((h) => h.action === "rescheduled");

  return (
    <li
      className="px-4 py-3.5 flex flex-col md:flex-row md:items-center gap-3"
      data-testid={`appointment-${appt.id}`}
    >
      <div className="flex items-start gap-4 min-w-0 flex-1">
        <div className="w-[5.5rem] shrink-0">
          <div
            className={`text-[15px] font-semibold tabular-nums ${
              cancelled ? "text-neutral-400 line-through" : "text-[var(--ee-ink)]"
            }`}
          >
            {fmtClock(appt.time)}
          </div>
          <div className="text-[11px] text-neutral-500 tabular-nums">
            to {fmtClock(end)}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold truncate">{appt.client_name}</span>
            <span className="text-[10px] uppercase tracking-[0.12em] font-semibold px-1.5 py-0.5 rounded border border-[#e8cfe0] bg-[var(--ee-magenta-soft)] text-[var(--ee-magenta)]">
              {appt.purpose_label}
            </span>
            {rescheduled && !cancelled ? (
              <span className="text-[10px] uppercase tracking-[0.12em] font-semibold text-neutral-400">
                Rescheduled
              </span>
            ) : null}
          </div>
          <div className="text-[12px] text-neutral-500 mt-0.5 flex flex-wrap gap-x-2">
            <PhoneLink number={appt.phone} />
            <span className="text-neutral-300">·</span>
            <span>{fmtLength(appt.duration_min)}</span>
            {appt.booked_by ? (
              <>
                <span className="text-neutral-300">·</span>
                <span>Booked by {appt.booked_by}</span>
              </>
            ) : null}
          </div>
          {appt.notes ? (
            <p className="text-[12px] text-neutral-600 mt-1 break-words">{appt.notes}</p>
          ) : null}
          {cancelled && appt.cancel_reason ? (
            <p className="text-[12px] text-neutral-500 mt-1 break-words">
              Cancelled: {appt.cancel_reason}
            </p>
          ) : null}
          <CalendarState
            appt={appt}
            calendarConnected={calendarConnected}
            retrying={retrying}
            onRetry={onRetry}
          />
        </div>
      </div>
      {canChange ? (
        <div className="flex items-center gap-2 md:shrink-0 pl-[6.5rem] md:pl-0">
          <Button
            type="button"
            variant="outline"
            data-testid={`appointment-reschedule-${appt.id}`}
            onClick={onReschedule}
            className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] h-8 px-3"
          >
            <CalendarClock size={13} className="mr-1" /> Reschedule
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid={`appointment-cancel-${appt.id}`}
            onClick={onCancel}
            className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] h-8 px-3 text-neutral-600 hover:text-[#9a3b3b]"
          >
            Cancel
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function CalendarState({ appt, calendarConnected, retrying, onRetry }) {
  const status = appt.calendar_status;
  if (status === "synced" && appt.status !== "cancelled") {
    return (
      <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-neutral-400">
        <CalendarCheck2 size={12} /> On Google Calendar
      </div>
    );
  }
  if (status === "failed") {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11px] text-amber-800">
        <span className="inline-flex items-center gap-1">
          <CalendarX2 size={12} /> {appt.calendar_error || "Google Calendar wasn't updated."}
        </span>
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          data-testid={`appointment-retry-${appt.id}`}
          className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 disabled:opacity-60"
        >
          <RefreshCw size={11} className={retrying ? "animate-spin" : ""} />
          Try again
        </button>
      </div>
    );
  }
  if (status === "not_connected" && calendarConnected && appt.status !== "cancelled") {
    return (
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        data-testid={`appointment-retry-${appt.id}`}
        className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ee-magenta)] hover:underline disabled:opacity-60"
      >
        <CalendarPlus size={12} /> Add to Google Calendar
      </button>
    );
  }
  return null;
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
