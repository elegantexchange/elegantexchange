import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { api, fmtMoney, fmtDate, formatApiError } from "@/lib/api";
import { SalePrice } from "@/components/SalePrice";
import StatusPill from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Camera, Copy, Flag, Home, LayoutGrid, List, Pencil, Plus, Printer, Rows3, Search, SlidersHorizontal, Trash2, Upload, X } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import {
  CATEGORIES,
  CONDITIONS,
  categoryAllowsCustomSize,
  colorSuggestions,
  sizesForCategory,
} from "@/lib/brand";
import { toast } from "sonner";
import DateField, { retainDatePopover } from "@/components/DateField";
import ItemScanDialog from "@/components/ItemScanDialog";
import ItemMediaGallery from "@/components/ItemMediaGallery";
import { useAuth } from "@/context/AuthContext";
import IntakeBanner from "@/components/IntakeBanner";
import { isManagerOrAdmin, roleOf } from "@/lib/auth";

/** Scan stays wired up; the header button is off until the team turns it back on. */
const SHOW_ITEM_SCAN = false;

const RESERVED_CONSIGNOR_IDS = new Set(["2999", "0", "house", "boutique"]);

const ITEM_STATUSES = ["Active", "Sold", "Expired", "Donated", "Returned"];

const STATUS_FILTERS = [
  "Active",
  "Expiring Soon",
  "Expired",
  "Sold",
  "Donated",
  "Returned",
];
const STATUS_FILTER_LABELS = {
  Active: "On floor",
  "Expiring Soon": "Expiring soon",
};

function isHouseItem(i) {
  if (!i) return false;
  if (i.is_house === true || (i.ownership || "").toLowerCase() === "house") {
    return true;
  }
  if (/^HOUSE-/i.test(i.item_id || "")) return true;
  const cid = (i.consignor_id || "").trim().toUpperCase();
  if (cid === "HOUSE" || cid === "2999") return true;
  const name = (i.consignor_name || "").trim().toLowerCase();
  return name === "in house" || name === "boutique (house)";
}

function displayStatus(i) {
  if (isHouseItem(i) && i.status === "Expired") return "Active";
  return i.status;
}

function ownerLabel(i) {
  return isHouseItem(i) ? "In House" : i?.consignor_name || i?.consignor_id || "—";
}

const FLAG_LABELS = {
  possible_duplicate: "Possible duplicate",
  missing_description: "Missing description",
  missing_category: "Missing category",
  unknown_category: "Unknown category",
  missing_price: "Missing listing price",
  unparsed_price: "Unparsed listing price",
  missing_date_in: "No date in",
  unparsed_date_in: "Unparsed date in",
  consignor_created: "Consignor auto-created",
};

const TONES = {
  review: {
    label: "Needs review",
    ink: "#8a6a14",
    soft: "#faf6e9",
    border: "#ead9a8",
    accent: "#c4a35a",
    avatar: "#f3ead0",
  },
  attention: {
    label: "Attention",
    ink: "#9a3b3b",
    soft: "#faf0f0",
    border: "#e8c8c8",
    accent: "#c46b6b",
    avatar: "#f3e0e0",
  },
  active: {
    label: "On floor",
    ink: "#8b1f6b",
    soft: "#f8eef5",
    border: "#e8cfe0",
    accent: "#8b1f6b",
    avatar: "#f0dceb",
  },
  closed: {
    label: "Closed",
    ink: "#3d6b52",
    soft: "#f3f8f4",
    border: "#d5e5da",
    accent: "#6f9a7e",
    avatar: "#e4f0e8",
  },
};

const ease = [0.22, 1, 0.36, 1];
const panel =
  "rounded-[11px] border border-[var(--ee-sidebar-border)] bg-[var(--ee-panel)]";

const VIEW_KEY = "ee_inventory_view_v2";
const VIEWS = [
  { id: "list", label: "List", icon: List },
  { id: "cards", label: "Cards", icon: LayoutGrid },
  { id: "ledger", label: "Ledger", icon: Rows3 },
];

function readView() {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (VIEWS.some((x) => x.id === v)) return v;
  } catch {
    /* ignore */
  }
  return "list";
}

function TonePill({ tone }) {
  return (
    <span
      className="text-[9px] uppercase tracking-[0.12em] font-semibold px-1.5 py-0.5 rounded border shrink-0"
      style={{
        color: tone.ink,
        background: tone.soft,
        borderColor: tone.border,
      }}
    >
      {tone.label}
    </span>
  );
}

function flagLabel(flag) {
  return FLAG_LABELS[flag] || flag;
}

/** Calendar-day delta from `today` (YYYY-MM-DD) to `iso` (YYYY-MM-DD). */
function daysUntil(iso, today) {
  if (!iso || !today) return null;
  const end = new Date(`${iso.slice(0, 10)}T12:00:00`);
  const start = new Date(`${today.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime())) return null;
  return Math.round((end - start) / 86400000);
}

/** Human-readable reasons an item needs attention (expiry / period). */
function attentionReasons(i, today) {
  if (isHouseItem(i)) return [];
  const reasons = [];
  if (i.status === "Expired") {
    reasons.push(
      i.period_end
        ? `Consignment period ended on ${fmtDate(i.period_end)}. Still on the floor — renew, donate, or return.`
        : "Consignment period has ended. Still on the floor — renew, donate, or return."
    );
    return reasons;
  }
  if (i.status === "Active" && i.period_end) {
    const days = daysUntil(i.period_end, today);
    if (days == null) return reasons;
    if (days < 0) {
      const ago = Math.abs(days);
      reasons.push(
        `Consignment period ended on ${fmtDate(i.period_end)} (${ago} day${ago === 1 ? "" : "s"} ago). Update status or renew.`
      );
    } else if (days === 0) {
      reasons.push(
        `Consignment period ends today (${fmtDate(i.period_end)}). Decide renew, donate, or return.`
      );
    } else if (days <= 7) {
      reasons.push(
        `Consignment period ends in ${days} day${days === 1 ? "" : "s"} (${fmtDate(i.period_end)}).`
      );
    }
  }
  return reasons;
}

const isDuplicate = (i) => (i.import_flags || []).includes("possible_duplicate");

/** Marks both halves of a possible duplicate wherever a piece is listed. */
function DuplicateMark({ item, size = 11 }) {
  if (!isDuplicate(item)) return null;
  const label = `Possible duplicate of ${item.duplicate_of || "another piece"}`;
  return (
    <span title={label} aria-label={label} role="img" className="shrink-0 inline-flex text-amber-700">
      <Copy size={size} />
    </span>
  );
}

function toneFor(i, today) {
  const flags = i.import_flags || [];
  if (isDuplicate(i) && flags.length === 1) {
    return {
      ...TONES.review,
      label: "Duplicate",
      reasons: [
        `Looks like the same piece as ${i.duplicate_of || "another one"}. Delete whichever is extra, or tap Not a duplicate.`,
      ],
    };
  }
  if (i.needs_review || flags.length > 0) {
    return {
      ...TONES.review,
      reasons: flags.length
        ? flags.map(flagLabel)
        : ["Marked for review — check missing or incomplete fields."],
    };
  }
  const reasons = attentionReasons(i, today);
  if (reasons.length) {
    const past =
      !isHouseItem(i) &&
      (i.status === "Expired" ||
        (i.period_end && daysUntil(i.period_end, today) < 0));
    return {
      ...TONES.attention,
      label: past ? "Expired" : "Expiring soon",
      reasons,
    };
  }
  if (displayStatus(i) === "Active") return { ...TONES.active, reasons: [] };
  return { ...TONES.closed, reasons: [] };
}

function initials(desc) {
  return (desc || "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

function todayIso() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const CUSTOM_SIZE = "__custom__";

function capitalizeFirstLetter(value) {
  const s = String(value ?? "").trim();
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function titleCaseWords(value) {
  const s = String(value ?? "").trim();
  if (!s) return "";
  return s
    .split(" ")
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

function keepAddItemOpen(event) {
  event.preventDefault();
}

function sanitizeDollarInput(raw) {
  const cleaned = String(raw ?? "").replace(/[^0-9.]/g, "");
  const [whole, ...rest] = cleaned.split(".");
  if (!rest.length) return whole;
  return `${whole}.${rest.join("").slice(0, 2)}`;
}

function DollarInput({ value, onChange, testId, disabled, className, ariaLabel }) {
  const classes = className || "";
  const margin = /\bmt-1\b/.test(classes) ? "mt-1" : "";
  const inputClass = classes.replace(/\bmt-1\b/, "").trim();
  return (
    <div className={`relative ${margin}`}>
      <span
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-sm text-neutral-500"
      >
        $
      </span>
      <Input
        aria-label={ariaLabel}
        data-testid={testId}
        inputMode="decimal"
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(sanitizeDollarInput(e.target.value))}
        className={`pl-7 ${inputClass}`}
      />
    </div>
  );
}

function SizeField({
  category,
  value,
  onChange,
  custom,
  onCustomChange,
  testId,
  className,
  ariaLabel,
}) {
  const options = sizesForCategory(category);
  const canType = categoryAllowsCustomSize(category);
  const showTyped = canType && (custom || (value && !options.includes(value)));
  if (showTyped) {
    return (
      <Input
        aria-label={ariaLabel}
        data-testid={testId}
        value={value}
        placeholder="Type a size"
        onChange={(e) => onChange(e.target.value)}
        className={className}
      />
    );
  }
  const items =
    value && !options.includes(value) ? [value, ...options] : options;
  return (
    <Select
      value={items.includes(value) ? value : undefined}
      onValueChange={(v) => {
        if (v === CUSTOM_SIZE) {
          onCustomChange(true);
          onChange("");
          return;
        }
        onCustomChange(false);
        onChange(v);
      }}
    >
      <SelectTrigger aria-label={ariaLabel} data-testid={testId} className={className}>
        <SelectValue placeholder="Size" />
      </SelectTrigger>
      <SelectContent>
        {items.map((s) => (
          <SelectItem key={s} value={s}>
            {s}
          </SelectItem>
        ))}
        {canType ? (
          <SelectItem value={CUSTOM_SIZE}>Type a size</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}

function ColorField({ value, onChange, testId, className, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const classes = className || "";
  const margin = /\bmt-1\b/.test(classes) ? "mt-1" : "";
  const inputClass = classes.replace(/\bmt-1\b/, "").trim();
  const suggestions = open ? colorSuggestions(value) : [];
  const active = suggestions.length
    ? Math.min(highlight, suggestions.length - 1)
    : 0;

  const pick = (color) => {
    onChange(color);
    setOpen(false);
    setHighlight(0);
  };

  return (
    <div className={margin}>
      <Input
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open && suggestions.length > 0}
        data-testid={testId}
        autoComplete="off"
        value={value}
        onMouseDown={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setHighlight(0);
          setOpen(true);
        }}
        onBlur={(e) => {
          onChange(capitalizeFirstLetter(e.target.value));
          setOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (!open) {
              setOpen(true);
              setHighlight(0);
              return;
            }
            setHighlight((i) =>
              Math.min(i + 1, Math.max(colorSuggestions(value).length - 1, 0))
            );
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((i) => Math.max(i - 1, 0));
            return;
          }
          if (e.key === "Enter" && open) {
            e.preventDefault();
            if (suggestions.length) pick(suggestions[active]);
            return;
          }
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        className={inputClass}
      />
      {suggestions.length ? (
        <div
          data-testid={`${testId}-list`}
          className="mt-1 max-h-40 overflow-y-auto rounded-[8px] border border-[var(--ee-sidebar-border)] bg-[var(--ee-panel)]"
        >
          {suggestions.map((color, index) => (
            <button
              key={color}
              type="button"
              data-testid={`${testId}-option-${color}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => pick(color)}
              className={`w-full text-left px-3 py-2 text-sm border-b last:border-0 border-[var(--ee-sidebar-border)] hover:bg-[var(--ee-magenta-soft)] ${
                index === active ? "bg-[var(--ee-magenta-soft)]" : ""
              }`}
            >
              {color}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function blankAddForm() {
  return {
    description: "",
    category: "Other",
    size: "",
    color: "",
    condition: "Excellent",
    asking_price: "",
    date_in: todayIso(),
    is_house: false,
    sizeCustom: false,
  };
}

function consignorNeedsName(c) {
  const flags = c?.import_flags || [];
  if (flags.includes("missing_name")) return true;
  const name = (c?.full_name || "").trim();
  if (!name || name.length < 2) return true;
  if (/^\(name needed\b/i.test(name)) return true;
  if (/^unassigned\b/i.test(name)) return true;
  if (/^consignor\s+\d+/i.test(name)) return true;
  return false;
}

function consignorOptionLabel(c) {
  if (consignorNeedsName(c)) return `Needs name · ${c.consignor_id}`;
  return `${c.full_name} · ${c.consignor_id}`;
}

function isReservedConsignorNumber(raw) {
  return RESERVED_CONSIGNOR_IDS.has(String(raw || "").trim().toLowerCase());
}

function blankBulkRow() {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    description: "",
    category: "",
    size: "",
    color: "",
    price: "",
    sizeCustom: false,
  };
}

/** Local placeholder only. Does not ask the server for the next id. */
function previewItemId(consignorId, items, offset) {
  const cid = String(consignorId || "").trim();
  if (!cid) return "";
  const escaped = cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}-(\\d+)$`);
  let max = 0;
  for (const item of items || []) {
    const match = String(item?.item_id || "").match(re);
    if (!match) continue;
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${cid}-${String(max + 1 + offset).padStart(2, "0")}`;
}

function AddInventoryDialog({ open, onOpenChange, consignors, onCreated, onBulk }) {
  const [form, setForm] = useState(blankAddForm);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(blankAddForm());
    setQuery("");
    setPicked(null);
    setBusy(false);
  }, [open]);

  const term = query.trim();
  const matches = useMemo(() => {
    if (!term || picked) return [];
    const t = term.toLowerCase();
    return consignors
      .filter((c) => {
        const name = (c.full_name || "").toLowerCase();
        const id = String(c.consignor_id || "").toLowerCase();
        return name.includes(t) || id.includes(t);
      })
      .slice(0, 8);
  }, [consignors, term, picked]);

  const exact = consignors.find((c) => String(c.consignor_id) === term);
  const offerNew =
    !picked && /^\d{4}$/.test(term) && !exact && !isReservedConsignorNumber(term);
  const reservedTyped = !picked && isReservedConsignorNumber(term);

  const setField = (patch) => setForm((f) => ({ ...f, ...patch }));

  const save = async (e) => {
    e.preventDefault();
    const description = titleCaseWords(form.description);
    if (!description) {
      toast.error("Description is required");
      return;
    }
    const price = Number(form.asking_price);
    if (!(price > 0)) {
      toast.error("Enter a price greater than 0");
      return;
    }

    const inHouse = !!form.is_house;
    let target = null;
    if (!inHouse) {
      target = picked;
      if (!target && exact) {
        target = {
          mode: "existing",
          id: exact.consignor_id,
          label: consignorOptionLabel(exact),
        };
      } else if (!target && offerNew) {
        target = { mode: "new", id: term };
      }
      if (!target) {
        toast.error(
          reservedTyped
            ? "That number is reserved"
            : "Choose a consignor, or enter a new 4-digit number"
        );
        return;
      }
    }

    setBusy(true);
    try {
      const payload = {
        description,
        category: form.category || "Other",
        size: form.size.trim(),
        condition: form.condition || "",
        asking_price: price,
        date_in: form.date_in || undefined,
        color: capitalizeFirstLetter(form.color),
        is_house: inHouse,
      };
      if (!inHouse) {
        let cid = target.id;
        if (target.mode === "new") {
          const { data: created } = await api.post("/consignors", {
            full_name: `(Name needed · ${target.id})`,
            consignor_id: target.id,
            payout_method: "Cash",
            import_flags: ["missing_name"],
          });
          cid = created.consignor_id;
        }
        payload.consignor_id = cid;
      }
      const { data } = await api.post("/inventory", payload);
      toast.success(`Saved ${data.item_id}`);
      onCreated(data);
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="add-inventory-dialog"
        className="max-w-lg max-h-[90vh] overflow-y-auto"
        onPointerDownOutside={keepAddItemOpen}
        onInteractOutside={keepAddItemOpen}
        onFocusOutside={retainDatePopover}
      >
        <DialogHeader>
          <DialogTitle>Add item</DialogTitle>
          <DialogDescription>
            Define the piece and who it belongs to.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <div className={form.is_house ? "pointer-events-none" : undefined}>
            <Label
              className={`text-[10px] tracking-[0.14em] uppercase ${
                form.is_house ? "text-neutral-400" : ""
              }`}
            >
              Consignor
            </Label>
            {form.is_house ? (
              <Input
                data-testid="add-inventory-consignor"
                value=""
                disabled
                readOnly
                placeholder="Search name or number"
                className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)] disabled:cursor-not-allowed disabled:bg-neutral-100 disabled:text-neutral-400 disabled:opacity-70"
              />
            ) : picked ? (
              <div className="mt-1 flex items-center justify-between gap-2 rounded-[8px] border border-[var(--ee-sidebar-border)] px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">
                    {picked.mode === "new"
                      ? `${picked.id} · Needs name`
                      : picked.label}
                  </div>
                  {picked.mode === "new" ? (
                    <p className="text-[12px] text-neutral-500">
                      Name can be added later from the need-review list.
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  data-testid="add-inventory-consignor-clear"
                  className="text-[12px] font-semibold text-[var(--ee-magenta)] shrink-0"
                  onClick={() => {
                    setPicked(null);
                    setQuery("");
                  }}
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <Input
                  data-testid="add-inventory-consignor"
                  value={query}
                  autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name or number"
                  className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                />
                {term ? (
                  <div className="mt-2 max-h-40 overflow-y-auto border border-[var(--ee-sidebar-border)] rounded-[8px] bg-[var(--ee-panel)]">
                    {matches.map((c) => (
                      <button
                        key={c.consignor_id}
                        type="button"
                        data-testid={`add-inventory-pick-${c.consignor_id}`}
                        onClick={() =>
                          setPicked({
                            mode: "existing",
                            id: c.consignor_id,
                            label: consignorOptionLabel(c),
                          })
                        }
                        className="w-full text-left px-3 py-2 text-sm border-b last:border-0 border-[var(--ee-sidebar-border)] hover:bg-[var(--ee-magenta-soft)]"
                      >
                        <span className="font-semibold">{consignorOptionLabel(c)}</span>
                      </button>
                    ))}
                    {offerNew ? (
                      <button
                        type="button"
                        data-testid="add-inventory-new-consignor"
                        onClick={() => setPicked({ mode: "new", id: term })}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--ee-magenta-soft)]"
                      >
                        <span className="font-semibold">Add {term}</span>
                        <span className="text-neutral-500"> · name later</span>
                      </button>
                    ) : null}
                    {reservedTyped ? (
                      <p className="px-3 py-2 text-sm text-neutral-500">
                        That number is reserved.
                      </p>
                    ) : null}
                    {!matches.length && !offerNew && !reservedTyped ? (
                      <p className="px-3 py-2 text-sm text-neutral-500">
                        No match. Enter a 4-digit number to add one.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>

          <div>
            <Label className="text-[10px] tracking-[0.14em] uppercase">Description</Label>
            <Input
              data-testid="add-inventory-description"
              value={form.description}
              onChange={(e) => setField({ description: e.target.value })}
              onBlur={(e) =>
                setField({ description: titleCaseWords(e.target.value) })
              }
              className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Category</Label>
              <Select
                value={form.category}
                onValueChange={(v) =>
                  setForm((f) => ({
                    ...f,
                    category: v,
                    size: sizesForCategory(v).includes(f.size) ? f.size : "",
                    sizeCustom: false,
                  }))
                }
              >
                <SelectTrigger data-testid="add-inventory-category" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Condition</Label>
              <Select
                value={form.condition}
                onValueChange={(v) => setField({ condition: v })}
              >
                <SelectTrigger data-testid="add-inventory-condition" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONDITIONS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Size</Label>
              <SizeField
                category={form.category}
                value={form.size}
                custom={form.sizeCustom}
                onCustomChange={(sizeCustom) => setField({ sizeCustom })}
                onChange={(size) => setField({ size })}
                testId="add-inventory-size"
                className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
              />
            </div>
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Color</Label>
              <ColorField
                testId="add-inventory-color"
                value={form.color}
                onChange={(color) => setField({ color })}
                className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Price</Label>
              <DollarInput
                testId="add-inventory-price"
                value={form.asking_price}
                onChange={(asking_price) => setField({ asking_price })}
                className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
              />
            </div>
            <div>
              <Label className="text-[10px] tracking-[0.14em] uppercase">Date in</Label>
              <DateField
                value={form.date_in}
                onChange={(v) => setField({ date_in: v })}
                testId="add-inventory-date"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 pt-1 cursor-pointer">
            <Checkbox
              data-testid="add-inventory-in-house"
              checked={!!form.is_house}
              onCheckedChange={(v) => {
                const on = v === true;
                setField({ is_house: on });
                if (on) {
                  setPicked(null);
                  setQuery("");
                }
              }}
            />
            <span className="text-sm">In House</span>
          </label>

          <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between sm:space-x-0">
            <Button
              type="button"
              variant="ghost"
              data-testid="bulk-add-btn"
              className="ee-btn-label mr-auto h-auto px-0 text-[var(--ee-magenta)] font-medium hover:bg-transparent hover:text-[var(--ee-magenta)]"
              onClick={onBulk}
              disabled={busy}
            >
              Bulk
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                className="ee-btn-label text-neutral-600"
                onClick={() => onOpenChange(false)}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                data-testid="add-inventory-save"
                disabled={busy}
                className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              >
                {busy ? "Saving…" : "Add item"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const fieldLabel = "text-[10px] tracking-[0.14em] uppercase";
const fieldInput = "h-9 rounded-[8px] border-[var(--ee-sidebar-border)]";

function BulkAddDialog({ open, onOpenChange, consignors, items }) {
  const [rows, setRows] = useState(() => [blankBulkRow(), blankBulkRow(), blankBulkRow()]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(null);
  const [inHouse, setInHouse] = useState(false);
  const [dateIn, setDateIn] = useState(todayIso);

  useEffect(() => {
    if (!open) return;
    setRows([blankBulkRow(), blankBulkRow(), blankBulkRow()]);
    setQuery("");
    setPicked(null);
    setInHouse(false);
    setDateIn(todayIso());
  }, [open]);

  const term = query.trim();
  const matches = useMemo(() => {
    if (!term || picked) return [];
    const t = term.toLowerCase();
    return consignors
      .filter((c) => {
        const name = (c.full_name || "").toLowerCase();
        const id = String(c.consignor_id || "").toLowerCase();
        return name.includes(t) || id.includes(t);
      })
      .slice(0, 8);
  }, [consignors, term, picked]);

  const exact = consignors.find((c) => String(c.consignor_id) === term);
  const offerNew =
    !picked && /^\d{4}$/.test(term) && !exact && !isReservedConsignorNumber(term);
  const reservedTyped = !picked && isReservedConsignorNumber(term);

  const consignorNumber = inHouse
    ? "HOUSE"
    : picked?.id
      ? String(picked.id)
      : /^\d{4}$/.test(term) && !isReservedConsignorNumber(term)
        ? term
        : "";

  const patchRow = (key, patch) =>
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="bulk-add-dialog"
        className="max-w-4xl max-h-[90vh] overflow-y-auto"
        onPointerDownOutside={retainDatePopover}
        onInteractOutside={retainDatePopover}
        onFocusOutside={retainDatePopover}
      >
        <DialogHeader>
          <DialogTitle>Add several</DialogTitle>
          <DialogDescription>One consignor, then a row for each piece.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className={inHouse ? "pointer-events-none" : undefined}>
            <Label className={`${fieldLabel} ${inHouse ? "text-neutral-400" : ""}`}>
              Consignor
            </Label>
            {inHouse ? (
              <Input
                data-testid="bulk-add-consignor"
                value=""
                disabled
                readOnly
                placeholder="Search name or number"
                className={`mt-1 ${fieldInput} disabled:cursor-not-allowed disabled:bg-neutral-100 disabled:text-neutral-400 disabled:opacity-70`}
              />
            ) : picked ? (
              <div className="mt-1 flex items-center justify-between gap-2 rounded-[8px] border border-[var(--ee-sidebar-border)] px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">
                    {picked.mode === "new" ? `${picked.id} · Needs name` : picked.label}
                  </div>
                  {picked.mode === "new" ? (
                    <p className="text-[12px] text-neutral-500">
                      Name can be added later from the need-review list.
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  data-testid="bulk-add-consignor-clear"
                  className="text-[12px] font-semibold text-[var(--ee-magenta)] shrink-0"
                  onClick={() => {
                    setPicked(null);
                    setQuery("");
                  }}
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <Input
                  data-testid="bulk-add-consignor"
                  value={query}
                  autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name or number"
                  className={`mt-1 ${fieldInput}`}
                />
                {term ? (
                  <div className="mt-2 max-h-40 overflow-y-auto border border-[var(--ee-sidebar-border)] rounded-[8px] bg-[var(--ee-panel)]">
                    {matches.map((c) => (
                      <button
                        key={c.consignor_id}
                        type="button"
                        data-testid={`bulk-add-pick-${c.consignor_id}`}
                        onClick={() =>
                          setPicked({
                            mode: "existing",
                            id: c.consignor_id,
                            label: consignorOptionLabel(c),
                          })
                        }
                        className="w-full text-left px-3 py-2 text-sm border-b last:border-0 border-[var(--ee-sidebar-border)] hover:bg-[var(--ee-magenta-soft)]"
                      >
                        <span className="font-semibold">{consignorOptionLabel(c)}</span>
                      </button>
                    ))}
                    {offerNew ? (
                      <button
                        type="button"
                        data-testid="bulk-add-new-consignor"
                        onClick={() => setPicked({ mode: "new", id: term })}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--ee-magenta-soft)]"
                      >
                        <span className="font-semibold">Add {term}</span>
                        <span className="text-neutral-500"> · name later</span>
                      </button>
                    ) : null}
                    {reservedTyped ? (
                      <p className="px-3 py-2 text-sm text-neutral-500">That number is reserved.</p>
                    ) : null}
                    {!matches.length && !offerNew && !reservedTyped ? (
                      <p className="px-3 py-2 text-sm text-neutral-500">
                        No match. Enter a 4-digit number to add one.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>

          <label className="flex items-center gap-2 pt-1 cursor-pointer">
            <Checkbox
              data-testid="bulk-add-in-house"
              checked={inHouse}
              onCheckedChange={(v) => {
                const on = v === true;
                setInHouse(on);
                if (on) {
                  setPicked(null);
                  setQuery("");
                }
              }}
            />
            <span className="text-sm">In House</span>
          </label>

          <div className="max-w-[220px]">
            <Label className={fieldLabel}>Date in</Label>
            <DateField value={dateIn} onChange={setDateIn} testId="bulk-add-date" />
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[680px] rounded-[8px] border border-[var(--ee-sidebar-border)]">
              <div className="grid grid-cols-[4.75rem_minmax(0,1.5fr)_minmax(0,1.05fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.75fr)_1.75rem] gap-2 px-2 py-1.5 border-b border-[var(--ee-sidebar-border)] bg-black/[0.02]">
                <span />
                {["Description", "Category", "Size", "Color", "Price"].map((label) => (
                  <Label key={label} className={fieldLabel}>
                    {label}
                  </Label>
                ))}
                <span />
              </div>
              {rows.map((row, index) => {
                const hint = previewItemId(consignorNumber, items, index);
                return (
                  <div
                    key={row.key}
                    className="grid grid-cols-[4.75rem_minmax(0,1.5fr)_minmax(0,1.05fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.75fr)_1.75rem] gap-2 items-center px-2 py-1.5 border-b last:border-0 border-[var(--ee-sidebar-border)]"
                  >
                    <span
                      data-testid={`bulk-row-id-${index}`}
                      className="text-[11px] tracking-wide text-neutral-400 tabular-nums"
                    >
                      {hint}
                    </span>
                    <Input
                      aria-label="Description"
                      data-testid={`bulk-add-description-${index}`}
                      value={row.description}
                      onChange={(e) => patchRow(row.key, { description: e.target.value })}
                      onBlur={(e) =>
                        patchRow(row.key, {
                          description: titleCaseWords(e.target.value),
                        })
                      }
                      className={fieldInput}
                    />
                    <Select
                      value={row.category}
                      onValueChange={(v) =>
                        patchRow(row.key, {
                          category: v,
                          size: sizesForCategory(v).includes(row.size) ? row.size : "",
                          sizeCustom: false,
                        })
                      }
                    >
                      <SelectTrigger
                        aria-label="Category"
                        data-testid={`bulk-add-category-${index}`}
                        className={fieldInput}
                      >
                        <SelectValue placeholder="Category" />
                      </SelectTrigger>
                      <SelectContent>
                        {CATEGORIES.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <SizeField
                      ariaLabel="Size"
                      category={row.category}
                      value={row.size}
                      custom={row.sizeCustom}
                      onCustomChange={(sizeCustom) => patchRow(row.key, { sizeCustom })}
                      onChange={(size) => patchRow(row.key, { size })}
                      testId={`bulk-add-size-${index}`}
                      className={fieldInput}
                    />
                    <ColorField
                      ariaLabel="Color"
                      testId={`bulk-add-color-${index}`}
                      value={row.color}
                      onChange={(color) => patchRow(row.key, { color })}
                      className={fieldInput}
                    />
                    <DollarInput
                      ariaLabel="Price"
                      testId={`bulk-add-price-${index}`}
                      value={row.price}
                      onChange={(price) => patchRow(row.key, { price })}
                      className={fieldInput}
                    />
                    <button
                      type="button"
                      data-testid={`bulk-add-remove-${index}`}
                      aria-label="Remove row"
                      disabled={rows.length <= 1}
                      className="inline-flex h-8 w-7 items-center justify-center rounded-[6px] text-neutral-400 hover:text-neutral-700 hover:bg-black/[0.04] disabled:opacity-30 disabled:pointer-events-none"
                      onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
                    >
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            data-testid="bulk-add-row"
            className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] h-9"
            onClick={() => setRows((prev) => [...prev, blankBulkRow()])}
          >
            <Plus size={14} />
            Add row
          </Button>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              className="ee-btn-label text-neutral-600"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              data-testid="bulk-add-save"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              onClick={() => {
                setRows((prev) =>
                  prev.map((r) => ({
                    ...r,
                    description: titleCaseWords(r.description),
                    color: capitalizeFirstLetter(r.color),
                  }))
                );
                toast.message("This is a preview. Nothing was saved.");
              }}
            >
              Save pieces
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function Inventory() {
  const { user } = useAuth();
  const canDelete = isManagerOrAdmin(user);
  const canEditPrice = isManagerOrAdmin(user);
  const retailView = roleOf(user) === "retail";
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [discounts, setDiscounts] = useState([]);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [tagsOnly, setTagsOnly] = useState(false);
  const [houseOnly, setHouseOnly] = useState(
    () => searchParams.get("house") === "1"
  );
  const [selected, setSelected] = useState(new Set());
  const [focusId, setFocusId] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanSave, setScanSave] = useState(null);
  const [scanAssign, setScanAssign] = useState("existing");
  const [scanNewName, setScanNewName] = useState("");
  const [consignors, setConsignors] = useState([]);
  const [savingScan, setSavingScan] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editDraft, setEditDraft] = useState(null);
  const [editBusy, setEditBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [soldConfirmOpen, setSoldConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [view, setView] = useState(readView);
  const fileRef = useRef(null);
  const nav = useNavigate();

  const load = () => api.get("/inventory").then((r) => setItems(r.data));
  useEffect(() => {
    load();
    api.get("/consignors").then((r) => setConsignors(r.data)).catch(() => {});
    api.get("/settings").then((r) => setDiscounts(r.data?.discounts || [])).catch(() => {});
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* ignore */
    }
  }, [view]);

  useEffect(() => {
    setHouseOnly(searchParams.get("house") === "1");
  }, [searchParams]);

  const setHouseFilter = (on) => {
    setHouseOnly(on);
    const next = new URLSearchParams(searchParams);
    if (on) next.set("house", "1");
    else next.delete("house");
    setSearchParams(next, { replace: true });
  };

  const today = new Date().toISOString().slice(0, 10);
  const sevenAhead = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  })();

  const flaggedCount = useMemo(
    () => items.filter((i) => i.needs_review || (i.import_flags || []).length > 0).length,
    [items]
  );

  const activeCount = useMemo(
    () =>
      items.filter((i) => i.status === "Active" || i.status === "Expired").length,
    [items]
  );

  const houseCount = useMemo(
    () => items.filter((i) => isHouseItem(i)).length,
    [items]
  );

  const tagQueue = useMemo(
    () =>
      items.filter(
        (i) =>
          i.tags_printed === false &&
          (i.status === "Active" || i.status === "Expired")
      ),
    [items]
  );

  const filtered = useMemo(() => {
    const term = q.toLowerCase().trim();
    return items.filter((i) => {
      if (houseOnly && !isHouseItem(i)) return false;
      if (tagsOnly && i.tags_printed !== false) return false;
      if (flaggedOnly && !(i.needs_review || (i.import_flags || []).length)) {
        return false;
      }
      if (term) {
        const hay = `${i.item_id} ${i.text_id || ""} ${i.description} ${i.consignor_id} ${i.consignor_name} ${i.rack || ""} ${i.color || ""} ${isHouseItem(i) ? "in house house" : ""}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      if (statusFilter === "All") return true;
      if (statusFilter === "Expiring Soon") {
        return (
          !isHouseItem(i) &&
          i.status === "Active" &&
          i.period_end &&
          i.period_end <= sevenAhead &&
          i.period_end >= today
        );
      }
      // Expired pieces stay on the floor until donated / returned / sold
      if (statusFilter === "Active") {
        return (
          displayStatus(i) === "Active" ||
          (!isHouseItem(i) && i.status === "Expired")
        );
      }
      if (statusFilter === "Expired") {
        return i.status === "Expired" && !isHouseItem(i);
      }
      return displayStatus(i) === statusFilter;
    });
  }, [items, q, statusFilter, flaggedOnly, houseOnly, tagsOnly, today, sevenAhead]);

  useEffect(() => {
    if (filtered.length === 0) {
      setFocusId(null);
      return;
    }
    if (!focusId || !filtered.some((i) => i.item_id === focusId)) {
      setFocusId(filtered[0].item_id);
    }
  }, [filtered, focusId]);

  const focused = useMemo(
    () => filtered.find((i) => i.item_id === focusId) || null,
    [filtered, focusId]
  );

  const allChecked = filtered.length > 0 && filtered.every((i) => selected.has(i.item_id));

  const toggle = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const toggleAll = () => {
    if (allChecked) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filtered.map((i) => i.item_id)));
    }
  };

  const bulk = async (action, ids = [...selected]) => {
    if (!ids.length) return;
    try {
      await api.post("/inventory/bulk", { item_ids: ids, action });
      toast.success(`${ids.length} item(s) updated`);
      setSelected(new Set());
      load();
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    }
  };

  const printTags = (ids) => {
    if (!ids?.length) return;
    window.open(`/print/tags?ids=${encodeURIComponent(ids.join(","))}`, "_blank", "noopener");
  };

  const onImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await api.post("/inventory/import", form);
      setImportResult(res.data);
      await load();
      if (res.data.created > 0) {
        const extra = res.data.consignors_created
          ? ` · ${res.data.consignors_created} consignor${
              res.data.consignors_created === 1 ? "" : "s"
            } created`
          : "";
        toast.success(
          `Imported ${res.data.created} item${res.data.created === 1 ? "" : "s"}${extra}`
        );
      } else {
        toast.message("Import finished — no new items created");
      }
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setImporting(false);
    }
  };

  const saveScannedItem = async () => {
    if (!scanSave) return;
    if (!scanSave.description?.trim()) return toast.error("Description is required");
    const price = Number(scanSave.asking_price);
    if (!(price > 0)) return toast.error("Enter a price greater than 0");
    let cid = (scanSave.consignor_id || "").trim();
    if (scanAssign === "new") {
      const full_name = scanNewName.trim();
      if (full_name.length < 2) return toast.error("Enter the consignor's name");
    } else if (!consignors.some((c) => c.consignor_id === cid)) {
      return toast.error("Choose a listed consignor, or add a new one");
    }
    setSavingScan(true);
    try {
      if (scanAssign === "new") {
        const { data: created } = await api.post("/consignors", {
          full_name: scanNewName.trim(),
          payout_method: "Cash",
        });
        cid = created.consignor_id;
        setConsignors((prev) =>
          prev.some((c) => c.consignor_id === created.consignor_id)
            ? prev
            : [...prev, created]
        );
      }
      const { data } = await api.post("/inventory", {
        consignor_id: cid,
        description: scanSave.description.trim(),
        category: scanSave.category || "Other",
        size: scanSave.size || "",
        condition: scanSave.condition || "",
        asking_price: price,
        date_in: scanSave.date_in || undefined,
        rack: scanSave.rack || "",
        color: scanSave.color || "",
        text_id: scanSave.text_id || "",
      });
      toast.success(`Saved ${data.item_id}`);
      setScanSave(null);
      setScanAssign("existing");
      setScanNewName("");
      await load();
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setSavingScan(false);
    }
  };

  const focusedTone = focused ? toneFor(focused, today) : null;

  const saveMedia = async (itemId, nextMedia) => {
    setItems((prev) =>
      prev.map((i) => (i.item_id === itemId ? { ...i, media: nextMedia } : i))
    );
    try {
      const { data } = await api.patch(`/inventory/${itemId}`, { media: nextMedia });
      if (data && Array.isArray(data.media)) {
        setItems((prev) =>
          prev.map((i) => (i.item_id === itemId ? { ...i, ...data } : i))
        );
      }
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
      load();
      throw e;
    }
  };

  const openEdit = (item) => {
    setEditDraft({
      item_id: item.item_id,
      description: item.description || "",
      category: item.category || "Other",
      size: item.size || "",
      condition: item.condition || "Excellent",
      asking_price: String(item.asking_price ?? ""),
      rack: item.rack || "",
      color: item.color || "",
      sizeCustom: false,
      text_id: item.text_id || "",
      status: item.status || "Active",
    });
    setEditOpen(true);
  };

  const saveEdit = async () => {
    if (!editDraft?.item_id) return;
    if (!editDraft.description.trim()) return toast.error("Description is required");
    const payload = {
      description: titleCaseWords(editDraft.description),
      category: editDraft.category,
      size: editDraft.size.trim(),
      condition: editDraft.condition,
      rack: editDraft.rack.trim(),
      color: capitalizeFirstLetter(editDraft.color),
      text_id: editDraft.text_id.trim(),
      status: editDraft.status,
    };
    if (canEditPrice) {
      const raw = String(editDraft.asking_price ?? "").trim();
      const price = Number(raw);
      if (raw === "" || Number.isNaN(price) || price < 0) {
        return toast.error("Enter a valid listing price");
      }
      payload.asking_price = price;
    }
    setEditBusy(true);
    try {
      const { data } = await api.patch(`/inventory/${editDraft.item_id}`, payload);
      setItems((prev) =>
        prev.map((i) =>
          i.item_id === editDraft.item_id ? { ...i, ...data } : i
        )
      );
      toast.success("Item updated");
      setEditOpen(false);
      setEditDraft(null);
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setEditBusy(false);
    }
  };

  /** Drop the duplicate mark from this piece and its partner. */
  const keepBoth = async (item) => {
    const flags = (item.import_flags || []).filter((f) => f !== "possible_duplicate");
    try {
      await api.patch(`/inventory/${item.item_id}`, { import_flags: flags });
      setItems((prev) =>
        prev.map((i) => {
          if (i.item_id !== item.item_id && i.duplicate_of !== item.item_id) return i;
          const rest = (i.import_flags || []).filter((f) => f !== "possible_duplicate");
          return { ...i, import_flags: rest, needs_review: rest.length > 0, duplicate_of: null };
        })
      );
      toast.success("Keeping both");
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    }
  };

  const deleteItem = async (item) => {
    if (!canDelete || !item) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/inventory/${item.item_id}`);
      setItems((prev) =>
        prev
          .filter((i) => i.item_id !== item.item_id)
          .map((i) => {
            if (i.duplicate_of !== item.item_id) return i;
            const rest = (i.import_flags || []).filter((f) => f !== "possible_duplicate");
            return { ...i, import_flags: rest, needs_review: rest.length > 0, duplicate_of: null };
          })
      );
      setDeleteConfirmOpen(false);
      toast.success("Item deleted");
    } catch (e) {
      toast.error(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const activeChips = [
    statusFilter !== "All" && {
      key: "status",
      label: STATUS_FILTER_LABELS[statusFilter] || statusFilter,
      testid: "chip-status",
      clear: () => setStatusFilter("All"),
    },
    houseOnly && {
      key: "house",
      label: houseCount > 0 ? `In House (${houseCount})` : "In House",
      testid: "chip-house",
      clear: () => setHouseFilter(false),
    },
    flaggedOnly && {
      key: "review",
      label: flaggedCount > 0 ? `Needs review (${flaggedCount})` : "Needs review",
      testid: "chip-flagged",
      clear: () => setFlaggedOnly(false),
    },
    tagsOnly && {
      key: "tags",
      label: tagQueue.length > 0 ? `Tags to print (${tagQueue.length})` : "Tags to print",
      testid: "chip-tags",
      clear: () => setTagsOnly(false),
    },
  ].filter(Boolean);

  const clearAllFilters = () => {
    setStatusFilter("All");
    setHouseFilter(false);
    setFlaggedOnly(false);
    setTagsOnly(false);
  };

  const viewConsignor = (item) => {
    if (!item) return;
    if (isHouseItem(item)) {
      setQ("");
      setStatusFilter("All");
      setFlaggedOnly(false);
      setTagsOnly(false);
      setHouseFilter(true);
      nav("/inventory?house=1");
      return;
    }
    if (item.consignor_id) nav(`/consignors/${item.consignor_id}`);
  };

  return (
    <div className="px-4 sm:px-6 md:px-10 py-6 md:py-8 space-y-4 min-w-0 overflow-x-clip">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease }}
        className="space-y-3 min-w-0"
      >
        <div className="flex items-start justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <h1 data-testid="inventory-title" className="ee-page-title text-2xl">
              Inventory
            </h1>
            <p className="text-[13px] text-neutral-500 mt-0.5 break-words">
              {items.length} item{items.length === 1 ? "" : "s"} · {activeCount} on floor
              {houseCount ? ` · ${houseCount} in house` : ""}
              {flaggedCount ? ` · ${flaggedCount} need review` : ""}
              {` · ${filtered.length} shown`}
            </p>
          </div>
          <div className="ee-page-actions shrink-0">
            {tagQueue.length > 0 ? (
              <Button
                type="button"
                data-testid="print-tag-queue"
                className="ee-btn-label rounded-[8px] bg-[var(--ee-magenta)] text-white hover:bg-[#6f1655] h-9 px-2.5"
                onClick={() => printTags(tagQueue.map((i) => i.item_id))}
              >
                <Printer size={14} className="md:mr-1" />
                <span className="hidden sm:inline">
                  Print {tagQueue.length} tag{tagQueue.length === 1 ? "" : "s"}
                </span>
                <span className="sm:hidden">{tagQueue.length}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              data-testid="add-inventory-btn"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white h-9 px-3 rounded-[8px]"
              onClick={() => setAddOpen(true)}
            >
              <Plus size={14} className="md:mr-1" />
              <span className="hidden sm:inline">Add</span>
            </Button>
            {SHOW_ITEM_SCAN ? (
              <Button
                type="button"
                variant="ghost"
                data-testid="inventory-scan-item-btn"
                className="ee-btn-label rounded-[8px] text-neutral-600 h-9 px-2.5"
                onClick={() => setScanOpen(true)}
                title="Scan item"
              >
                <Camera size={14} className="md:mr-1" />
                <span className="hidden lg:inline">Scan</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              data-testid="import-inventory-btn"
              className="ee-btn-label rounded-[8px] text-neutral-600 h-9 px-2.5"
              disabled={importing}
              onClick={() => fileRef.current?.click()}
              title="Import CSV"
            >
              <Upload size={14} className="md:mr-1" />
              <span className="hidden lg:inline">
                {importing ? "Importing…" : "Import"}
              </span>
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="import-inventory-file"
              onChange={onImportFile}
            />
          </div>
        </div>
        <IntakeBanner />
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center min-w-0">
          <div className="relative w-full min-w-0 flex-1">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400"
            />
            <Input
              data-testid="inventory-search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search item, consignor, rack, color…"
              className="w-full pl-9 rounded-[8px] border-[var(--ee-sidebar-border)]"
            />
          </div>
          <div
            className="inline-flex shrink-0 rounded-[8px] border border-[var(--ee-sidebar-border)] bg-[var(--ee-panel)] p-0.5"
            role="group"
            aria-label="Inventory view"
          >
            {VIEWS.map(({ id, label, icon: Icon }) => {
              const on = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`inventory-view-${id}`}
                  onClick={() => setView(id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] text-[11px] font-semibold tracking-[0.06em] uppercase transition-colors ${
                    on
                      ? "bg-[var(--ee-magenta)] text-white"
                      : "text-neutral-600 hover:bg-black/[0.03]"
                  }`}
                  title={label}
                >
                  <Icon size={14} strokeWidth={1.75} />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                data-testid="add-filter-btn"
                className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] shrink-0"
              >
                <SlidersHorizontal size={14} className="md:mr-1" />
                <span className="hidden sm:inline">Filter</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[11rem] p-1">
              {STATUS_FILTERS.map((f) => (
                <DropdownMenuItem
                  key={f}
                  data-testid={`filter-${f.toLowerCase().replace(/\s+/g, "-")}`}
                  onClick={() => setStatusFilter(f)}
                  className="text-[13px]"
                >
                  {STATUS_FILTER_LABELS[f] || f}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="filter-house-btn"
                onClick={() => setHouseFilter(true)}
                className="text-[13px]"
              >
                <Home size={14} className="mr-2" />
                In House
                {houseCount > 0 ? ` (${houseCount})` : ""}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="filter-tags-btn"
                onClick={() => setTagsOnly(true)}
                className="text-[13px]"
              >
                <Printer size={14} className="mr-2" />
                Tags to print
                {tagQueue.length > 0 ? ` (${tagQueue.length})` : ""}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="filter-flagged-inventory-btn"
                onClick={() => setFlaggedOnly(true)}
                className="text-[13px]"
              >
                <Flag size={14} className="mr-2" />
                Needs review
                {flaggedCount > 0 ? ` (${flaggedCount})` : ""}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="active-filter-chips">
            {activeChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                data-testid={chip.testid}
                onClick={chip.clear}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full border border-[var(--ee-sidebar-border)] bg-black/[0.02] text-neutral-700 hover:border-[var(--ee-magenta)] transition-colors"
              >
                {chip.label}
                <X size={12} className="text-neutral-400" />
              </button>
            ))}
            <button
              type="button"
              data-testid="clear-all-filters"
              onClick={clearAllFilters}
              className="text-[11px] text-neutral-500 hover:text-[var(--ee-magenta)] px-1"
            >
              Clear
            </button>
          </div>
        )}
      </motion.div>

      {selected.size > 0 && (
        <div
          data-testid="bulk-bar"
          className="bg-[var(--ee-magenta-soft)] border border-[var(--ee-magenta)] rounded-[11px] px-4 py-2 flex flex-col sm:flex-row sm:items-center gap-2"
        >
          <span className="text-sm font-semibold text-[var(--ee-magenta)] shrink-0">
            {selected.size} selected
          </span>
          <div className="ee-page-actions sm:ml-auto">
            <Button
              data-testid="bulk-sold"
              size="sm"
              variant="outline"
              className="ee-btn-label"
              onClick={() => bulk("sold")}
            >
              Mark Sold
            </Button>
            <Button
              data-testid="bulk-donated"
              size="sm"
              variant="outline"
              className="ee-btn-label"
              onClick={() => bulk("donated")}
            >
              Mark Donated
            </Button>
            <Button
              data-testid="bulk-returned"
              size="sm"
              variant="outline"
              className="ee-btn-label"
              onClick={() => bulk("returned")}
            >
              Mark Returned
            </Button>
            <Button
              data-testid="bulk-print"
              size="sm"
              className="ee-btn-label bg-[var(--ee-magenta)] text-white hover:bg-[#6f1655]"
              onClick={() => printTags([...selected])}
            >
              <Printer size={12} className="mr-1" /> Print Tags
            </Button>
          </div>
        </div>
      )}

      <div
        className={
          view === "list" ? "ee-split-row" : "flex flex-col gap-4 min-w-0"
        }
      >
        {view === "list" && (
        <div className={`${panel} ee-split-list`}>
          <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--ee-sidebar-border)] shrink-0">
            <Checkbox
              checked={allChecked}
              onCheckedChange={toggleAll}
              data-testid="inv-select-all"
            />
            <span className="text-[10px] uppercase tracking-[0.14em] font-semibold text-neutral-500">
              {filtered.length} shown
            </span>
          </div>
          <div
            data-testid="inventory-tbody"
            className="ee-scroll-hide overflow-y-auto flex-1 min-h-0"
          >
            <ul className="divide-y divide-[var(--ee-sidebar-border)]">
              {filtered.map((i) => {
                const tone = toneFor(i, today);
                const flags = i.import_flags || [];
                const on = focusId === i.item_id;
                return (
                  <li key={i.item_id}>
                    <div
                      role="button"
                      tabIndex={0}
                      data-testid={`inv-row-${i.item_id}`}
                      onClick={() => setFocusId(i.item_id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setFocusId(i.item_id);
                        }
                      }}
                      className={`w-full text-left px-3 py-2 flex items-center gap-2.5 transition-colors relative cursor-pointer ${
                        on ? "bg-black/[0.03]" : "hover:bg-black/[0.015]"
                      }`}
                    >
                      <span
                        className="absolute left-0 top-0 bottom-0 w-[2px]"
                        style={{ background: on ? tone.accent : "transparent" }}
                      />
                      <div
                        className="shrink-0"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          data-testid={`inv-check-${i.item_id}`}
                          checked={selected.has(i.item_id)}
                          onCheckedChange={() => toggle(i.item_id)}
                        />
                      </div>
                      {(i.media || [])[0] ? (
                        <div className="w-9 h-9 rounded-[7px] overflow-hidden shrink-0 bg-neutral-100 border border-[var(--ee-sidebar-border)]">
                          <img
                            src={i.media[0]}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ) : null}
                      <div className="min-w-0 flex-1 pl-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-[13px] truncate">
                            {i.description}
                          </span>
                          <DuplicateMark item={i} />
                          {flags.length > 0 && !isDuplicate(i) && (
                            <Flag size={10} className="text-amber-700 shrink-0" />
                          )}
                        </div>
                        <div className="text-[10px] text-neutral-500 truncate mt-0.5">
                          {i.item_id}
                          {isHouseItem(i)
                            ? " · In House"
                            : i.rack
                              ? ` · ${i.rack}`
                              : ""}
                          {" · "}
                          {displayStatus(i)}
                          {i.tags_printed === false ? " · tag waiting" : ""}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className="text-[13px] font-semibold tabular-nums"
                          style={{ color: tone.ink }}
                        >
                          <SalePrice item={i} discounts={discounts} />
                        </div>
                        <div className="mt-0.5">
                          <TonePill tone={tone} />
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
              {filtered.length === 0 && (
                <li className="text-center text-sm text-neutral-400 py-12 font-light">
                  No items match.
                </li>
              )}
            </ul>
          </div>
        </div>
        )}

        {view === "cards" && (
          <div
            data-testid="inventory-tbody"
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 min-w-0"
          >
            {filtered.map((i) => {
              const tone = toneFor(i, today);
              const flags = i.import_flags || [];
              const on = focusId === i.item_id;
              return (
                <div
                  key={i.item_id}
                  role="button"
                  tabIndex={0}
                  data-testid={`inv-row-${i.item_id}`}
                  onClick={() => setFocusId(i.item_id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setFocusId(i.item_id);
                    }
                  }}
                  className={`${panel} p-4 text-left cursor-pointer min-w-0 transition-shadow ${
                    on ? "ring-2 ring-[var(--ee-magenta)]/30" : "hover:shadow-sm"
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className="shrink-0"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        data-testid={`inv-check-${i.item_id}`}
                        checked={selected.has(i.item_id)}
                        onCheckedChange={() => toggle(i.item_id)}
                      />
                    </div>
                    {(i.media || [])[0] ? (
                      <div className="w-12 h-12 rounded-[9px] overflow-hidden shrink-0 bg-neutral-100 border border-[var(--ee-sidebar-border)]">
                        <img
                          src={i.media[0]}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ) : (
                      <div
                        className="w-12 h-12 rounded-[9px] flex items-center justify-center text-[12px] font-bold shrink-0"
                        style={{
                          background: tone.avatar,
                          color: tone.ink,
                          boxShadow: `inset 0 0 0 1px ${tone.border}`,
                        }}
                      >
                        {initials(i.description)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-[13px] flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{i.description}</span>
                            <DuplicateMark item={i} />
                          </div>
                          <div className="text-[11px] text-neutral-500 truncate mt-0.5">
                            {i.item_id}
                            {isHouseItem(i)
                              ? " · In House"
                              : ` · ${i.rack || "—"}`}
                          </div>
                        </div>
                        <TonePill tone={tone} />
                      </div>
                      <div className="mt-3 flex items-end justify-between gap-2">
                        <div
                          className="text-lg font-bold tabular-nums"
                          style={{ color: tone.ink }}
                        >
                          <SalePrice item={i} discounts={discounts} />
                        </div>
                        <div className="text-[11px] text-neutral-500">
                          {displayStatus(i)}
                          {flags.length ? " · flagged" : ""}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="col-span-full text-center text-sm text-neutral-400 py-12 font-light">
                No items match.
              </div>
            )}
          </div>
        )}

        {view === "ledger" && (
          <div
            data-testid="inventory-tbody"
            className={`${panel} overflow-x-auto min-w-0`}
          >
            <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--ee-sidebar-border)]">
              <Checkbox
                checked={allChecked}
                onCheckedChange={toggleAll}
                data-testid="inv-select-all"
              />
              <span className="text-[10px] uppercase tracking-[0.14em] font-semibold text-neutral-500">
                {filtered.length} shown
              </span>
            </div>
            <table className="w-full text-left text-[13px] min-w-[720px]">
              <thead>
                <tr className="border-b border-[var(--ee-sidebar-border)] text-[10px] uppercase tracking-[0.14em] text-neutral-500 font-semibold">
                  <th className="w-10 px-3 py-2.5" />
                  <th className="px-3 py-2.5 font-semibold">Item</th>
                  <th className="px-3 py-2.5 font-semibold">ID</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold">Rack</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Price</th>
                  <th className="px-3 py-2.5 font-semibold">Consignor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ee-sidebar-border)]">
                {filtered.map((i) => {
                  const tone = toneFor(i, today);
                  const on = focusId === i.item_id;
                  return (
                    <tr
                      key={i.item_id}
                      data-testid={`inv-row-${i.item_id}`}
                      onClick={() => setFocusId(i.item_id)}
                      className={`cursor-pointer transition-colors ${
                        on ? "bg-black/[0.03]" : "hover:bg-black/[0.015]"
                      }`}
                    >
                      <td
                        className="px-3 py-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          data-testid={`inv-check-${i.item_id}`}
                          checked={selected.has(i.item_id)}
                          onCheckedChange={() => toggle(i.item_id)}
                        />
                      </td>
                      <td className="px-3 py-2.5 font-medium max-w-[200px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{i.description}</span>
                          <DuplicateMark item={i} />
                        </div>
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-neutral-500">
                        {i.item_id}
                      </td>
                      <td className="px-3 py-2.5">
                        <TonePill tone={tone} />
                      </td>
                      <td className="px-3 py-2.5 text-neutral-600">
                        {i.rack || "—"}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right tabular-nums font-semibold"
                        style={{ color: tone.ink }}
                      >
                        <SalePrice item={i} discounts={discounts} />
                      </td>
                      <td className="px-3 py-2.5 text-neutral-600 max-w-[160px] truncate">
                        {ownerLabel(i)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <div className="text-center text-sm text-neutral-400 py-12 font-light">
                No items match.
              </div>
            )}
          </div>
        )}

        {/* Detail panel */}
        <AnimatePresence mode="wait">
          {focused && focusedTone ? (
            <motion.div
              key={focused.item_id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.35, ease }}
              className={`${panel} ee-detail-panel p-5 sm:p-6 lg:p-8`}
              data-testid="inventory-detail"
            >
              <div className="flex items-start gap-3 sm:gap-4 min-w-0">
                <div
                  className="w-12 h-12 sm:w-14 sm:h-14 rounded-[11px] flex items-center justify-center text-[15px] font-bold shrink-0 overflow-hidden"
                  style={{
                    background: focusedTone.avatar,
                    color: focusedTone.ink,
                    boxShadow: `inset 0 0 0 1px ${focusedTone.border}`,
                  }}
                >
                  {(focused.media || [])[0] ? (
                    <img
                      src={focused.media[0]}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    initials(focused.description)
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="ee-detail-header">
                    <div className="min-w-0">
                      <h2 className="ee-page-title text-xl sm:text-2xl truncate">
                        {focused.description}
                      </h2>
                      <p className="text-sm text-neutral-500 mt-1 tabular-nums truncate">
                        {focused.item_id}
                        {focused.category ? ` · ${focused.category}` : ""}
                        {focused.color ? ` · ${focused.color}` : ""}
                      </p>
                    </div>
                    <div className="ee-detail-price shrink-0">
                      <div
                        className="text-xl sm:text-2xl font-bold tabular-nums"
                        style={{ color: focusedTone.ink }}
                      >
                        <SalePrice
                          item={focused}
                          discounts={discounts}
                          detail
                          ink={focusedTone.ink}
                        />
                      </div>
                      <span
                        className="inline-flex mt-1 text-[9px] uppercase tracking-[0.12em] font-semibold px-1.5 py-0.5 rounded border"
                        style={{
                          color: focusedTone.ink,
                          background: focusedTone.soft,
                          borderColor: focusedTone.border,
                        }}
                      >
                        {focusedTone.label}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-6 min-w-0">
                <ItemMediaGallery
                  media={focused.media || []}
                  onChange={(next) => saveMedia(focused.item_id, next)}
                />
              </div>

              {(focusedTone.reasons || []).length > 0 && (
                <div
                  data-testid="inventory-attention-reason"
                  className="mt-5 rounded-[11px] border p-3 min-w-0"
                  style={{
                    borderColor: focusedTone.border,
                    background: focusedTone.soft,
                  }}
                >
                  <div
                    className="text-[10px] tracking-[0.14em] uppercase font-semibold flex items-center gap-1"
                    style={{ color: focusedTone.ink }}
                  >
                    <Flag size={11} />
                    {focusedTone.label}
                  </div>
                  <ul
                    className="mt-1.5 text-sm space-y-1 break-words"
                    style={{ color: focusedTone.ink }}
                  >
                    {focusedTone.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="ee-meta-grid mt-8">
                {[
                  ["Status", <StatusPill key="s" status={displayStatus(focused)} />],
                  ["Size", focused.size || "—"],
                  ["Date in", fmtDate(focused.date_in)],
                  !isHouseItem(focused) && [
                    "Period end",
                    fmtDate(focused.period_end),
                  ],
                  [
                    "ID",
                    isHouseItem(focused)
                      ? "In House"
                      : focused.text_id || "—",
                  ],
                  !isHouseItem(focused) && [
                    "Consignor",
                    <button
                      key="c"
                      type="button"
                      onClick={() => viewConsignor(focused)}
                      className="block w-full max-w-full hover:text-[var(--ee-magenta)] text-left truncate"
                    >
                      {focused.consignor_name} · {focused.consignor_id}
                    </button>,
                  ],
                ]
                  .filter(Boolean)
                  .map(([label, value]) => (
                  <div key={label} className="ee-meta-cell">
                    <div className="ee-meta-label">{label}</div>
                    <div className="ee-meta-value">{value}</div>
                  </div>
                ))}
              </div>

              <div className="mt-8 flex flex-wrap gap-2 md:items-center">
                <Button
                  type="button"
                  data-testid="inventory-edit-btn"
                  className="ee-btn-label rounded-[8px] bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white whitespace-nowrap shrink-0 md:px-2.5"
                  onClick={() => openEdit(focused)}
                >
                  <Pencil size={13} className="mr-1" /> Edit item
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] whitespace-nowrap shrink-0 md:px-2.5"
                  onClick={() => printTags([focused.item_id])}
                >
                  <Printer size={13} className="mr-1" /> Print tag
                </Button>
                <Button
                  type="button"
                  data-testid="inventory-sold-btn"
                  variant="outline"
                  className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] whitespace-nowrap shrink-0 md:px-2.5"
                  onClick={() => setSoldConfirmOpen(true)}
                >
                  Mark sold
                </Button>
                <Button
                  type="button"
                  data-testid="inventory-view-consignor-btn"
                  variant="outline"
                  className="ee-btn-label rounded-[8px] border-[var(--ee-sidebar-border)] whitespace-nowrap shrink-0 md:px-2.5"
                  onClick={() => viewConsignor(focused)}
                >
                  View consignor
                </Button>
                {canDelete && isDuplicate(focused) ? (
                  <Button
                    type="button"
                    data-testid="inventory-not-duplicate-btn"
                    variant="outline"
                    className="ee-btn-label rounded-[8px] whitespace-nowrap shrink-0 md:px-2.5"
                    onClick={() => keepBoth(focused)}
                  >
                    Not a duplicate
                  </Button>
                ) : null}
                {canDelete ? (
                  <Button
                    type="button"
                    data-testid="inventory-delete-btn"
                    variant="outline"
                    disabled={deleteBusy}
                    className="ee-btn-label rounded-[8px] border-red-200 text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0 md:px-2.5"
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    <Trash2 size={13} className="mr-1" /> Delete
                  </Button>
                ) : null}
              </div>
            </motion.div>
          ) : view === "list" ? (
            <div
              className={`${panel} ee-detail-panel p-8 flex items-center justify-center text-sm text-neutral-400`}
            >
              Select an item to inspect.
            </div>
          ) : null}
        </AnimatePresence>
      </div>

      <AlertDialog open={soldConfirmOpen} onOpenChange={setSoldConfirmOpen}>
        <AlertDialogContent data-testid="inventory-sold-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Mark sold</AlertDialogTitle>
            <AlertDialogDescription>
              Mark this piece as sold?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="inventory-sold-cancel">
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              data-testid="inventory-sold-confirm"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              onClick={() => {
                if (focused) bulk("sold", [focused.item_id]);
                setSoldConfirmOpen(false);
              }}
            >
              Mark sold
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent data-testid="inventory-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete piece</AlertDialogTitle>
            <AlertDialogDescription>
              Delete this piece? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              data-testid="inventory-delete-cancel"
              disabled={deleteBusy}
            >
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              data-testid="inventory-delete-confirm"
              disabled={deleteBusy}
              className="ee-btn-label bg-red-700 hover:bg-red-800 text-white"
              onClick={() => deleteItem(focused)}
            >
              {deleteBusy ? "Deleting…" : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AddInventoryDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        consignors={consignors}
        onBulk={() => {
          setAddOpen(false);
          setBulkOpen(true);
        }}
        onCreated={async (item) => {
          setAddOpen(false);
          const [inv, cons] = await Promise.all([
            api.get("/inventory"),
            api.get("/consignors"),
          ]);
          setItems(inv.data);
          setConsignors(cons.data);
          setFocusId(item.item_id);
        }}
      />

      <BulkAddDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        consignors={consignors}
        items={items}
      />

      <ItemScanDialog
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        confirmLabel="Continue to save"
        onConfirm={(draft) => {
          const scannedId = (draft.consignor_id || "").trim();
          const known = consignors.some((c) => c.consignor_id === scannedId);
          setScanAssign("existing");
          setScanNewName("");
          setScanOpen(false);
          setScanSave({
            ...draft,
            consignor_id: known ? scannedId : "",
          });
        }}
      />

      <Dialog
        open={editOpen}
        onOpenChange={(o) => {
          if (!o) {
            setEditOpen(false);
            setEditDraft(null);
          }
        }}
      >
        <DialogContent data-testid="inventory-edit-dialog" className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit item</DialogTitle>
            <DialogDescription>
              Update floor details for {editDraft?.item_id}.
            </DialogDescription>
          </DialogHeader>
          {editDraft && (
            <div className="space-y-3 text-sm">
              <div>
                <Label className="text-[10px] tracking-[0.14em] uppercase">Description</Label>
                <Input
                  data-testid="inventory-edit-description"
                  value={editDraft.description}
                  onChange={(e) =>
                    setEditDraft((d) => ({ ...d, description: e.target.value }))
                  }
                  onBlur={(e) =>
                    setEditDraft((d) => ({
                      ...d,
                      description: titleCaseWords(e.target.value),
                    }))
                  }
                  className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Category</Label>
                  <Select
                    value={editDraft.category}
                    onValueChange={(v) =>
                      setEditDraft((d) => ({
                        ...d,
                        category: v,
                        size: sizesForCategory(v).includes(d.size) ? d.size : "",
                        sizeCustom: false,
                      }))
                    }
                  >
                    <SelectTrigger data-testid="inventory-edit-category" className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CATEGORIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Condition</Label>
                  <Select
                    value={editDraft.condition}
                    onValueChange={(v) =>
                      setEditDraft((d) => ({ ...d, condition: v }))
                    }
                  >
                    <SelectTrigger data-testid="inventory-edit-condition" className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CONDITIONS.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Size</Label>
                  <SizeField
                    category={editDraft.category}
                    value={editDraft.size}
                    custom={editDraft.sizeCustom}
                    onCustomChange={(sizeCustom) =>
                      setEditDraft((d) => ({ ...d, sizeCustom }))
                    }
                    onChange={(size) => setEditDraft((d) => ({ ...d, size }))}
                    testId="inventory-edit-size"
                    className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                  />
                </div>
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">
                    Listing price
                  </Label>
                  <DollarInput
                    testId="inventory-edit-price"
                    value={editDraft.asking_price}
                    disabled={!canEditPrice}
                    onChange={(asking_price) =>
                      setEditDraft((d) => ({ ...d, asking_price }))
                    }
                    className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)] disabled:opacity-60"
                  />
                  {retailView ? (
                    <p className="text-[11px] text-neutral-500 mt-1">
                      Only managers can change listing price.
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Rack</Label>
                  <Input
                    data-testid="inventory-edit-rack"
                    value={editDraft.rack}
                    onChange={(e) =>
                      setEditDraft((d) => ({ ...d, rack: e.target.value }))
                    }
                    className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                  />
                </div>
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Color</Label>
                  <ColorField
                    testId="inventory-edit-color"
                    value={editDraft.color}
                    onChange={(color) =>
                      setEditDraft((d) => ({ ...d, color }))
                    }
                    className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">ID</Label>
                  <Input
                    data-testid="inventory-edit-text-id"
                    value={editDraft.text_id}
                    onChange={(e) =>
                      setEditDraft((d) => ({ ...d, text_id: e.target.value }))
                    }
                    className="mt-1 rounded-[8px] border-[var(--ee-sidebar-border)]"
                  />
                </div>
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Status</Label>
                  <Select
                    value={editDraft.status}
                    onValueChange={(v) =>
                      setEditDraft((d) => ({ ...d, status: v }))
                    }
                  >
                    <SelectTrigger data-testid="inventory-edit-status" className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ITEM_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="ee-btn-label"
              onClick={() => {
                setEditOpen(false);
                setEditDraft(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              data-testid="inventory-edit-save"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              disabled={editBusy}
              onClick={saveEdit}
            >
              {editBusy ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!scanSave}
        onOpenChange={(o) => {
          if (o) return;
          setScanSave(null);
          setScanAssign("existing");
          setScanNewName("");
        }}
      >
        <DialogContent data-testid="scan-save-dialog" className="max-w-md">
          <DialogHeader>
            <DialogTitle>Save scanned item</DialogTitle>
            <DialogDescription>
              Attach it to a listed consignor, or add a new one.
            </DialogDescription>
          </DialogHeader>
          {scanSave && (
            <div className="space-y-3 text-sm">
              <div className="flex gap-2">
                <button
                  type="button"
                  data-testid="scan-assign-existing"
                  onClick={() => setScanAssign("existing")}
                  className={`flex-1 text-[11px] uppercase tracking-[0.12em] font-semibold py-2 px-2 rounded border ${
                    scanAssign === "existing"
                      ? "border-[var(--ee-magenta)] bg-[var(--ee-magenta-soft)] text-[var(--ee-magenta)]"
                      : "border-[var(--ee-border)] text-neutral-600"
                  }`}
                >
                  Listed
                </button>
                <button
                  type="button"
                  data-testid="scan-assign-new"
                  onClick={() => setScanAssign("new")}
                  className={`flex-1 text-[11px] uppercase tracking-[0.12em] font-semibold py-2 px-2 rounded border ${
                    scanAssign === "new"
                      ? "border-[var(--ee-magenta)] bg-[var(--ee-magenta-soft)] text-[var(--ee-magenta)]"
                      : "border-[var(--ee-border)] text-neutral-600"
                  }`}
                >
                  New consignor
                </button>
              </div>
              {scanAssign === "existing" ? (
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Consignor</Label>
                  <Select
                    value={scanSave.consignor_id || ""}
                    onValueChange={(v) =>
                      setScanSave((s) => ({ ...s, consignor_id: v }))
                    }
                  >
                    <SelectTrigger data-testid="scan-save-consignor" className="mt-1">
                      <SelectValue placeholder="Select a consignor…" />
                    </SelectTrigger>
                    <SelectContent>
                      {consignors.map((c) => (
                        <SelectItem key={c.consignor_id} value={c.consignor_id}>
                          {c.full_name} · {c.consignor_id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div>
                  <Label className="text-[10px] tracking-[0.14em] uppercase">Full name</Label>
                  <Input
                    data-testid="scan-new-consignor-name"
                    className="mt-1"
                    value={scanNewName}
                    onChange={(e) => setScanNewName(e.target.value)}
                    placeholder="Consignor name"
                  />
                </div>
              )}
              <p className="text-neutral-600 font-light">
                <span className="font-semibold text-neutral-900">{scanSave.description}</span>
                {scanSave.asking_price ? ` · $${scanSave.asking_price}` : ""}
                {scanSave.color ? ` · ${scanSave.color}` : ""}
                {scanSave.rack ? ` · ${scanSave.rack}` : ""}
              </p>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="ee-btn-label"
              onClick={() => setScanSave(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              data-testid="scan-save-confirm"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              disabled={savingScan}
              onClick={saveScannedItem}
            >
              {savingScan ? "Saving…" : "Save item"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!importResult} onOpenChange={(o) => !o && setImportResult(null)}>
        <DialogContent data-testid="inventory-import-summary-dialog" className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import summary</DialogTitle>
            <DialogDescription>
              Incomplete rows are still imported and flagged for review. Items sync to
              consignors by ID (or unique name).
            </DialogDescription>
          </DialogHeader>
          {importResult && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {[
                  ["Created", importResult.created],
                  ["Flagged", importResult.flagged || 0],
                  ["Consignors", importResult.consignors_created || 0],
                  ["Skipped", importResult.skipped],
                  ["Errors", importResult.errors?.length || 0],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="border border-[var(--ee-sidebar-border)] rounded-[11px] p-3"
                  >
                    <div className="text-[10px] uppercase tracking-[0.14em] text-neutral-500 font-semibold">
                      {label}
                    </div>
                    <div className="text-2xl font-semibold mt-1">{value}</div>
                  </div>
                ))}
              </div>

              {importResult.created_consignor_ids?.length > 0 && (
                <p className="text-neutral-600 font-light">
                  New consignors: {importResult.created_consignor_ids.join(", ")}
                </p>
              )}

              {(importResult.flagged_rows?.length > 0 ||
                importResult.skipped_rows?.length > 0 ||
                importResult.errors?.length > 0) && (
                <div className="max-h-48 overflow-y-auto ee-scroll-hide border border-[var(--ee-sidebar-border)] rounded-[11px] divide-y divide-[var(--ee-sidebar-border)]">
                  {importResult.flagged_rows?.map((f) => (
                    <div key={`f-${f.row}-${f.item_id}`} className="px-3 py-2 text-amber-800">
                      Row {f.row} ({f.item_id} → {f.consignor_id}):{" "}
                      {(f.flags || []).map(flagLabel).join(", ")}
                    </div>
                  ))}
                  {importResult.skipped_rows?.map((s) => (
                    <div key={`s-${s.row}-${s.reason}`} className="px-3 py-2 text-neutral-600">
                      Row {s.row}: {s.reason}
                      {s.matched_id ? ` (${s.matched_id})` : ""}
                    </div>
                  ))}
                  {importResult.errors?.map((err) => (
                    <div key={`e-${err.row}-${err.reason}`} className="px-3 py-2 text-red-700">
                      Row {err.row}: {err.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              data-testid="inventory-import-summary-close"
              className="ee-btn-label bg-[var(--ee-magenta)] hover:bg-[#6f1655] text-white"
              onClick={() => setImportResult(null)}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
