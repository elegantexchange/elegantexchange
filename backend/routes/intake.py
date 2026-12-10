"""Floor intake: PIN sign-in, items waiting for review, admin approve.

A PIN belongs to a team member (linked to their account) or to an intern, who
has no account and goes by first name. Signing in with it gets a short-lived token of its own type, which
every other endpoint refuses (see ``get_current_user``). With it, the only thing
possible is adding an item to ``intake_items``; nothing can be read back.
Nothing reaches inventory until an admin approves it.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Optional

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from auth import (
    JWT_ALGORITHM,
    decode_token,
    get_jwt_secret,
    hash_password,
    require_roles,
    verify_password,
)
from boutique_settings import shop_today
from categorize import CATEGORIES
from duplicates import DUPLICATE_FLAG
from house_stock import HOUSE_CONSIGNOR_ID, HOUSE_DISPLAY_NAME, is_house_consignor, is_house_consignor_id
from models import InventoryItemCreate
from routes.inventory import CONDITIONS, insert_inventory_item

router = APIRouter(prefix="/api/intake", tags=["intake"])
admin_only = require_roles("admin")

TOKEN_TYPE = "intake"
TOKEN_HOURS = 2
IP_TRIES, IP_WINDOW = 8, timedelta(minutes=15)
ALL_TRIES, ALL_WINDOW = 30, timedelta(hours=1)
DAILY_ITEM_CAP = 300
CONSIGNMENT_DAYS = 60
SHIFT_OVER = "Your shift has ended. Enter your PIN again."


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------

class PinLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pin: str = Field(pattern=r"^[0-9]{6}$")


def _check_pin(pin: str) -> str:
    steps = {int(b) - int(a) for a, b in zip(pin, pin[1:])}
    if len(steps) == 1 and steps <= {-1, 0, 1}:
        raise ValueError("Pick a PIN that is harder to guess than a run or a repeat")
    return pin


class PinCreate(BaseModel):
    """Either a team member's account (user_id) or an intern's first name."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(default="", max_length=40)
    user_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    pin: str = Field(pattern=r"^[0-9]{6}$")
    expires_on: Optional[date] = None

    _pin = field_validator("pin")(_check_pin)


class PinUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Optional[str] = Field(default=None, min_length=1, max_length=40)
    pin: Optional[str] = Field(default=None, pattern=r"^[0-9]{6}$")
    active: Optional[bool] = None
    expires_on: Optional[date] = None

    @field_validator("pin")
    @classmethod
    def _pin(cls, value):
        return value if value is None else _check_pin(value)


class IntakeFields(BaseModel):
    """What a handwritten tag and the piece in hand can tell us."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    consignor_id: str = Field(pattern=r"^[0-9]{4}$")
    tag_date: date
    rack: str = Field(default="", max_length=20)
    category: str
    style: str = Field(default="", max_length=40)
    color: str = Field(min_length=1, max_length=30)
    pattern: str = Field(min_length=1, max_length=30)
    size: str = Field(min_length=1, max_length=20)
    brand: str = Field(default="", max_length=60)
    condition: str = ""
    price: float = Field(gt=0, le=100000, allow_inf_nan=False)
    notes: str = Field(default="", max_length=300)

    @field_validator("rack", "style", "color", "pattern", "size", "brand", "notes")
    @classmethod
    def _one_line(cls, value: str) -> str:
        return " ".join(re.sub(r"[\x00-\x1f\x7f<>]", " ", value).split())

    @field_validator("category")
    @classmethod
    def _category(cls, value: str) -> str:
        if value not in CATEGORIES:
            raise ValueError("Pick an item type")
        return value

    @field_validator("condition")
    @classmethod
    def _condition(cls, value: str) -> str:
        if value and value not in CONDITIONS:
            raise ValueError("Pick a condition from the list")
        return value

    @field_validator("tag_date")
    @classmethod
    def _tag_date(cls, value: date) -> date:
        today = shop_today()
        if value > today:
            raise ValueError("The tag date can't be in the future")
        if value < today - timedelta(days=730):
            raise ValueError("Check the year on the tag date")
        return value

    @field_validator("price")
    @classmethod
    def _price(cls, value: float) -> float:
        return round(value, 2)


class IntakeCreate(IntakeFields):
    client_ref: str = Field(pattern=r"^[A-Za-z0-9-]{8,64}$")


FIELD_NAMES = tuple(IntakeFields.model_fields)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def pin_usable(record: dict | None, today: date | None = None) -> bool:
    if not record or not record.get("active"):
        return False
    last_day = record.get("expires_on")
    return not last_day or last_day >= (today or shop_today()).isoformat()


async def _still_on_team(db, record: dict) -> bool:
    """Removing someone from the team ends their PIN too."""
    uid = record.get("user_id")
    return not uid or bool(await db.users.find_one({"id": uid}))


def _client_ip(request: Request) -> str:
    """The address the hosting proxy saw. Spoofing it still hits the overall cap."""
    real = (request.headers.get("x-real-ip") or "").strip()
    if real:
        return real
    forwarded = (request.headers.get("x-forwarded-for") or "").split(",")[-1].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"


def _intern_token(record: dict) -> str:
    payload = {
        "sub": record["id"],
        "ver": record.get("version", 1),
        "type": TOKEN_TYPE,
        "exp": _now() + timedelta(hours=TOKEN_HOURS),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm=JWT_ALGORITHM)


async def require_intern(request: Request) -> dict:
    """Header token only, re-checked against the PIN record on every request."""
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail=SHIFT_OVER)
    try:
        payload = decode_token(header[7:])
    except HTTPException:
        raise HTTPException(status_code=401, detail=SHIFT_OVER)
    if payload.get("type") != TOKEN_TYPE:
        raise HTTPException(status_code=401, detail=SHIFT_OVER)
    record = await request.app.state.db.intake_pins.find_one({"id": payload.get("sub")})
    db = request.app.state.db
    if (
        not pin_usable(record)
        or record.get("version", 1) != payload.get("ver")
        or not await _still_on_team(db, record)
    ):
        raise HTTPException(status_code=401, detail=SHIFT_OVER)
    return record


_NOUN_AFTER = {
    "Dresses": ({"Mini", "Midi", "Maxi", "Cocktail"}, "dress"),
    "Handbags": ({"Shoulder", "Crossbody"}, "bag"),
    "Tops": ({"Long sleeve"}, "top"),
    "Accessories": ({"Hair"}, "accessory"),
}
_SINGULAR = {
    "Dresses": "dress", "Tops": "top", "Sweaters": "sweater", "Bottoms": "bottoms",
    "Denim": "denim", "Outerwear": "outerwear", "Handbags": "handbag", "Shoes": "shoes",
    "Accessories": "accessory", "Jewelry": "jewelry", "Other": "item",
}


def describe(entry: dict) -> str:
    """The line printed on the tag, e.g. "Black plaid J.Crew blazer"."""
    category = entry.get("category") or "Other"
    style = (entry.get("style") or "").strip()
    if not style or style == "Other":
        noun = _SINGULAR.get(category, "item")
    else:
        styles, tail = _NOUN_AFTER.get(category, (set(), ""))
        noun = f"{style.lower()} {tail}" if style in styles else style.lower()
    pattern = entry.get("pattern") or ""
    words = [
        entry.get("color") or "",
        "" if pattern in ("Solid", "Other") else pattern.lower(),
        entry.get("brand") or "",
        noun,
    ]
    text = " ".join(w for w in words if w and w != "Other")
    return text[:1].upper() + text[1:]


def _is_house(consignor_id: str, consignor: dict | None) -> bool:
    return is_house_consignor_id(consignor_id) or is_house_consignor(consignor)


async def _find_consignor(db, consignor_id: str) -> dict | None:
    if is_house_consignor_id(consignor_id):
        return {"consignor_id": HOUSE_CONSIGNOR_ID, "full_name": HOUSE_DISPLAY_NAME, "is_house": True}
    return await db.consignors.find_one({"consignor_id": consignor_id}, {"_id": 0})


def _looks_same(entry: dict, other: dict) -> bool:
    if other.get("category") != entry["category"]:
        return False
    if round(float(other.get("asking_price") or other.get("price") or 0), 2) != entry["price"]:
        return False
    for field in ("color", "size"):
        a, b = (entry.get(field) or "").lower(), (other.get(field) or "").lower()
        if a and b and a != b:
            return False
    return True


async def _already_in_stock(db, entry: dict, house: bool) -> dict | None:
    cid = entry["consignor_id"]
    stock = await db.inventory.find(
        {
            "consignor_id": {"$in": [cid, HOUSE_CONSIGNOR_ID]} if house else cid,
            "status": {"$in": ["Active", "Expired"]},
            "intake_id": {"$ne": entry["id"]},
        },
        {"_id": 0, "media": 0},
    ).to_list(2000)
    return next((i for i in stock if _looks_same(entry, i)), None)


async def _mark_duplicates(db, new: dict, old: dict) -> None:
    """Keep both pieces and mark each, so an admin can decide which to delete."""
    for item, other in ((new, old), (old, new)):
        flags = [f for f in item.get("import_flags") or [] if f != DUPLICATE_FLAG]
        await db.inventory.update_one(
            {"item_id": item["item_id"]},
            {"$set": {
                "import_flags": [*flags, DUPLICATE_FLAG],
                "needs_review": True,
                "duplicate_of": other["item_id"],
            }},
        )


async def _review_view(db, entry: dict, waiting: list[dict]) -> dict:
    cid = entry["consignor_id"]
    consignor = await _find_consignor(db, cid)
    house = _is_house(cid, consignor)
    flags = []
    if not consignor:
        flags.append("no_consignor")
    age = (shop_today() - date.fromisoformat(entry["tag_date"])).days
    if not house and age >= CONSIGNMENT_DAYS:
        flags.append("over_60_days")
    match = await _already_in_stock(db, entry, house)
    if match:
        flags.append("possible_duplicate")
    elif any(o["id"] != entry["id"] and o["consignor_id"] == cid and _looks_same(entry, o) for o in waiting):
        flags.append("entered_twice")
    view = {k: entry.get(k) for k in ("id", "added_by", "created_at", *FIELD_NAMES)}
    view.update(
        description=describe(entry),
        consignor=None
        if not consignor
        else {
            "name": consignor.get("full_name") or "",
            "email": consignor.get("email") or "",
            "consignor_id": consignor.get("consignor_id"),
        },
        flags=flags,
        duplicate_of=(match or {}).get("item_id"),
    )
    return view


def _open_claim() -> dict:
    """Waiting, or left half-approved by a request that died a while ago."""
    stale = (_now() - timedelta(minutes=2)).isoformat()
    return {"$or": [{"status": "pending"}, {"status": "approving", "claimed_at": {"$lt": stale}}]}


async def ensure_indexes(db) -> None:
    await db.intake_pins.create_index("id", unique=True)
    await db.intake_items.create_index("id", unique=True)
    await db.intake_items.create_index([("pin_id", 1), ("client_ref", 1)], unique=True)
    await db.intake_items.create_index([("status", 1), ("created_at", 1)])
    await db.intake_attempts.create_index("at", expireAfterSeconds=int(ALL_WINDOW.total_seconds()))
    await db.inventory.create_index("intake_id", sparse=True)


# ---------------------------------------------------------------------------
# Intern endpoints
# ---------------------------------------------------------------------------

@router.post("/login")
async def intern_login(body: PinLogin, request: Request):
    db = request.app.state.db
    now = _now()
    ip = _client_ip(request)
    # Record the try first, so parallel requests can't slip past the count.
    attempt = {"id": str(uuid.uuid4()), "ip": ip, "at": now}
    await db.intake_attempts.insert_one(dict(attempt))
    from_here = await db.intake_attempts.count_documents({"ip": ip, "at": {"$gt": now - IP_WINDOW}})
    overall = await db.intake_attempts.count_documents({"at": {"$gt": now - ALL_WINDOW}})
    if from_here > IP_TRIES or overall > ALL_TRIES:
        await db.intake_attempts.delete_one({"id": attempt["id"]})
        raise HTTPException(status_code=429, detail="Too many tries. Wait a bit, or ask an admin.")
    for record in await db.intake_pins.find({"active": True}).to_list(200):
        if (
            verify_password(body.pin, record["pin_hash"])
            and pin_usable(record)
            and await _still_on_team(db, record)
        ):
            await db.intake_attempts.delete_one({"id": attempt["id"]})
            return {"token": _intern_token(record)}
    raise HTTPException(status_code=401, detail="That PIN didn't work")


@router.post("/items")
async def add_item(body: IntakeCreate, request: Request, intern: dict = Depends(require_intern)):
    """Save for review. Answers with nothing but "ok": interns never read data back."""
    db = request.app.state.db
    since = (_now() - timedelta(days=1)).isoformat()
    if await db.intake_items.count_documents({"pin_id": intern["id"], "created_at": {"$gt": since}}) >= DAILY_ITEM_CAP:
        raise HTTPException(status_code=429, detail="Daily limit reached. Ask an admin.")
    doc = body.model_dump(mode="json")
    doc.update(
        id=str(uuid.uuid4()),
        status="pending",
        pin_id=intern["id"],
        added_by=intern["name"],
        created_at=_now().isoformat(),
    )
    try:
        await db.intake_items.insert_one(doc)
    except DuplicateKeyError:
        pass  # a retry of a save that already landed
    return {"ok": True}


# ---------------------------------------------------------------------------
# Admin: review
# ---------------------------------------------------------------------------

@router.get("/review/count")
async def count_waiting(request: Request, _u: dict = Depends(admin_only)):
    """For the "items to approve" line on Inventory."""
    return {"waiting": await request.app.state.db.intake_items.count_documents(_open_claim())}


@router.get("/review")
async def list_waiting(request: Request, _u: dict = Depends(admin_only)):
    db = request.app.state.db
    waiting = await db.intake_items.find(_open_claim(), {"_id": 0}).sort("created_at", 1).to_list(500)
    return [await _review_view(db, entry, waiting) for entry in waiting]


@router.patch("/review/{entry_id}")
async def edit_waiting(entry_id: str, changes: dict, request: Request, _u: dict = Depends(admin_only)):
    db = request.app.state.db
    entry = await db.intake_items.find_one({"id": entry_id, "status": "pending"}, {"_id": 0})
    if not entry:
        raise HTTPException(status_code=404, detail="That item is no longer waiting")
    merged = {k: entry.get(k) for k in FIELD_NAMES}
    merged.update(changes)
    try:
        clean = IntakeFields.model_validate(merged).model_dump(mode="json")
    except ValidationError as e:
        first = e.errors()[0]
        raise HTTPException(status_code=400, detail=f"{first['loc'][0]}: {first['msg']}")
    await db.intake_items.update_one({"id": entry_id, "status": "pending"}, {"$set": clean})
    entry.update(clean)
    return await _review_view(db, entry, [])


@router.post("/review/{entry_id}/approve")
async def approve(entry_id: str, request: Request, user: dict = Depends(admin_only)):
    db = request.app.state.db
    entry = await db.intake_items.find_one_and_update(
        {"id": entry_id, **_open_claim()},
        {"$set": {"status": "approving", "claimed_at": _now().isoformat()}},
        return_document=ReturnDocument.AFTER,
    )
    if not entry:
        raise HTTPException(status_code=409, detail="Someone already handled that item")
    try:
        item = await db.inventory.find_one({"intake_id": entry_id}, {"_id": 0})
        if not item:
            match = await _already_in_stock(db, entry, is_house_consignor_id(entry["consignor_id"]))
            item = await _add_to_inventory(db, entry, user)
            if match:
                await _mark_duplicates(db, item, match)
    except Exception:
        await db.intake_items.update_one({"id": entry_id}, {"$set": {"status": "pending"}})
        raise
    await db.intake_items.update_one(
        {"id": entry_id},
        {"$set": {
            "status": "approved",
            "item_id": item["item_id"],
            "reviewed_at": _now().isoformat(),
            "reviewed_by": user.get("email") or "",
        }},
    )
    return {"ok": True, "item_id": item["item_id"]}


async def _add_to_inventory(db, entry: dict, user: dict) -> dict:
    cid = entry["consignor_id"]
    house = is_house_consignor_id(cid)
    if not house and not await db.consignors.find_one({"consignor_id": cid}):
        raise HTTPException(status_code=400, detail="No consignor has this ID. Edit it first.")
    body = InventoryItemCreate(
        consignor_id="" if house else cid,
        is_house=house,
        description=describe(entry),
        category=entry["category"],
        size=entry["size"],
        condition=entry.get("condition") or "",
        asking_price=entry["price"],
        date_in=entry["tag_date"],
        rack=entry.get("rack") or "",
        color=entry["color"],
    )
    return await insert_inventory_item(
        db,
        body,
        operator_name=entry.get("added_by") or "",
        created_by=user.get("email") or "",
        extra={
            "intake_id": entry["id"],
            "brand": entry.get("brand") or "",
            "style": entry.get("style") or "",
            "pattern": entry.get("pattern") or "",
            "intake_notes": entry.get("notes") or "",
        },
    )


@router.post("/review/{entry_id}/reject")
async def reject(entry_id: str, request: Request, user: dict = Depends(admin_only)):
    db = request.app.state.db
    done = await db.intake_items.update_one(
        {"id": entry_id, "status": "pending"},
        {"$set": {"status": "rejected", "reviewed_at": _now().isoformat(), "reviewed_by": user.get("email") or ""}},
    )
    if not done.modified_count:
        raise HTTPException(status_code=409, detail="Someone already handled that item")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Admin: PINs
# ---------------------------------------------------------------------------

def _public_pin(record: dict, on_team: bool = True) -> dict:
    return {
        "id": record["id"],
        "name": record["name"],
        "user_id": record.get("user_id"),
        "on_team": on_team,
        "active": bool(record.get("active")),
        "expires_on": record.get("expires_on"),
        "usable": on_team and pin_usable(record),
    }


async def _pin_taken(db, pin: str, but_not: str = "") -> bool:
    records = await db.intake_pins.find({}).to_list(200)
    return any(r["id"] != but_not and verify_password(pin, r["pin_hash"]) for r in records)


@router.get("/pins")
async def list_pins(request: Request, _u: dict = Depends(admin_only)):
    db = request.app.state.db
    records = await db.intake_pins.find({}).sort("name", 1).to_list(200)
    return [_public_pin(r, await _still_on_team(db, r)) for r in records]


@router.post("/pins")
async def create_pin(body: PinCreate, request: Request, _u: dict = Depends(admin_only)):
    db = request.app.state.db
    name = body.name
    if body.user_id:
        user = await db.users.find_one({"id": body.user_id})
        if not user:
            raise HTTPException(status_code=404, detail="That team member wasn't found")
        if await db.intake_pins.find_one({"user_id": body.user_id}):
            raise HTTPException(status_code=400, detail="They already have a PIN")
        words = (user.get("name") or user.get("email") or "").split()
        name = words[0][:40] if words else "Team"
    if not name:
        raise HTTPException(status_code=400, detail="Add a first name")
    if await _pin_taken(db, body.pin):
        raise HTTPException(status_code=400, detail="Pick a different PIN")
    record = {
        "id": str(uuid.uuid4()),
        "name": name,
        "user_id": body.user_id,
        "pin_hash": hash_password(body.pin),
        "active": True,
        "expires_on": body.expires_on.isoformat() if body.expires_on else None,
        "version": 1,
        "created_at": _now().isoformat(),
    }
    await db.intake_pins.insert_one(dict(record))
    await db.intake_attempts.delete_many({})
    return _public_pin(record)


@router.patch("/pins/{pin_id}")
async def update_pin(pin_id: str, body: PinUpdate, request: Request, _u: dict = Depends(admin_only)):
    db = request.app.state.db
    record = await db.intake_pins.find_one({"id": pin_id})
    if not record:
        raise HTTPException(status_code=404, detail="PIN not found")
    sent = body.model_fields_set
    changes: dict = {}
    if body.name:
        changes["name"] = body.name
    if body.active is not None:
        changes["active"] = body.active
    if "expires_on" in sent:
        changes["expires_on"] = body.expires_on.isoformat() if body.expires_on else None
    if body.pin:
        if await _pin_taken(db, body.pin, but_not=pin_id):
            raise HTTPException(status_code=400, detail="Pick a different PIN")
        changes["pin_hash"] = hash_password(body.pin)
    if set(changes) - {"name"}:
        # Signs out any phone still holding a token for this PIN.
        changes["version"] = record.get("version", 1) + 1
        await db.intake_attempts.delete_many({})
    if changes:
        await db.intake_pins.update_one({"id": pin_id}, {"$set": changes})
        record.update(changes)
    return _public_pin(record)
