import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { api, fmtMoney, formatApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { isAdmin } from "@/lib/auth";
import { formatPhoneInput, localDateToIso, phoneFieldValue } from "@/lib/consignorForm";
import DateField from "@/components/DateField";
import PhoneLink from "@/components/PhoneLink";
import IntakeDialog from "@/components/IntakeDialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropOffStartDialog } from "@/pages/Dashboard";
import {
  addMinutes,
  fmtClock,
  fmtLength,
  initials,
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
  useMediaQuery,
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
  X,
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
  const [consignors, setConsignors] = useState([]);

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
    api.get("/consignors").then((r) => setConsignors(r.data || [])).catch(() => {});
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
                    selected={openId === a.id}
                    onOpen={() => setOpenId(a.id)}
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
        consignors={consignors}
        onClose={() => setEditing(null)}
        onSaved={(appt, isNew) => {
          setEditing(null);
          savedToast(appt, isNew ? "Appointment booked" : "Appointment updated");
          if (view !== "upcoming") setView("upcoming");
          else load();
        }}
      />

      <AppointmentDrawer
        appt={rows.find((r) => r.id === openId) || null}
        consignors={consignors}
        onLinked={(data) => setRows((list) => list.map((r) => (r.id === data.id ? data : r)))}
        view={view}
        calendarConnected={Boolean(calendar?.connected)}
        retrying={Boolean(openId) && retrying === openId}
        onClose={() => setOpenId(null)}
        onStartDropOff={(a) => {
          setOpenId(null);
          setDropOffFor(a);
        }}
        onReschedule={(a) => {
          setOpenId(null);
          setEditing(a);
        }}
        onCancel={(a) => {
          setOpenId(null);
          setCancelling(a);
        }}
        onRetry={(a) => retry(a)}
      />

      <DropOffStartDialog
        open={Boolean(dropOffFor)}
        presetSearch={
          dropOffFor?.consignor_id ||
          (/^\d{3,}$/.test((dropOffFor?.notes || "").trim())
            ? dropOffFor.notes.trim()
            : dropOffFor?.client_name || "")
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

const textBtn =
  "h-9 -mx-1 px-1 inline-flex items-center gap-1.5 rounded-[6px] text-[13px] font-medium whitespace-nowrap transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:bg-black/[0.04]";

function PurposeTag({ appt, full = false }) {
  const purpose = purposeStyle(appt);
  const long = appt.purpose === "other" ? purpose.short : appt.purpose_label;
  return (
    <span
      className={`text-[10px] uppercase tracking-[0.12em] font-semibold px-1.5 py-0.5 rounded border ${purpose.tag}`}
    >
      {full ? (
        long
      ) : (
        <>
          <span className="sm:hidden">{purpose.short}</span>
          <span className="hidden sm:inline">{long}</span>
        </>
      )}
    </span>
  );
}

function AppointmentCard({ appt, selected, onOpen }) {
  const end = addMinutes(appt.time, appt.duration_min);
  const cancelled = appt.status === "cancelled";
  const rescheduled = (appt.history || []).some((h) => h.action === "rescheduled");

  return (
    <li className="min-w-0" data-testid={`appointment-${appt.id}`}>
      <div
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen();
          }
        }}
        className={`${panel} bg-white flex items-start gap-3 sm:gap-4 px-3.5 sm:px-4 py-3.5 cursor-pointer select-none transition-colors hover:border-[var(--ee-magenta)]/30 focus-visible:outline-none focus-visible:border-[var(--ee-magenta)]/50 ${
          selected ? "border-[#e6c6dd] bg-[#fdf9fb]" : ""
        }`}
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
            <PurposeTag appt={appt} />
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
            {appt.consignor_id ? (
              <>
                <span className="text-neutral-300">·</span>
                <span>ID {appt.consignor_id}</span>
              </>
            ) : null}
          </div>
        </div>
        <ChevronRight size={16} className="mt-1 shrink-0 text-neutral-300" />
      </div>
    </li>
  );
}

const digits = (s) => String(s || "").replace(/\D/g, "").slice(-10);

/**
 * Best guess at which consignor an appointment is for: an ID typed as the whole note
 * ("2004"), otherwise a phone number that matches one on file.
 */
function matchConsignor(appt, consignors) {
  if (!appt || !consignors.length) return null;
  const note = String(appt.notes || "").trim();
  if (/^\d{3,6}$/.test(note)) {
    const byId = consignors.find((c) => String(c.consignor_id) === note);
    if (byId) return byId;
  }
  const phone = digits(appt.phone);
  if (phone.length !== 10 || /^0+$/.test(phone)) return null;
  return (
    consignors.find(
      (c) =>
        !c.is_house &&
        (digits(c.phone) === phone || (c.phones || []).some((p) => digits(p.number) === phone))
    ) || null
  );
}

function linkedConsignor(appt, consignors) {
  if (!appt?.consignor_id) return null;
  return (
    consignors.find((c) => String(c.consignor_id) === String(appt.consignor_id)) || {
      consignor_id: appt.consignor_id,
      full_name: `Consignor ${appt.consignor_id}`,
    }
  );
}

const detailLabel = "text-[10px] tracking-[0.16em] uppercase font-semibold text-neutral-400";

function AppointmentDrawer({
  appt,
  consignors,
  onLinked,
  view,
  calendarConnected,
  retrying,
  onClose,
  onStartDropOff,
  onReschedule,
  onCancel,
  onRetry,
}) {
  // Keep the last appointment while the drawer slides closed
  const [shown, setShown] = useState(appt);
  useEffect(() => {
    if (appt) setShown(appt);
  }, [appt]);
  const a = appt || shown;
  const mobile = useMediaQuery("(max-width: 767px)");
  const linked = useMemo(() => linkedConsignor(a, consignors), [a, consignors]);
  const guess = useMemo(() => (linked ? null : matchConsignor(a, consignors)), [linked, a, consignors]);
  const match = linked || guess;
  const [linking, setLinking] = useState(false);
  const linkGuess = async () => {
    if (!guess || !a) return;
    setLinking(true);
    try {
      const { data } = await api.put(`/appointments/${a.id}/consignor`, { consignor_id: guess.consignor_id });
      onLinked(data);
      toast.success(`Linked to ${guess.full_name}`);
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setLinking(false);
    }
  };
  const [floor, setFloor] = useState(null); // null = loading/none, [] = no items
  useEffect(() => {
    setFloor(null);
    if (!appt || !match) return undefined;
    let live = true;
    api
      .get(`/consignors/${encodeURIComponent(match.consignor_id)}`)
      .then((r) => {
        if (live) setFloor((r.data?.items || []).filter((i) => i.status === "Active"));
      })
      .catch(() => live && setFloor([]));
    return () => {
      live = false;
    };
  }, [appt, match]);
  const cancelled = a?.status === "cancelled";
  const canChange = view === "upcoming" && !cancelled;
  const cal = a?.calendar_status;

  return (
    <Sheet open={Boolean(appt)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side={mobile ? "bottom" : "right"}
        overlayClassName="bg-[#FCFCFC]/30 backdrop-blur-[2px]"
        className={`p-0 gap-0 flex flex-col bg-[var(--ee-panel)] border-[var(--ee-sidebar-border)] [&>button]:hidden ${
          mobile
            ? "max-h-[88vh] rounded-t-[18px] shadow-[0_-8px_32px_rgba(0,0,0,0.10)]"
            : "w-[420px] max-w-[420px] sm:max-w-[420px] shadow-[-8px_0_32px_rgba(0,0,0,0.08)]"
        }`}
        data-testid="appointment-drawer"
      >
        {a ? (
          <>
            {mobile ? <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-neutral-200 shrink-0" /> : null}
            <div className={`px-5 pb-4 border-b border-[var(--ee-sidebar-border)] ${mobile ? "pt-3" : "pt-5"}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="text-[12px] text-neutral-500">{dayLabel(a.date)}</div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="-mt-1 -mr-1.5 p-1.5 rounded-md text-neutral-400 hover:bg-black/[0.04] hover:text-[var(--ee-ink)]"
                >
                  <X size={16} />
                </button>
              </div>
              <SheetTitle className="mt-1 text-[22px] font-bold tracking-[-0.01em] leading-tight text-[var(--ee-ink)] break-words">
                {a.client_name}
              </SheetTitle>
              <SheetDescription asChild>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <PurposeTag appt={a} full />
                  {(a.history || []).some((h) => h.action === "rescheduled") && !cancelled ? (
                    <span className="text-[10px] uppercase tracking-[0.12em] font-semibold text-neutral-400">
                      Rescheduled
                    </span>
                  ) : null}
                </div>
              </SheetDescription>
            </div>

            <div className={`min-h-0 overflow-y-auto px-5 py-4 space-y-4 ${mobile ? "" : "flex-1"}`}>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
                <div>
                  <div className={detailLabel}>Time</div>
                  <div
                    className={`text-[14px] mt-1 tabular-nums ${
                      cancelled ? "line-through text-neutral-400" : ""
                    }`}
                  >
                    {fmtClock(a.time)} – {fmtClock(addMinutes(a.time, a.duration_min))}
                  </div>
                </div>
                <div>
                  <div className={detailLabel}>Length</div>
                  <div className="text-[14px] mt-1">{fmtLength(a.duration_min)}</div>
                </div>
                <div>
                  <div className={detailLabel}>Phone</div>
                  <div className="text-[14px] mt-1">
                    <PhoneLink number={a.phone} />
                  </div>
                </div>
                <div>
                  <div className={detailLabel}>Booked by</div>
                  <div className="text-[14px] mt-1">{a.booked_by || "—"}</div>
                </div>
              </div>

              {a.notes ? (
                <div>
                  <div className={detailLabel}>Notes</div>
                  <p className="text-[14px] text-neutral-700 mt-1 break-words whitespace-pre-line">{a.notes}</p>
                </div>
              ) : null}

              {cancelled && a.cancel_reason ? (
                <div>
                  <div className={detailLabel}>Cancelled</div>
                  <p className="text-[14px] text-neutral-700 mt-1 break-words">{a.cancel_reason}</p>
                </div>
              ) : null}

              {match ? (
                <div data-testid="appointment-floor-items">
                  <div className="flex items-baseline justify-between gap-3">
                    <div className={detailLabel}>
                      On the floor{floor ? ` · ${floor.length}` : ""}
                    </div>
                    <Link
                      to={`/consignors/${encodeURIComponent(match.consignor_id)}`}
                      className="text-[12px] font-semibold text-[var(--ee-magenta)] hover:underline truncate"
                    >
                      {match.full_name} · {match.consignor_id}
                    </Link>
                  </div>
                  {guess ? (
                    <div className="mt-1 flex items-center justify-between gap-3 text-[11.5px] text-neutral-500">
                      <span>Matched by {String(a.notes || "").trim() === String(guess.consignor_id) ? "the ID in the notes" : "phone number"}</span>
                      <button
                        type="button"
                        onClick={linkGuess}
                        disabled={linking}
                        data-testid="appointment-link-consignor"
                        className="font-semibold text-[var(--ee-magenta)] hover:underline disabled:opacity-60 shrink-0"
                      >
                        {linking ? "Linking…" : "Link to appointment"}
                      </button>
                    </div>
                  ) : null}
                  {floor === null ? (
                    <div className="mt-2 text-[13px] text-neutral-400">Loading items…</div>
                  ) : floor.length === 0 ? (
                    <div className="mt-2 text-[13px] text-neutral-500">Nothing on the floor right now.</div>
                  ) : mobile ? (
                    <ul
                      className="mt-2 -mx-5 px-5 scroll-px-5 flex gap-2.5 overflow-x-auto snap-x snap-mandatory ee-scroll-hide pb-1"
                      aria-label="Items on the floor"
                    >
                      {floor.map((i) => (
                        <li
                          key={i.item_id}
                          className="snap-start shrink-0 w-[9.5rem] rounded-[10px] border border-[var(--ee-sidebar-border)] bg-white p-3 flex flex-col"
                        >
                          <div className="text-[13px] font-medium leading-snug line-clamp-2 min-h-[2.75em]">
                            {i.description}
                          </div>
                          <div className="text-[11px] text-neutral-500 mt-1 truncate">
                            {i.item_id}
                            {i.rack ? ` · ${i.rack}` : ""}
                          </div>
                          <div className="text-[14px] font-semibold text-[var(--ee-magenta)] tabular-nums mt-auto pt-2">
                            {fmtMoney(i.asking_price)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="mt-2 max-h-[21rem] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--ee-sidebar-border)] bg-white divide-y divide-[var(--ee-sidebar-border)]">
                      {floor.map((i) => (
                        <li key={i.item_id} className="flex items-center gap-3 px-3 py-2.5 min-w-0">
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium truncate">{i.description}</div>
                            <div className="text-[11.5px] text-neutral-500 truncate">
                              {i.item_id}
                              {i.rack ? ` · ${i.rack}` : ""}
                            </div>
                          </div>
                          <div className="text-[13px] font-semibold text-[var(--ee-magenta)] tabular-nums shrink-0">
                            {fmtMoney(i.asking_price)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}

              <div className="text-[12px] empty:hidden">
                {cal === "synced" && !cancelled ? (
                  <span className="inline-flex items-center gap-1 text-neutral-400">
                    <CalendarCheck2 size={13} /> On Google Calendar
                  </span>
                ) : null}
                {cal === "failed" ? (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-amber-800">
                    <span className="inline-flex items-center gap-1">
                      <CalendarX2 size={13} /> {a.calendar_error || "Google Calendar wasn't updated."}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRetry(a)}
                      disabled={retrying}
                      data-testid={`appointment-retry-${a.id}`}
                      className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 disabled:opacity-60"
                    >
                      <RefreshCw size={11} className={retrying ? "animate-spin" : ""} /> Try again
                    </button>
                  </span>
                ) : null}
                {cal === "not_connected" && calendarConnected && !cancelled ? (
                  <button
                    type="button"
                    onClick={() => onRetry(a)}
                    disabled={retrying}
                    data-testid={`appointment-retry-${a.id}`}
                    className="inline-flex items-center gap-1 font-semibold text-[var(--ee-magenta)] hover:underline disabled:opacity-60"
                  >
                    <CalendarPlus size={13} /> Add to Google Calendar
                  </button>
                ) : null}
              </div>
            </div>

            {canChange ? (
              <div className="flex flex-nowrap items-center gap-5 px-5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] border-t border-[var(--ee-sidebar-border)]">
                {a.purpose === "drop_off" ? (
                  <button
                    type="button"
                    data-testid={`appointment-dropoff-${a.id}`}
                    onClick={() => onStartDropOff(a)}
                    className={`${textBtn} text-[var(--ee-magenta)] font-semibold hover:text-[#6f1655]`}
                  >
                    <PackagePlus size={14} strokeWidth={1.75} className="shrink-0" /> Start drop-off
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid={`appointment-reschedule-${a.id}`}
                  onClick={() => onReschedule(a)}
                  className={`${textBtn} text-neutral-700 hover:text-[var(--ee-ink)]`}
                >
                  <CalendarClock size={14} strokeWidth={1.75} className="shrink-0" /> Reschedule
                </button>
                <button
                  type="button"
                  data-testid={`appointment-cancel-${a.id}`}
                  onClick={() => onCancel(a)}
                  className={`${textBtn} ml-auto text-neutral-400 hover:text-[#9a3b3b]`}
                >
                  Cancel
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** Optional link to an existing consignor: search, pick, or accept a suggested match. */
function ConsignorPicker({ consignors, value, guess, onPick, onClear }) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const linked = value ? consignors.find((c) => String(c.consignor_id) === String(value)) : null;

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const qd = q.replace(/\D/g, "");
    return consignors
      .filter((c) => !c.is_house)
      .filter((c) => {
        const hay = `${c.full_name || ""} ${c.consignor_id || ""} ${c.email || ""}`.toLowerCase();
        return hay.includes(q) || (qd.length >= 3 && digits(c.phone).includes(qd));
      })
      .slice(0, 6);
  }, [consignors, query]);

  if (value) {
    return (
      <div>
        <div className={fieldLabel}>Consignor</div>
        <div
          data-testid="appointment-consignor-linked"
          className="mt-1 flex items-center gap-3 rounded-[10px] border border-[#e6c6dd] bg-[var(--ee-magenta-soft)]/50 px-3 py-2"
        >
          <div className="w-8 h-8 rounded-[8px] bg-white text-[var(--ee-magenta)] grid place-items-center text-[11px] font-bold shrink-0">
            {initials(linked?.full_name || value)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold truncate">{linked?.full_name || "Consignor"}</div>
            <div className="text-[11.5px] text-neutral-500">ID {value}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              onClear();
              setQuery("");
            }}
            className="text-[12px] font-medium text-neutral-500 hover:text-[var(--ee-ink)] shrink-0"
          >
            Change
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative">
      <Label htmlFor="appt-consignor" className={fieldLabel}>
        Existing consignor <span className="normal-case tracking-normal font-normal text-neutral-400">· optional</span>
      </Label>
      <Input
        id="appt-consignor"
        data-testid="appointment-consignor-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        placeholder="Search name, ID or phone"
        autoComplete="off"
        className="mt-1"
      />
      {focused && query.trim() ? (
        <ul className="absolute z-20 left-0 right-0 mt-1 max-h-60 overflow-y-auto rounded-[10px] border border-[var(--ee-sidebar-border)] bg-white shadow-lg">
          {results.length ? (
            results.map((c) => (
              <li key={c.consignor_id}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onPick(c);
                    setQuery("");
                    setFocused(false);
                  }}
                  className="w-full text-left px-3 py-2.5 hover:bg-[var(--ee-magenta-soft)]/50 flex items-center gap-3"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium truncate">{c.full_name}</span>
                    <span className="block text-[11.5px] text-neutral-500 truncate">
                      {c.consignor_id}
                      {c.phone ? ` · ${c.phone}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li className="px-3 py-2.5 text-[13px] text-neutral-500">
              No consignor found. Leave this empty for a new client.
            </li>
          )}
        </ul>
      ) : null}
      {guess ? (
        <button
          type="button"
          data-testid="appointment-consignor-suggest"
          onClick={() => onPick(guess)}
          className="mt-1.5 text-[12px] text-neutral-600 hover:text-[var(--ee-magenta)]"
        >
          Looks like <span className="font-semibold">{guess.full_name} · {guess.consignor_id}</span>.{" "}
          <span className="font-semibold text-[var(--ee-magenta)]">Link</span>
        </button>
      ) : null}
    </div>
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
    consignor_id: "",
  };
}

function AppointmentDialog({ appointment, options, consignors, onClose, onSaved }) {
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
        consignor_id: appointment.consignor_id || "",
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
          <ConsignorPicker
            consignors={consignors}
            value={form.consignor_id}
            guess={form.consignor_id ? null : matchConsignor(form, consignors)}
            onPick={(c) =>
              setForm((f) => ({
                ...f,
                consignor_id: c.consignor_id,
                client_name: c.full_name || f.client_name,
                phone: c.phone ? phoneFieldValue(c.phone) : f.phone,
              }))
            }
            onClear={() => set("consignor_id")("")}
          />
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
