import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, fmtMoney } from "@/lib/api";
import { backLabelBlob, ensureLabelFonts, printerLabelBlob, shareLabelFiles } from "@/lib/thermalLabel";
import { Tag } from "lucide-react";

/** Sample hangtags so founders can preview print without pulling live inventory. */
const DEMO_TAGS = [
  {
    item_id: "2041-03",
    consignor_id: "2041",
    description: "Silk wrap blouse",
    category: "Tops",
    size: "S",
    condition: "Like New",
    asking_price: 48,
    date_in: "2026-09-12",
  },
  {
    item_id: "2188-01",
    consignor_id: "2188",
    description: "Floral midi dress",
    category: "Dresses",
    size: "M",
    condition: "Excellent",
    asking_price: 69,
    date_in: "2026-09-18",
  },
  {
    item_id: "1992-07",
    consignor_id: "1992",
    description: "Vintage denim jacket",
    category: "Outerwear",
    size: "M",
    condition: "Very Good",
    asking_price: 85,
    date_in: "2026-09-20",
  },
];

/** Screen preview renders at 4× the printer resolution (812 dpi) so text is sharp. */
const PREVIEW_SCALE = 4;

export default function TagPrint() {
  const [params] = useSearchParams();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);

  const ids = useMemo(
    () => (params.get("ids") || "").split(",").filter(Boolean),
    [params]
  );
  const demo = params.get("demo") === "1" || ids.length === 0;

  useEffect(() => {
    if (demo) {
      setItems(DEMO_TAGS);
      return;
    }
    setLoading(true);
    Promise.all(ids.map((id) => api.get(`/inventory/${id}`).then((r) => r.data)))
      .then(setItems)
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [demo, ids]);

  // Pre-render each label as an exact 3″ × 2″ PNG (the upright 2×3 design turned
  // to fit the label stock) so the tap goes straight to the share sheet —
  // Safari only allows sharing directly from a tap.
  const [labelFiles, setLabelFiles] = useState([]);
  // Same drawing, upright and centred (no printer nudge) — shown on screen the
  // way the label reads once it's on the hang tag.
  const [previews, setPreviews] = useState([]);
  useEffect(() => {
    let cancelled = false;
    const urls = [];
    setPreviews([]);
    if (!items.length) return undefined;
    (async () => {
      await ensureLabelFonts();
      for (const it of items) {
        const { product, size, color } = labelCopy(it);
        const blob = await backLabelBlob(
          { size, product, color, price: fmtMoney(it.asking_price), itemId: it.item_id },
          { scale: PREVIEW_SCALE }
        );
        urls.push(URL.createObjectURL(blob));
      }
      if (!cancelled) setPreviews([...urls]);
    })().catch(() => {});
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [items]);
  const [thermalMsg, setThermalMsg] = useState("");
  useEffect(() => {
    let cancelled = false;
    setLabelFiles([]);
    if (!items.length) return undefined;
    (async () => {
      await ensureLabelFonts();
      const files = await Promise.all(
        items.map(async (it) => {
          const { product, size, color } = labelCopy(it);
          const blob = await printerLabelBlob(
            {
              size,
              product,
              color,
              price: fmtMoney(it.asking_price),
              itemId: it.item_id,
            }
          );
          return new File([blob], `tag-${it.item_id}.png`, { type: "image/png" });
        })
      );
      if (!cancelled) setLabelFiles(files);
    })().catch(() => !cancelled && setThermalMsg("Couldn't prepare the label images."));
    return () => {
      cancelled = true;
    };
  }, [items]);

  const markPrinted = () => {
    if (!demo && ids.length) {
      api.post("/inventory/tags-printed", { item_ids: ids }).catch(() => {});
    }
  };

  const sendToMunbyn = async () => {
    setThermalMsg("");
    markPrinted();
    try {
      const how = await shareLabelFiles(labelFiles);
      if (how === "downloaded") {
        setThermalMsg("Saved the label images — open them in the Munbyn app to print.");
      }
    } catch (e) {
      if (e?.name !== "AbortError") setThermalMsg("Sharing was blocked — tap the button again.");
    }
  };

  return (
    <div className="min-h-screen bg-[var(--ee-bg)] py-8 print:bg-white print:py-0">
      <div className="max-w-[8.5in] mx-auto px-4 print:px-0">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-6 no-print">
          <div>
            <div className="text-[10px] tracking-[0.22em] uppercase text-[var(--ee-magenta)] font-semibold">
              Back labels · 2″ × 3″
            </div>
            <h1 className="ee-page-title text-2xl mt-1">
              {loading
                ? "Loading…"
                : `${items.length} label${items.length === 1 ? "" : "s"} ready`}
            </h1>
            <p className="text-sm text-neutral-600 font-light mt-1 max-w-xl">
              Each label prints at 2×3 inches, with the top inch left blank. Stick it on the back of the hang tag.
              {demo ? " Showing sample pieces." : null}
            </p>
          </div>
          <div className="flex flex-col items-stretch sm:items-end gap-2 shrink-0">
            <button
              data-testid="print-thermal"
              type="button"
              disabled={!labelFiles.length}
              onClick={sendToMunbyn}
              className="ee-btn-label bg-[var(--ee-magenta)] text-white px-4 py-2.5 rounded hover:bg-[#6f1655] disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <Tag size={14} />
              {labelFiles.length ? "Print on label printer" : "Preparing labels…"}
            </button>
          </div>
        </div>

        {thermalMsg ? (
          <div className="no-print mb-6 text-[13px] text-[var(--ee-magenta)] font-medium">
            {thermalMsg}
          </div>
        ) : null}

        <div id="print-area" className="ee-label-sheet">
          <div className="ee-label-grid">
            {items.map((it, i) => (
              previews[i] ? (
                <img
                  key={it.item_id}
                  src={previews[i]}
                  alt={`Label ${it.item_id}`}
                  data-testid={`hangtag-${it.item_id}`}
                  className="ee-back-label-img"
                />
              ) : (
                <div
                  key={it.item_id}
                  className="ee-back-label-img"
                  aria-hidden
                />
              )
            ))}
          </div>
          {!loading && items.length === 0 && (
            <div className="text-center text-neutral-400 py-12 text-sm font-light">
              No items found.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
function labelCopy(item) {
  const description = (item.description || "").trim();
  const category = (item.category || "").trim();
  const size = (item.size || "").trim();
  const color = (item.color || "").trim();
  return { product: description || category || "—", size: size || "—", color };
}
