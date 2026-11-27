import { telHref } from "@/lib/consignorForm";

/** "14:00" → "2:00 PM" */
export function fmtClock(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return "";
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function addMinutes(hhmm, minutes) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  const total = h * 60 + m + Number(minutes || 0);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function fmtLength(minutes) {
  if (minutes < 60) return `${minutes} min`;
  if (minutes === 60) return "1 hour";
  return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

/** Tag colors and short labels per purpose; anything unknown falls back to "other". */
const PURPOSES = {
  drop_off: {
    short: "Drop-off",
    tag: "bg-[var(--ee-magenta-soft)] text-[var(--ee-magenta)] border-[#e8cfe0]",
    dot: "bg-[var(--ee-magenta)]",
  },
  pickup: {
    short: "Pick up unsold",
    tag: "bg-amber-50 text-amber-800 border-amber-200",
    dot: "bg-amber-500",
  },
  consultation: {
    short: "New consignor",
    tag: "bg-sky-50 text-sky-800 border-sky-200",
    dot: "bg-sky-600",
  },
  personal_shopping: {
    short: "Personal shopping",
    tag: "bg-emerald-50 text-emerald-800 border-emerald-200",
    dot: "bg-emerald-600",
  },
  other: {
    short: "Other",
    tag: "bg-neutral-100 text-neutral-600 border-neutral-200",
    dot: "bg-neutral-400",
  },
};

export function purposeStyle(appt) {
  const p = PURPOSES[appt?.purpose] || PURPOSES.other;
  const short = appt?.purpose === "other" && appt?.purpose_other ? appt.purpose_other : p.short;
  return { ...p, short };
}

export function initials(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .map((w) => w[0] || "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** sms: link for a 10-digit US number, or "" when the number can't be texted. */
export function smsHref(raw) {
  const tel = telHref(raw);
  return tel ? tel.replace(/^tel:/, "sms:") : "";
}
