"""Pieces that look like the same garment entered twice."""

DUPLICATE_FLAG = "possible_duplicate"


async def clear_duplicate_mark(db, item_id: str) -> None:
    """Unmark every piece that was marked as a duplicate of ``item_id``."""
    for other in await db.inventory.find({"duplicate_of": item_id}, {"_id": 0}).to_list(50):
        flags = [f for f in other.get("import_flags") or [] if f != DUPLICATE_FLAG]
        await db.inventory.update_one(
            {"item_id": other["item_id"]},
            {"$set": {"import_flags": flags, "needs_review": bool(flags), "duplicate_of": None}},
        )
