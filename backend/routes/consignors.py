"""Consignor routes."""
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from datetime import date, datetime, timezone
import csv
import io
import re
import uuid

import httpx

from models import (
    ConsignorCreate,
    ConsignorImportFlagged,
    ConsignorImportResult,
    ConsignorImportRowIssue,
    ConsignorUpdate,
)
from auth import get_current_user, normalize_role, require_roles
from consignor_fields import canon_expiry, has_phone, normalize_phones, present_phones
from id_gen import next_consignor_id, peek_next_consignor_id
from sale_ops import upsert_opening_balance
from csv_import_utils import parse_money

router = APIRouter(prefix="/api/consignors", tags=["consignors"])

_RETAIL_HIDDEN_FIELDS = (
    "total_owed",
    "payout_method",
    "payout_details",
    "consignor_split_pct",
    "payout_due",
)
_RETAIL_HIDDEN_SALE = (
    "store_cut",
    "consignor_cut",
    "consignor_split_pct",
    "payout_status",
    "payout_date",
    "payout_method",
)


def _redact_consignor_for_retail(c: dict) -> dict:
    for key in _RETAIL_HIDDEN_FIELDS:
        c.pop(key, None)
    for sale in c.get("sales") or []:
        for key in _RETAIL_HIDDEN_SALE:
            sale.pop(key, None)
    if "payouts" in c:
        c["payouts"] = []
    return c

PAYOUT_METHODS = {"Cash", "Check", "Zelle", "Venmo", "Store Credit", "Square"}
_HEADER_ALIASES = {
    "consignor_id": {
        "id",
        "consignor_id",
        "consignor",
        "ee_id",
        "boutique_id",
        "account_id",
    },
    "full_name": {"full_name", "fullname", "name", "consignor_name"},
    "phone": {
        "phone",
        "phone_number",
        "phonenumber",
        "mobile",
        "cell",
        "telephone",
    },
    "email": {"email", "e_mail", "email_address"},
    "address": {"address", "street_address", "mailing_address"},
    "expiry_action": {
        "expired_items",
        "expiry_action",
        "expire_action",
        "expired",
        "expiration",
        "donate_or_pickup",
        "donate_pickup",
    },
    "date_of_drop_off": {
        "date_of_drop_off",
        "drop_off_date",
        "date_of_dropoff",
        "dropoff_date",
        "date_in",
        "drop_off",
        "date",
    },
    "payout_method": {"payout_method", "payout", "method", "payment_method"},
    "payout_details": {"payout_details", "payout_detail", "payment_details"},
    "notes": {
        "notes",
        "note",
        "comments",
        "comment",
        "extra_notes",
        "extra_note",
    },
    "balance_owed": {
        "balance_owed",
        "amount_owed",
        "owed",
        "total_owed",
        "opening_balance",
        "balance",
        "payout_owed",
    },
}
_TEMPLATE_CSV = (
    "id,name,email,phone_number,expired_items,date_of_drop_off,extra_notes,balance_owed\n"
    "2001,Jane Doe,jane@example.com,508-555-0100,donate,2026-03-15,Venmo @jane-doe,125.00\n"
    "2002,,,,pick-up,,,\n"
    "2003,Sam Lee,,,1/4,,needs contact info,\n"
)


async def _balance_for(db, consignor_id: str) -> float:
    from house_stock import is_house_consignor_id

    if is_house_consignor_id(consignor_id):
        return 0.0
    cursor = db.sales.find(
        {"consignor_id": consignor_id, "payout_status": "Pending"},
        {"_id": 0, "consignor_cut": 1},
    )
    total = 0.0
    async for s in cursor:
        total += float(s.get("consignor_cut", 0))
    return round(total, 2)


async def _floor_counts_map(db) -> dict[str, int]:
    """Clothes still on the floor per consignor (Active + Expired)."""
    pipeline = [
        {"$match": {"status": {"$in": ["Active", "Expired"]}}},
        {"$group": {"_id": "$consignor_id", "n": {"$sum": 1}}},
    ]
    out: dict[str, int] = {}
    async for row in db.inventory.aggregate(pipeline):
        if row.get("_id"):
            out[row["_id"]] = int(row.get("n") or 0)
    return out


async def _active_count(db, consignor_id: str) -> int:
    """Items still on the floor (Active + Expired until donated/returned/sold)."""
    return await db.inventory.count_documents(
        {
            "consignor_id": consignor_id,
            "status": {"$in": ["Active", "Expired"]},
        }
    )


async def _balances_map(db) -> dict[str, float]:
    from house_stock import is_house_consignor_id

    pipeline = [
        {"$match": {"payout_status": "Pending"}},
        {"$group": {"_id": "$consignor_id", "balance": {"$sum": "$consignor_cut"}}},
    ]
    out: dict[str, float] = {}
    async for row in db.sales.aggregate(pipeline):
        cid = row.get("_id")
        if not cid or is_house_consignor_id(cid):
            continue
        cut = round(float(row.get("balance") or 0), 2)
        if cut <= 0:
            continue
        out[cid] = cut
    return out


async def _refresh_expired(db) -> None:
    from house_stock import refresh_expired_inventory

    await refresh_expired_inventory(db)


async def _expired_counts_map(db) -> dict[str, int]:
    from house_stock import house_inventory_mongo_match

    pipeline = [
        {"$match": {"status": "Expired", "$nor": [house_inventory_mongo_match()]}},
        {"$group": {"_id": "$consignor_id", "n": {"$sum": 1}}},
    ]
    out: dict[str, int] = {}
    async for row in db.inventory.aggregate(pipeline):
        if row.get("_id"):
            out[row["_id"]] = int(row.get("n") or 0)
    return out


async def _live_counts_map(db) -> dict[str, int]:
    """Active (not yet expired) items still on the floor per consignor."""
    pipeline = [
        {"$match": {"status": "Active"}},
        {"$group": {"_id": "$consignor_id", "n": {"$sum": 1}}},
    ]
    out: dict[str, int] = {}
    async for row in db.inventory.aggregate(pipeline):
        if row.get("_id"):
            out[row["_id"]] = int(row.get("n") or 0)
    return out


def _apply_derived_review(c: dict, expired_n: int, live_n: int | None = None) -> None:
    """Derive review flags, live floor count, and payout-due from current state."""
    c["expired_items"] = int(expired_n or 0)
    if live_n is None:
        floor_n = int(c.get("floor_items") or c.get("active_items") or 0)
        live_n = max(0, floor_n - c["expired_items"])
    c["live_items"] = int(live_n or 0)

    flags = [f for f in (c.get("import_flags") or []) if f not in ("expired_items", "missing_contact")]
    if c["expired_items"] > 0:
        flags.append("expired_items")
    email = (c.get("email") or "").strip()
    if not email and not has_phone(c):
        flags.append("missing_contact")
    c["import_flags"] = flags
    c["needs_review"] = bool(flags)
    owed = float(c.get("total_owed") or 0)
    c["payout_due"] = owed > 0


def _norm_header(raw: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (raw or "").strip().lower()).strip("_")


def _map_headers(fieldnames: list[str] | None) -> dict[str, str]:
    """Map canonical field → actual CSV column name."""
    mapping: dict[str, str] = {}
    if not fieldnames:
        return mapping
    for col in fieldnames:
        key = _norm_header(col)
        for canonical, aliases in _HEADER_ALIASES.items():
            if key in aliases and canonical not in mapping:
                mapping[canonical] = col
                break
    return mapping


def _norm_phone(phone: str) -> str:
    return re.sub(r"\D+", "", phone or "")


def _cell(row: dict, mapping: dict[str, str], field: str) -> str:
    col = mapping.get(field)
    if not col:
        return ""
    return (row.get(col) or "").strip()


def _normalize_external_id(raw: str) -> str:
    """Keep boutique IDs as digit strings (e.g. 2001)."""
    s = (raw or "").strip()
    if not s:
        return ""
    digits = re.sub(r"\D+", "", s)
    if digits and (digits == s or re.fullmatch(r"\d+", s)):
        return digits
    return s


def _parse_drop_off_date(raw: str) -> tuple[str, bool]:
    """Return (value, parsed_ok). Empty input → ('', True)."""
    s = (raw or "").strip()
    if not s:
        return "", True
    formats = (
        "%Y-%m-%d",
        "%m/%d/%Y",
        "%m/%d/%y",
        "%m-%d-%Y",
        "%m-%d-%y",
        "%d/%m/%Y",
        "%B %d, %Y",
        "%b %d, %Y",
        "%B %d %Y",
        "%b %d %Y",
    )
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt).date().isoformat(), True
        except ValueError:
            continue
    return s, False


def _infer_payout_from_notes(notes: str) -> tuple[str, str]:
    """Best-effort Venmo/Zelle detection from freeform notes."""
    text = notes or ""
    lower = text.lower()
    if "venmo" in lower or re.search(r"(?<!\w)@[A-Za-z0-9._-]+", text):
        m = re.search(r"@[A-Za-z0-9._-]+", text)
        detail = m.group(0) if m else text.strip()
        return "Venmo", detail
    if "zelle" in lower:
        return "Zelle", text.strip()
    return "Cash", ""


def _compute_import_flags(
    *,
    full_name: str,
    email: str,
    phone: str,
    date_of_drop_off: str,
    date_parsed_ok: bool,
) -> list[str]:
    flags: list[str] = []
    if len(full_name.strip()) < 2:
        flags.append("missing_name")
    if not email and not phone:
        flags.append("missing_contact")
    if not date_of_drop_off:
        flags.append("missing_drop_off_date")
    elif not date_parsed_ok:
        flags.append("unparsed_drop_off_date")
    return flags


async def _insert_consignor(db, body: ConsignorCreate) -> dict:
    from boutique_settings import current_consignor_split_pct

    cid = (body.consignor_id or "").strip()
    if cid:
        from house_stock import is_house_consignor_id

        if not re.fullmatch(r"\d{4}", cid):
            raise HTTPException(
                status_code=400, detail="Consignor ID should be 4 digits, like 2047"
            )
        if is_house_consignor_id(cid):
            raise HTTPException(status_code=400, detail="That ID is reserved")
    else:
        cid = await next_consignor_id(db)
    existing = await db.consignors.find_one({"consignor_id": cid}, {"_id": 1})
    if existing:
        raise HTTPException(
            status_code=400, detail=f"Consignor ID {cid} already exists"
        )

    flags = list(body.import_flags or [])
    split_pct = await current_consignor_split_pct(db)
    raw_phones = [p.model_dump() for p in body.phones] if body.phones else []
    phones, primary = normalize_phones(raw_phones, body.phone or "")
    doc = {
        "id": str(uuid.uuid4()),
        "consignor_id": cid,
        "full_name": body.full_name,
        "phone": primary,
        "phones": phones,
        "email": (body.email or "").lower(),
        "address": body.address or "",
        "payout_method": body.payout_method,
        "payout_details": body.payout_details or "",
        "notes": body.notes or "",
        "expiry_action": canon_expiry(body.expiry_action or ""),
        "date_of_drop_off": body.date_of_drop_off or "",
        "import_flags": flags,
        "needs_review": bool(flags),
        "consignor_split_pct": split_pct,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.consignors.insert_one(doc)
    doc.pop("_id", None)
    doc["active_items"] = 0
    doc["total_owed"] = 0.0
    return doc


@router.get("")
async def list_consignors(request: Request, _u: dict = Depends(get_current_user)):
    db = request.app.state.db
    retail = normalize_role(_u.get("role")) == "retail"
    await _refresh_expired(db)
    expired_map = await _expired_counts_map(db)
    live_map = await _live_counts_map(db)
    floor_map = await _floor_counts_map(db)
    balance_map = await _balances_map(db)
    consignors = await db.consignors.find({}, {"_id": 0}).to_list(5000)
    from house_stock import is_house_consignor
    from test_data import is_test_consignor

    consignors = [
        c
        for c in consignors
        if not is_house_consignor(c) and not is_test_consignor(c)
    ]
    for c in consignors:
        cid = c["consignor_id"]
        floor_n = int(floor_map.get(cid, 0))
        c["active_items"] = floor_n
        c["floor_items"] = floor_n
        c["total_owed"] = float(balance_map.get(cid, 0.0))
        c.setdefault("import_flags", [])
        c.setdefault("needs_review", bool(c.get("import_flags")))
        c.setdefault("expiry_action", "")
        c.setdefault("date_of_drop_off", "")
        _apply_derived_review(
            c, expired_map.get(cid, 0), live_map.get(cid, 0)
        )
        present_phones(c)
        if retail:
            _redact_consignor_for_retail(c)
        c["is_house"] = False
    consignors.sort(
        key=lambda c: (
            ((c.get("full_name") or "").strip().split() or [""])[0].lower(),
            (c.get("full_name") or "").strip().lower(),
            c.get("consignor_id") or "",
        )
    )
    return consignors


@router.post("")
async def create_consignor(
    body: ConsignorCreate, request: Request, _u: dict = Depends(get_current_user)
):
    db = request.app.state.db
    raw_date = (body.date_of_drop_off or "").strip()
    if raw_date:
        parsed, ok = _parse_drop_off_date(raw_date)
        if not ok:
            raise HTTPException(
                status_code=400, detail="Enter the drop-off date as MM-DD-YYYY"
            )
        body.date_of_drop_off = parsed
    return await _insert_consignor(db, body)


@router.get("/next-id")
async def preview_next_consignor_id(
    request: Request, _u: dict = Depends(get_current_user)
):
    """Suggested ID for a new consignor. Does not reserve the number."""
    db = request.app.state.db
    return {"consignor_id": await peek_next_consignor_id(db)}


def _missing_parts(c: dict) -> list[str]:
    """What an on-file consignor still lacks: 'name' and/or 'contact'."""
    missing = []
    if _name_needs_review(c.get("full_name") or "") or "missing_name" in (
        c.get("import_flags") or []
    ):
        missing.append("name")
    if not (c.get("email") or "").strip() and not has_phone(c):
        missing.append("contact")
    return missing


@router.get("/id-check")
async def check_consignor_id(
    id: str, request: Request, _u: dict = Depends(get_current_user)
):
    """Whether an ID is free, so the add form can offer to merge into an incomplete record.

    status: free, incomplete (on file, missing name or contact), taken, reserved or invalid.
    """
    from house_stock import is_house_consignor_id

    db = request.app.state.db
    cid = (id or "").strip()
    out = {"consignor_id": cid, "status": "free"}
    if not re.fullmatch(r"\d{4}", cid):
        out["status"] = "invalid"
        return out
    if is_house_consignor_id(cid):
        out["status"] = "reserved"
        out["next_id"] = await peek_next_consignor_id(db)
        return out
    c = await db.consignors.find_one({"consignor_id": cid}, {"_id": 0})
    if not c:
        return out
    missing = _missing_parts(c)
    out.update(
        {
            "status": "incomplete" if missing else "taken",
            "missing": missing,
            "full_name": "" if "name" in missing else (c.get("full_name") or ""),
            "floor_items": await _active_count(db, cid),
            "next_id": await peek_next_consignor_id(db),
        }
    )
    return out


def _phone_digits(n: str) -> str:
    d = re.sub(r"\D", "", n or "")
    return d[1:] if len(d) == 11 and d.startswith("1") else d


@router.post("/{consignor_id}/fill")
async def fill_consignor(
    consignor_id: str,
    body: ConsignorCreate,
    request: Request,
    _u: dict = Depends(get_current_user),
):
    """Merge a new-consignor form into an on-file record that is missing its name or contact.

    Only blanks are filled. A phone number not already on file is added, and new notes
    are appended. Nothing on file is overwritten.
    """
    from house_stock import is_house_consignor

    db = request.app.state.db
    existing = await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=404, detail="Consignor not found")
    if is_house_consignor(existing):
        raise HTTPException(status_code=400, detail="The house account can't be edited")
    missing = _missing_parts(existing)
    if not missing:
        raise HTTPException(
            status_code=409,
            detail=f"Consignor ID {consignor_id} belongs to {existing.get('full_name')}",
        )

    updates: dict = {}
    filled: list[str] = []

    def blank(key: str) -> bool:
        return not str(existing.get(key) or "").strip()

    name = (body.full_name or "").strip()
    if "name" in missing and len(name) >= 2:
        updates["full_name"] = name
        filled.append("name")

    raw_phones = [p.model_dump() for p in body.phones] if body.phones else []
    new_phones, _ = normalize_phones(raw_phones, body.phone or "")
    if new_phones:
        old_rows = list(existing.get("phones") or [])
        if not old_rows and (existing.get("phone") or "").strip():
            old_rows = [{"type": "mobile", "number": existing["phone"]}]
        have = {_phone_digits(r.get("number")) for r in old_rows}
        added = [r for r in new_phones if _phone_digits(r.get("number")) not in have]
        if added:
            phones, primary = normalize_phones(old_rows + added, "")
            updates["phones"] = phones
            updates["phone"] = primary
            filled.append("phone")

    email = (body.email or "").strip().lower()
    if email and blank("email"):
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise HTTPException(status_code=400, detail="Enter a valid email or leave it blank")
        updates["email"] = email
        filled.append("email")

    if (body.address or "").strip() and blank("address"):
        updates["address"] = body.address.strip()
        filled.append("address")

    details = (body.payout_details or "").strip()
    if blank("payout_details") and (details or body.payout_method != "Cash"):
        if body.payout_method != existing.get("payout_method"):
            updates["payout_method"] = body.payout_method
        if details:
            updates["payout_details"] = details
        if "payout_method" in updates or "payout_details" in updates:
            filled.append("payout")

    expiry = canon_expiry(body.expiry_action or "")
    if expiry and blank("expiry_action"):
        updates["expiry_action"] = expiry
        filled.append("expired items")

    raw_date = (body.date_of_drop_off or "").strip()
    if raw_date and blank("date_of_drop_off"):
        parsed, ok = _parse_drop_off_date(raw_date)
        if not ok:
            raise HTTPException(status_code=400, detail="Enter the drop-off date as MM-DD-YYYY")
        updates["date_of_drop_off"] = parsed
        filled.append("drop-off date")

    notes = (body.notes or "").strip()
    old_notes = (existing.get("notes") or "").strip()
    if notes and notes not in old_notes:
        updates["notes"] = f"{old_notes}\n{notes}" if old_notes else notes
        filled.append("notes")

    if updates:
        merged = {**existing, **updates}
        updates["import_flags"] = _profile_flags(
            list(existing.get("import_flags") or []), merged, updates
        )
        updates["needs_review"] = bool(updates["import_flags"])
        await db.consignors.update_one({"consignor_id": consignor_id}, {"$set": updates})

    doc = {**existing, **updates}
    present_phones(doc)
    doc["active_items"] = await _active_count(db, consignor_id)
    doc["total_owed"] = await _balance_for(db, consignor_id)
    doc["filled"] = filled
    if normalize_role(_u.get("role")) == "retail":
        _redact_consignor_for_retail(doc)
    return doc


# Bridgewater, MA — prefer nearby streets while someone is typing.
_ADDRESS_BIAS = "-70.9756,41.9904"


@router.get("/address-suggest")
async def address_suggest(q: str = "", _u: dict = Depends(get_current_user)):
    """Address suggestions as a street address is typed. Empty list if lookup fails."""
    query = (q or "").strip()
    if len(query) < 3:
        return {"suggestions": []}
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            res = await client.get(
                "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest",
                params={
                    "text": query,
                    "f": "json",
                    "countryCode": "USA",
                    "category": "Address",
                    "maxSuggestions": 6,
                    "location": _ADDRESS_BIAS,
                },
                headers={"User-Agent": "ElegantExchange/1.0"},
            )
            res.raise_for_status()
            payload = res.json()
    except Exception:
        return {"suggestions": []}

    seen: list[str] = []
    for row in payload.get("suggestions") or []:
        text = (row.get("text") or "").strip()
        if text.endswith(", USA"):
            text = text[: -len(", USA")].rstrip(" ,")
        if text and text not in seen:
            seen.append(text)
    return {"suggestions": seen}


@router.get("/import/template")
async def import_template(_u: dict = Depends(get_current_user)):
    return Response(
        content=_TEMPLATE_CSV,
        media_type="text/csv",
        headers={
            "Content-Disposition": 'attachment; filename="consignors-import-template.csv"'
        },
    )


@router.post("/import", response_model=ConsignorImportResult)
async def import_consignors(
    request: Request,
    file: UploadFile = File(...),
    _u: dict = Depends(get_current_user),
):
    db = request.app.state.db
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty file")

    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise HTTPException(
            status_code=400, detail="File must be UTF-8 CSV"
        ) from e

    reader = csv.DictReader(io.StringIO(text))
    mapping = _map_headers(reader.fieldnames)
    if "consignor_id" not in mapping and "full_name" not in mapping:
        raise HTTPException(
            status_code=400,
            detail="CSV must include an id and/or name column",
        )

    existing = await db.consignors.find(
        {},
        {
            "_id": 0,
            "consignor_id": 1,
            "full_name": 1,
            "email": 1,
            "phone": 1,
        },
    ).to_list(10000)

    id_index: dict[str, str] = {}
    email_index: dict[str, str] = {}
    name_phone_index: dict[tuple[str, str], str] = {}
    for c in existing:
        id_index[c["consignor_id"]] = c["consignor_id"]
        email = (c.get("email") or "").strip().lower()
        if email:
            email_index[email] = c["consignor_id"]
        name = (c.get("full_name") or "").strip().lower()
        phone = _norm_phone(c.get("phone") or "")
        if name and phone:
            name_phone_index[(name, phone)] = c["consignor_id"]

    created_ids: list[str] = []
    skipped_rows: list[ConsignorImportRowIssue] = []
    errors: list[ConsignorImportRowIssue] = []
    flagged_rows: list[ConsignorImportFlagged] = []

    for i, row in enumerate(reader, start=2):  # row 1 = header
        if not any((v or "").strip() for v in row.values()):
            continue

        raw_id = _cell(row, mapping, "consignor_id")
        cid = _normalize_external_id(raw_id)
        full_name = _cell(row, mapping, "full_name")
        phone = _cell(row, mapping, "phone")
        email = _cell(row, mapping, "email").lower()
        expiry_action = _cell(row, mapping, "expiry_action")
        drop_raw = _cell(row, mapping, "date_of_drop_off")
        notes = _cell(row, mapping, "notes")
        address = _cell(row, mapping, "address")
        balance_raw = _cell(row, mapping, "balance_owed")
        balance_amt, balance_ok = parse_money(balance_raw)
        if balance_raw and not balance_ok:
            errors.append(
                ConsignorImportRowIssue(
                    row=i, reason=f"invalid balance_owed '{balance_raw}'"
                )
            )
            continue

        if not cid and len(full_name) < 2:
            errors.append(
                ConsignorImportRowIssue(
                    row=i, reason="missing id and name"
                )
            )
            continue

        date_of_drop_off, date_ok = _parse_drop_off_date(drop_raw)

        payout_method = _cell(row, mapping, "payout_method")
        payout_details = _cell(row, mapping, "payout_details")
        if not payout_method:
            inferred_method, inferred_details = _infer_payout_from_notes(notes)
            payout_method = inferred_method
            if not payout_details:
                payout_details = inferred_details
        else:
            payout_lookup = {m.lower(): m for m in PAYOUT_METHODS}
            if payout_method.lower() in payout_lookup:
                payout_method = payout_lookup[payout_method.lower()]
            if payout_method not in PAYOUT_METHODS:
                errors.append(
                    ConsignorImportRowIssue(
                        row=i,
                        reason=f"invalid payout_method '{payout_method}'",
                    )
                )
                continue

        if cid and cid in id_index:
            matched_id = id_index[cid]
            if balance_amt and balance_amt > 0:
                await upsert_opening_balance(
                    db,
                    consignor_id=matched_id,
                    amount=balance_amt,
                    notes="Imported opening balance",
                )
            skipped_rows.append(
                ConsignorImportRowIssue(
                    row=i,
                    reason="duplicate id",
                    matched_id=matched_id,
                )
            )
            continue

        if email and email in email_index:
            matched_id = email_index[email]
            if balance_amt and balance_amt > 0:
                await upsert_opening_balance(
                    db,
                    consignor_id=matched_id,
                    amount=balance_amt,
                    notes="Imported opening balance",
                )
            skipped_rows.append(
                ConsignorImportRowIssue(
                    row=i,
                    reason="duplicate email",
                    matched_id=matched_id,
                )
            )
            continue

        display_name = full_name if len(full_name) >= 2 else f"(Name needed · {cid or 'new'})"
        np_key = (display_name.strip().lower(), _norm_phone(phone))
        # Only dedupe name+phone when a real name was provided
        if len(full_name) >= 2 and np_key[1] and np_key in name_phone_index:
            matched_id = name_phone_index[np_key]
            if balance_amt and balance_amt > 0:
                await upsert_opening_balance(
                    db,
                    consignor_id=matched_id,
                    amount=balance_amt,
                    notes="Imported opening balance",
                )
            skipped_rows.append(
                ConsignorImportRowIssue(
                    row=i,
                    reason="duplicate name + phone",
                    matched_id=matched_id,
                )
            )
            continue

        flags = _compute_import_flags(
            full_name=full_name,
            email=email,
            phone=phone,
            date_of_drop_off=drop_raw,
            date_parsed_ok=date_ok,
        )

        body = ConsignorCreate(
            consignor_id=cid or None,
            full_name=display_name,
            phone=phone,
            email=email,
            address=address,
            payout_method=payout_method,  # type: ignore[arg-type]
            payout_details=payout_details,
            notes=notes,
            expiry_action=expiry_action,
            date_of_drop_off=date_of_drop_off,
            import_flags=flags,
        )
        try:
            doc = await _insert_consignor(db, body)
        except HTTPException as e:
            errors.append(
                ConsignorImportRowIssue(row=i, reason=str(e.detail))
            )
            continue

        new_id = doc["consignor_id"]
        created_ids.append(new_id)
        id_index[new_id] = new_id
        if email:
            email_index[email] = new_id
        if len(full_name) >= 2 and np_key[1]:
            name_phone_index[np_key] = new_id
        if balance_amt and balance_amt > 0:
            await upsert_opening_balance(
                db,
                consignor_id=new_id,
                amount=balance_amt,
                notes="Imported opening balance",
            )
        if flags:
            flagged_rows.append(
                ConsignorImportFlagged(
                    row=i, consignor_id=new_id, flags=flags
                )
            )

    return ConsignorImportResult(
        created=len(created_ids),
        skipped=len(skipped_rows),
        flagged=len(flagged_rows),
        errors=errors,
        created_ids=created_ids,
        skipped_rows=skipped_rows,
        flagged_rows=flagged_rows,
    )


@router.get("/{consignor_id}")
async def get_consignor(
    consignor_id: str, request: Request, _u: dict = Depends(get_current_user)
):
    db = request.app.state.db
    await _refresh_expired(db)
    c = await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})
    if not c:
        raise HTTPException(status_code=404, detail="Not found")
    c["active_items"] = await _active_count(db, consignor_id)
    c["floor_items"] = c["active_items"]
    c["total_owed"] = await _balance_for(db, consignor_id)
    c.setdefault("import_flags", [])
    c.setdefault("needs_review", bool(c.get("import_flags")))
    c.setdefault("expiry_action", "")
    c.setdefault("date_of_drop_off", "")
    from house_stock import house_inventory_mongo_match

    expired_n = await db.inventory.count_documents(
        {
            "consignor_id": consignor_id,
            "status": "Expired",
            "$nor": [house_inventory_mongo_match()],
        }
    )
    live_n = await db.inventory.count_documents(
        {"consignor_id": consignor_id, "status": "Active"}
    )
    _apply_derived_review(c, expired_n, live_n)
    present_phones(c)
    c["items"] = await db.inventory.find(
        {"consignor_id": consignor_id}, {"_id": 0}
    ).sort("date_in", -1).to_list(2000)
    c["sales"] = await db.sales.find(
        {"consignor_id": consignor_id}, {"_id": 0}
    ).sort("sale_date", -1).to_list(2000)
    c["payouts"] = await db.payouts.find(
        {"consignor_id": consignor_id}, {"_id": 0}
    ).sort("date_paid", -1).to_list(1000)
    if normalize_role(_u.get("role")) == "retail":
        _redact_consignor_for_retail(c)
    return c


_LINKED_COLLECTIONS = ("inventory", "sales", "payouts", "drop_offs")


def _name_needs_review(name: str) -> bool:
    n = (name or "").strip()
    if len(n) < 2:
        return True
    return bool(
        re.match(r"^\(name needed\b|^unassigned\b|^consignor\s+\d+", n, re.I)
    )


def _profile_flags(existing_flags: list, merged: dict, updates: dict) -> list[str]:
    flags = [f for f in existing_flags if f != "missing_contact"]
    if "full_name" in updates:
        flags = [f for f in flags if f != "missing_name"]
        if _name_needs_review(merged.get("full_name") or ""):
            flags.append("missing_name")
    email = (merged.get("email") or "").strip()
    if not email and not has_phone(merged):
        flags.append("missing_contact")
    if "date_of_drop_off" in updates:
        flags = [
            f
            for f in flags
            if f not in ("missing_drop_off_date", "unparsed_drop_off_date")
        ]
        date_s = (merged.get("date_of_drop_off") or "").strip()
        if not date_s:
            flags.append("missing_drop_off_date")
        elif not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_s):
            flags.append("unparsed_drop_off_date")
    if "import_flags" in updates:
        supplied = [f for f in (updates["import_flags"] or []) if f != "missing_contact"]
        if not email and not has_phone(merged):
            supplied.append("missing_contact")
        flags = supplied
    return flags


@router.patch("/{consignor_id}")
async def update_consignor(
    consignor_id: str,
    body: ConsignorUpdate,
    request: Request,
    _u: dict = Depends(require_roles("admin")),
):
    db = request.app.state.db
    updates = {k: v for k, v in body.model_dump().items() if v is not None}
    if not updates:
        return {"ok": True, "consignor_id": consignor_id}

    existing = await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=404, detail="Not found")

    from house_stock import is_house_consignor, is_house_consignor_id

    if is_house_consignor(existing):
        raise HTTPException(status_code=400, detail="The house account can't be edited")

    for key in ("full_name", "phone", "address", "payout_details", "notes", "expiry_action", "date_of_drop_off"):
        if key in updates and isinstance(updates[key], str):
            updates[key] = updates[key].strip()
    if "phones" in updates or "phone" in updates:
        if "phones" in updates:
            raw_phones = updates.get("phones") or []
            phones, primary = normalize_phones(raw_phones, "")
        else:
            existing_phones = list(existing.get("phones") or [])
            typed = updates.get("phone") or ""
            if existing_phones:
                merged_rows = [{**existing_phones[0], "number": typed}, *existing_phones[1:]]
            else:
                merged_rows = [{"type": "mobile", "number": typed}]
            phones, primary = normalize_phones(merged_rows, "")
        updates["phones"] = phones
        updates["phone"] = primary
    if "expiry_action" in updates:
        updates["expiry_action"] = canon_expiry(updates["expiry_action"])
    if "date_of_drop_off" in updates:
        raw_date = updates["date_of_drop_off"]
        if raw_date:
            parsed, ok = _parse_drop_off_date(raw_date)
            if not ok:
                raise HTTPException(
                    status_code=400, detail="Enter the drop-off date as MM-DD-YYYY"
                )
            updates["date_of_drop_off"] = parsed
    if "email" in updates and isinstance(updates["email"], str):
        updates["email"] = updates["email"].strip().lower()
    if "full_name" in updates and len(updates["full_name"]) < 2:
        raise HTTPException(status_code=400, detail="Enter a full name")
    if "email" in updates and updates["email"]:
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", updates["email"]):
            raise HTTPException(status_code=400, detail="Enter a valid email or leave it blank")
    if "payout_method" in updates and updates["payout_method"] not in PAYOUT_METHODS:
        raise HTTPException(status_code=400, detail="Choose a payout method")

    new_id = consignor_id
    if "consignor_id" in updates:
        new_id = (updates["consignor_id"] or "").strip()
        if not re.fullmatch(r"\d{4}", new_id):
            raise HTTPException(
                status_code=400, detail="Consignor ID should be 4 digits, like 2047"
            )
        if is_house_consignor_id(new_id):
            raise HTTPException(status_code=400, detail="That ID is reserved")
        if new_id != consignor_id:
            taken = await db.consignors.find_one({"consignor_id": new_id}, {"_id": 1})
            if taken:
                raise HTTPException(
                    status_code=400, detail=f"Consignor ID {new_id} is already in use"
                )
            for name in _LINKED_COLLECTIONS:
                await db[name].update_many(
                    {"consignor_id": consignor_id},
                    {"$set": {"consignor_id": new_id}},
                )
        else:
            updates.pop("consignor_id", None)

    merged = {**existing, **updates, "consignor_id": new_id}
    updates["import_flags"] = _profile_flags(
        list(existing.get("import_flags") or []), merged, updates
    )
    updates["needs_review"] = bool(updates["import_flags"])
    if new_id != consignor_id:
        updates["consignor_id"] = new_id

    await db.consignors.update_one({"consignor_id": consignor_id}, {"$set": updates})
    return {"ok": True, "consignor_id": new_id}


@router.delete("/{consignor_id}")
async def delete_consignor(
    consignor_id: str,
    request: Request,
    _u: dict = Depends(require_roles("admin")),
):
    db = request.app.state.db
    existing = await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=404, detail="Not found")
    from house_stock import is_house_consignor

    if is_house_consignor(existing):
        raise HTTPException(status_code=400, detail="The house account can't be deleted")

    blockers: list[str] = []
    inventory_n = await db.inventory.count_documents({"consignor_id": consignor_id})
    sales_n = await db.sales.count_documents({"consignor_id": consignor_id})
    payouts_n = await db.payouts.count_documents({"consignor_id": consignor_id})
    if inventory_n:
        blockers.append(f"{inventory_n} item{'s' if inventory_n != 1 else ''}")
    if sales_n:
        blockers.append(f"{sales_n} sale{'s' if sales_n != 1 else ''}")
    if payouts_n:
        blockers.append(f"{payouts_n} payout{'s' if payouts_n != 1 else ''}")
    if blockers:
        raise HTTPException(
            status_code=400,
            detail=f"Can't delete this consignor while they still have {' and '.join(blockers)}",
        )

    await db.drop_offs.delete_many({"consignor_id": consignor_id})
    await db.consignors.delete_one({"consignor_id": consignor_id})
    return {"ok": True}


@router.post("/{consignor_id}/agreement")
async def save_agreement(
    consignor_id: str,
    body: dict,
    request: Request,
    _u: dict = Depends(get_current_user),
):
    """Store the signed agreement (signature data URL + timestamp + agreement text snapshot)."""
    db = request.app.state.db
    c = await db.consignors.find_one({"consignor_id": consignor_id})
    if not c:
        raise HTTPException(status_code=404, detail="Consignor not found")
    sig = body.get("signature_data_url")
    if not sig or not sig.startswith("data:image/"):
        raise HTTPException(status_code=400, detail="Missing or invalid signature")
    doc = {
        "signature_data_url": sig,
        "agreement_text": body.get("agreement_text", ""),
        "signed_name": body.get("signed_name", c["full_name"]),
        "signed_at": datetime.now(timezone.utc).isoformat(),
        "signed_by_staff": _u.get("email", ""),
    }
    await db.consignors.update_one(
        {"consignor_id": consignor_id}, {"$set": {"agreement": doc}}
    )
    return {"ok": True, "agreement": doc}


@router.get("/{consignor_id}/agreement.pdf")
async def download_agreement_pdf(
    consignor_id: str, request: Request, _u: dict = Depends(get_current_user)
):
    from agreement_pdf import render_agreement_pdf

    db = request.app.state.db
    c = await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})
    if not c:
        raise HTTPException(status_code=404, detail="Consignor not found")
    if not c.get("agreement"):
        raise HTTPException(status_code=404, detail="No signed agreement on file")
    pdf_bytes = render_agreement_pdf(c)
    filename = f"{consignor_id}-consignment-agreement.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"'
        },
    )
