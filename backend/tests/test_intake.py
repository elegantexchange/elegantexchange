"""Intern intake: what a PIN can and cannot do, and how items reach inventory."""
from datetime import timedelta

import pytest

pytest.importorskip("mongomock_motor", reason="pip install mongomock-motor to run these")

from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from auth import create_access_token
from boutique_settings import shop_today
from routes import intake
from routes.inventory import router as inventory_router


@pytest.fixture
def shop(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", "test-secret-test-secret-test-secret")
    db = AsyncMongoMockClient()["shop"]
    app = FastAPI()
    app.state.db = db
    app.include_router(intake.router)
    app.include_router(inventory_router)
    with TestClient(app) as client:
        run = client.portal.call
        run(intake.ensure_indexes, db)
        for uid, role in (("a1", "admin"), ("m1", "manager"), ("r1", "retail")):
            run(db.users.insert_one, {"id": uid, "email": f"{role}@example.com", "role": role})
        run(db.consignors.insert_one, {"consignor_id": "2001", "full_name": "Test Person", "email": "t@example.com"})
        yield Shop(client, db, run)


class Shop:
    def __init__(self, client, db, run):
        self.client, self.db, self.run = client, db, run

    def staff(self, uid="a1", role="admin"):
        return {"Authorization": f"Bearer {create_access_token(uid, role + '@example.com', role)}"}

    def make_pin(self, pin="482915", name="Intern 1", **extra):
        res = self.client.post("/api/intake/pins", json={"name": name, "pin": pin, **extra}, headers=self.staff())
        assert res.status_code == 200, res.text
        return res.json()["id"]

    def sign_in(self, pin="482915"):
        return self.client.post("/api/intake/login", json={"pin": pin})

    def intern(self, pin="482915"):
        return {"Authorization": f"Bearer {self.sign_in(pin).json()['token']}"}

    def save(self, headers, **changes):
        return self.client.post("/api/intake/items", json=entry(**changes), headers=headers)

    def waiting(self):
        return self.client.get("/api/intake/review", headers=self.staff()).json()

    def stock(self):
        return self.run(lambda: self.db.inventory.find({}, {"_id": 0}).to_list(100))


_refs = iter(range(10_000))


def entry(**changes):
    base = dict(
        client_ref=f"ref-{next(_refs):08d}",
        consignor_id="2001",
        tag_date=(shop_today() - timedelta(days=5)).isoformat(),
        rack="3",
        category="Outerwear",
        style="Blazer",
        color="Black",
        pattern="Plaid",
        size="M",
        brand="J.Crew",
        condition="Very Good",
        price=48,
        notes="",
    )
    base.update(changes)
    return base


def test_pin_is_stored_hashed_and_never_returned(shop):
    shop.make_pin()
    record = shop.run(shop.db.intake_pins.find_one, {})
    assert "482915" not in str(record)
    listed = shop.client.get("/api/intake/pins", headers=shop.staff()).json()
    assert "pin_hash" not in listed[0] and "pin" not in listed[0]


@pytest.mark.parametrize("weak", ["111111", "123456", "654321", "12345", "abcdef"])
def test_weak_pins_are_refused(shop, weak):
    res = shop.client.post("/api/intake/pins", json={"name": "x", "pin": weak}, headers=shop.staff())
    assert res.status_code == 422


def test_two_people_cannot_share_a_pin(shop):
    shop.make_pin()
    res = shop.client.post("/api/intake/pins", json={"name": "y", "pin": "482915"}, headers=shop.staff())
    assert res.status_code == 400


def test_intern_token_opens_nothing_but_adding(shop):
    shop.make_pin()
    intern = shop.intern()
    assert shop.save(intern).json() == {"ok": True}
    assert shop.client.get("/api/inventory", headers=intern).status_code == 401
    assert shop.client.get("/api/intake/review", headers=intern).status_code == 401
    assert shop.client.get("/api/intake/pins", headers=intern).status_code == 401
    token = intern["Authorization"].split()[1]
    assert shop.client.get(f"/api/inventory?token={token}").status_code == 401
    assert shop.client.get("/api/intake/items", headers=intern).status_code == 405
    assert shop.stock() == []


def test_staff_token_cannot_use_the_intern_door(shop):
    assert shop.save(shop.staff()).status_code == 401


@pytest.mark.parametrize("uid, role", [("m1", "manager"), ("r1", "retail")])
def test_only_admin_reviews_or_manages_pins(shop, uid, role):
    who = shop.staff(uid, role)
    assert shop.client.get("/api/intake/review", headers=who).status_code == 403
    assert shop.client.get("/api/intake/pins", headers=who).status_code == 403
    assert shop.client.post("/api/intake/review/x/approve", headers=who).status_code == 403


def test_switching_a_pin_off_signs_the_phone_out(shop):
    pin_id = shop.make_pin()
    intern = shop.intern()
    shop.client.patch(f"/api/intake/pins/{pin_id}", json={"active": False}, headers=shop.staff())
    assert shop.save(intern).status_code == 401
    assert shop.sign_in().status_code == 401


def test_wrong_guesses_lock_sign_in_even_for_the_right_pin(shop):
    shop.make_pin()
    for _ in range(intake.IP_TRIES):
        assert shop.sign_in("999000").status_code == 401
    assert shop.sign_in().status_code == 429


def test_faking_the_address_still_hits_the_overall_limit(shop):
    shop.make_pin()
    codes = [
        shop.client.post("/api/intake/login", json={"pin": "999000"}, headers={"x-real-ip": f"10.0.0.{n}"}).status_code
        for n in range(intake.ALL_TRIES + 1)
    ]
    assert codes[-1] == 429


def test_good_sign_ins_do_not_count_toward_the_lock(shop):
    shop.make_pin()
    for _ in range(intake.IP_TRIES + 3):
        assert shop.sign_in().status_code == 200


@pytest.mark.parametrize(
    "bad",
    [
        {"consignor_id": "20"},
        {"category": "Cars"},
        {"price": 0},
        {"price": -4},
        {"tag_date": (shop_today() + timedelta(days=1)).isoformat()},
        {"color": ""},
        {"size": ""},
        {"notes": "x" * 400},
        {"status": "approved"},
    ],
)
def test_bad_or_extra_fields_are_refused(shop, bad):
    shop.make_pin()
    assert shop.save(shop.intern(), **bad).status_code == 422


def test_a_retried_save_is_kept_once(shop):
    shop.make_pin()
    intern = shop.intern()
    for _ in range(2):
        assert shop.save(intern, client_ref="same-ref-123").status_code == 200
    assert len(shop.waiting()) == 1


def test_review_shows_the_consignor_and_approval_adds_one_item(shop):
    shop.make_pin()
    shop.save(shop.intern())
    [row] = shop.waiting()
    assert row["consignor"]["name"] == "Test Person"
    assert row["description"] == "Black plaid J.Crew blazer"
    assert row["added_by"] == "Intern 1" and row["flags"] == []
    url = f"/api/intake/review/{row['id']}/approve"
    assert shop.client.post(url, headers=shop.staff()).json()["item_id"] == "2001-01"
    assert shop.client.post(url, headers=shop.staff()).status_code == 409
    [item] = shop.stock()
    assert item["asking_price"] == 48 and item["brand"] == "J.Crew"
    assert item["operator_name"] == "Intern 1" and item["status"] == "Active"
    assert shop.waiting() == []


def test_unknown_id_waits_until_an_admin_fixes_it(shop):
    shop.make_pin()
    shop.save(shop.intern(), consignor_id="2777")
    [row] = shop.waiting()
    assert row["consignor"] is None and "no_consignor" in row["flags"]
    url = f"/api/intake/review/{row['id']}"
    assert shop.client.post(url + "/approve", headers=shop.staff()).status_code == 400
    assert shop.stock() == [] and len(shop.waiting()) == 1
    fixed = shop.client.patch(url, json={"consignor_id": "2001"}, headers=shop.staff()).json()
    assert fixed["flags"] == []
    assert shop.client.post(url + "/approve", headers=shop.staff()).status_code == 200


def test_flags_for_old_and_repeated_pieces(shop):
    shop.make_pin()
    intern = shop.intern()
    old = (shop_today() - timedelta(days=90)).isoformat()
    shop.save(intern, tag_date=old)
    shop.save(intern, tag_date=old)
    first, second = shop.waiting()
    assert {"over_60_days", "entered_twice"} <= set(second["flags"])
    shop.client.post(f"/api/intake/review/{first['id']}/approve", headers=shop.staff())
    [row] = shop.waiting()
    assert "possible_duplicate" in row["flags"] and row["duplicate_of"] == "2001-01"


def approve_all(shop, **changes):
    intern = shop.intern()
    shop.save(intern, **changes)
    shop.save(intern, **changes)
    for row in shop.waiting():
        shop.client.post(f"/api/intake/review/{row['id']}/approve", headers=shop.staff())


def test_a_duplicate_is_kept_and_both_pieces_are_marked(shop):
    shop.make_pin()
    approve_all(shop)
    first, second = sorted(shop.stock(), key=lambda i: i["item_id"])
    assert (first["duplicate_of"], second["duplicate_of"]) == ("2001-02", "2001-01")
    assert all("possible_duplicate" in i["import_flags"] and i["needs_review"] for i in (first, second))


def test_deleting_one_unmarks_the_other(shop):
    shop.make_pin()
    approve_all(shop)
    assert shop.client.delete("/api/inventory/2001-02", headers=shop.staff()).status_code == 200
    [left] = shop.stock()
    assert left["import_flags"] == [] and not left["needs_review"] and left["duplicate_of"] is None


def test_keeping_both_unmarks_both(shop):
    shop.make_pin()
    approve_all(shop)
    shop.client.patch("/api/inventory/2001-01", json={"import_flags": []}, headers=shop.staff())
    assert all(i["import_flags"] == [] for i in shop.stock())


@pytest.mark.parametrize("payout_status, code", [("Pending", 200), ("Paid", 400)])
def test_an_old_duplicate_can_be_deleted_unless_it_was_paid(shop, payout_status, code):
    shop.make_pin()
    approve_all(shop)
    shop.run(shop.db.sales.insert_one, {"item_id": "2001-01", "source": "expired_floor", "payout_status": payout_status})
    assert shop.client.delete("/api/inventory/2001-01", headers=shop.staff()).status_code == code


def test_rejected_items_never_reach_inventory(shop):
    shop.make_pin()
    shop.save(shop.intern())
    [row] = shop.waiting()
    assert shop.client.post(f"/api/intake/review/{row['id']}/reject", headers=shop.staff()).status_code == 200
    assert shop.waiting() == [] and shop.stock() == []


def test_house_stock_id_is_treated_as_the_shop(shop):
    shop.make_pin()
    shop.save(shop.intern(), consignor_id="2999", tag_date=(shop_today() - timedelta(days=90)).isoformat())
    [row] = shop.waiting()
    assert row["consignor"]["name"] == "In House" and row["flags"] == []
    shop.client.post(f"/api/intake/review/{row['id']}/approve", headers=shop.staff())
    [item] = shop.stock()
    assert item["is_house"] and item["item_id"] == "HOUSE-01"


@pytest.mark.parametrize(
    "fields, line",
    [
        (dict(category="Dresses", style="Midi", color="Red", pattern="Floral", brand=""), "Red floral midi dress"),
        (dict(category="Handbags", style="Tote", color="Cream", pattern="Solid", brand="Coach"), "Cream Coach tote"),
        (dict(category="Tops", style="Other", color="Blue/white", pattern="Other", brand=""), "Blue/white top"),
    ],
)
def test_tag_line(fields, line):
    assert intake.describe(fields) == line


def test_team_member_pin_uses_first_name_and_ends_when_they_leave(shop):
    shop.run(shop.db.users.update_one, {"id": "r1"}, {"$set": {"name": "Sam Rivera"}})
    res = shop.client.post("/api/intake/pins", json={"user_id": "r1", "pin": "482915"}, headers=shop.staff())
    assert res.status_code == 200 and res.json()["name"] == "Sam"
    again = shop.client.post("/api/intake/pins", json={"user_id": "r1", "pin": "730164"}, headers=shop.staff())
    assert again.status_code == 400
    phone = shop.intern()
    shop.run(shop.db.users.delete_one, {"id": "r1"})
    assert shop.save(phone).status_code == 401
    assert shop.sign_in().status_code == 401
    listed = shop.client.get("/api/intake/pins", headers=shop.staff()).json()
    assert listed[0]["on_team"] is False and listed[0]["usable"] is False


@pytest.mark.parametrize("change", [{"name": "owner"}, {"name": "", "email": "shop@elegantexchange.co"}])
def test_shop_login_pin_is_named_for_the_owner(shop, change):
    shop.run(shop.db.users.update_one, {"id": "r1"}, {"$set": change})
    res = shop.client.post("/api/intake/pins", json={"user_id": "r1", "pin": "482915"}, headers=shop.staff())
    assert res.status_code == 200 and res.json()["name"] == "Youseline"


def test_pin_needs_a_person(shop):
    assert shop.client.post("/api/intake/pins", json={"pin": "482915"}, headers=shop.staff()).status_code == 400
    ghost = shop.client.post("/api/intake/pins", json={"user_id": "nobody", "pin": "482915"}, headers=shop.staff())
    assert ghost.status_code == 404


def test_waiting_count_is_admin_only(shop):
    shop.make_pin()
    shop.save(shop.intern())
    assert shop.client.get("/api/intake/review/count", headers=shop.staff()).json() == {"waiting": 1}
    assert shop.client.get("/api/intake/review/count", headers=shop.staff("m1", "manager")).status_code == 403
    assert shop.client.get("/api/intake/review/count", headers=shop.intern()).status_code == 401
