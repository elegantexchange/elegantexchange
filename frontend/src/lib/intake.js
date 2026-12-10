/** Intern intake: tag choices and its own API client.
 *
 * Deliberately not `@/lib/api`: that one attaches the signed-in staff token and
 * sends a 401 to /login. An intern's token lives only in memory on the intake page.
 */
import axios from "axios";
import { API_BASE } from "@/lib/api";

export const intakeApi = axios.create({ baseURL: API_BASE, timeout: 20000 });

export const STYLES = {
  Dresses: ["Mini", "Midi", "Maxi", "Cocktail", "Gown", "Sundress", "Jumpsuit", "Romper"],
  Tops: ["Blouse", "Tee", "Tank", "Button-down", "Bodysuit", "Camisole", "Long sleeve"],
  Sweaters: ["Pullover", "Cardigan", "Turtleneck", "Hoodie", "Sweatshirt", "Vest"],
  Bottoms: ["Trousers", "Skirt", "Shorts", "Leggings", "Joggers"],
  Denim: ["Jeans", "Denim skirt", "Denim shorts", "Denim jacket", "Overalls"],
  Outerwear: ["Blazer", "Coat", "Jacket", "Trench", "Puffer", "Leather jacket"],
  Handbags: ["Tote", "Shoulder", "Crossbody", "Clutch", "Satchel", "Backpack", "Wallet"],
  Shoes: ["Heels", "Flats", "Boots", "Sneakers", "Sandals", "Loafers", "Mules"],
  Accessories: ["Belt", "Scarf", "Hat", "Sunglasses", "Gloves", "Hair"],
  Jewelry: ["Necklace", "Earrings", "Bracelet", "Ring", "Brooch", "Watch"],
  Other: [],
};

export const TAG_COLORS = [
  "Black", "Blue", "White", "Green", "Red", "Grey", "Pink", "Brown", "Navy blue", "Beige",
  "Light blue", "Dark blue", "Cream", "Off white", "Orange", "Purple", "Yellow", "Maroon",
  "Magenta", "Gold", "Silver", "Peach", "Teal", "Tan", "Mint green", "Bright pink", "Multi",
];

export const PATTERNS = [
  "Solid", "Floral", "Striped", "Plaid", "Polka dot", "Leopard", "Animal print",
  "Snake print", "Paisley", "Geometric", "Abstract", "Color block", "Tie-dye", "Camo",
  "Sequin", "Embroidered", "Lace", "Other",
];
export const COMMON_PATTERNS = 6;

const APPAREL = ["XS", "S", "M", "L", "XL", "XXL", "0", "2", "4", "6", "8", "10", "12", "14", "16", "Other"];
const DENIM_WAIST = ["24", "25", "26", "27", "28", "29", "30", "31", "32", "33", "34", "36"];
const SHOES = ["5", "5.5", "6", "6.5", "7", "7.5", "8", "8.5", "9", "9.5", "10", "10.5", "11", "11.5", "12", "Other"];

export function tagSizes(category) {
  if (category === "Denim") return [...DENIM_WAIST, ...APPAREL];
  if (category === "Shoes") return SHOES;
  if (["Handbags", "Jewelry", "Accessories"].includes(category)) return ["One size", "Other"];
  return APPAREL;
}

export const RACKS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "Other"];

export const BRANDS = [
  "Ann Taylor", "Anthropologie", "Banana Republic", "Coach", "Free People", "J.Crew",
  "Kate Spade", "LOFT", "Lululemon", "Madewell", "Michael Kors", "Talbots", "Zara",
];

export const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export const toIso = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

export const shortDate = (iso) => (iso ? `${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)} ${Number(iso.slice(8, 10))}` : "");

export const newRef = () =>
  window.crypto?.randomUUID?.() || `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function intakeError(error) {
  const status = error?.response?.status;
  const detail = error?.response?.data?.detail;
  if (!error?.response) return "No connection. Check wifi, then try again.";
  if (status === 503) return "The app is waking up. Try again in a moment.";
  if (typeof detail === "string") return detail;
  return "Something on this item needs another look.";
}
