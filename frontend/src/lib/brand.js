export const LOGO_URL = "/logo.png";
/** Same logo cropped to the wordmark, for small spaces like the phone header. */
export const WORDMARK_URL = "/logo-wordmark.png";

export const STORE = {
  name: "The Elegant Exchange",
  tagline: "Boutique Consignment",
  address: "38 Central Sq., Bridgewater, MA 02324",
};

export const CATEGORIES = [
  "Dresses",
  "Tops",
  "Sweaters",
  "Bottoms",
  "Denim",
  "Outerwear",
  "Handbags",
  "Shoes",
  "Accessories",
  "Jewelry",
  "Other",
];

/** Letter and dress sizes the floor already uses most. No "One size" — shop rows almost never record it on clothing. */
const APPAREL_SIZES = [
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "0",
  "2",
  "4",
  "6",
  "8",
  "10",
  "12",
  "14",
  "16",
];

const SHOE_SIZES = Array.from({ length: 15 }, (_, i) => {
  const n = 5 + i * 0.5;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
});

export const ONE_SIZE = "One size";

const APPAREL_CATEGORIES = new Set([
  "Dresses",
  "Tops",
  "Sweaters",
  "Bottoms",
  "Denim",
  "Outerwear",
]);

const ONE_SIZE_CATEGORIES = new Set(["Handbags", "Jewelry", "Accessories"]);

const GENERAL_SIZES = ["XS", "S", "M", "L", "XL", "XXL", ONE_SIZE];

export function sizesForCategory(category) {
  if (APPAREL_CATEGORIES.has(category)) return APPAREL_SIZES;
  if (category === "Shoes") return SHOE_SIZES;
  if (ONE_SIZE_CATEGORIES.has(category)) return [ONE_SIZE];
  return GENERAL_SIZES;
}

/** Other (and a bulk row with no category yet) can take a size that is not on the list. */
export function categoryAllowsCustomSize(category) {
  return (
    !APPAREL_CATEGORIES.has(category) &&
    category !== "Shoes" &&
    !ONE_SIZE_CATEGORIES.has(category)
  );
}

/**
 * Colors this floor already writes down, most common first.
 * First letter matches a new save. Multi is the word for a multi-colored piece.
 */
export const COLORS = [
  "Black",
  "Blue",
  "White",
  "Green",
  "Red",
  "Grey",
  "Pink",
  "Black/white",
  "Brown",
  "Navy blue",
  "Beige",
  "Light blue",
  "Magenta multi",
  "Multi",
  "Cream",
  "Blue/white",
  "Orange",
  "Purple",
  "Yellow",
  "Maroon",
  "Off white",
  "Red multi",
  "Dark blue",
  "White multi",
  "Gold",
  "Peach",
  "Blue multi",
  "Black multi",
  "Teal",
  "Pink/white",
  "Leopard",
  "Black/gold",
  "Grey/Black",
  "Blue/black",
  "Purple multi",
  "Brown multi",
  "Tan",
  "Mint green",
  "White/grey",
  "Pink multi",
  "Black/floral",
  "Bright pink",
];

/** Short list when the field is focused and still empty. */
export const COLOR_STARTERS = [
  "Black",
  "Blue",
  "White",
  "Green",
  "Red",
  "Grey",
  "Pink",
  "Brown",
  "Navy blue",
  "Cream",
  "Beige",
  "Multi",
];

export function colorSuggestions(query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return COLOR_STARTERS;
  const starts = [];
  const rest = [];
  for (const color of COLORS) {
    const lower = color.toLowerCase();
    if (lower.startsWith(q)) starts.push(color);
    else if (lower.includes(q)) rest.push(color);
  }
  return [...starts, ...rest].slice(0, 8);
}

export const CONDITIONS = ["Excellent", "Like New", "Very Good", "Good", "Fair"];

export const PAYOUT_METHODS = [
  "Cash",
  "Check",
  "Zelle",
  "Venmo",
  "Store Credit",
  "Square",
];
