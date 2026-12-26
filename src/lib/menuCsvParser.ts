import type { MenuSize, MenuSizeOption } from "@/types";
import type { ParsedMenuItem } from "@/lib/menuImportParser";

type CsvRow = string[];

const NAME_HEADERS = ["name", "item", "itemname", "dish", "dishname", "product", "productname", "menuname"];
const CATEGORY_HEADERS = ["category", "section", "menusection", "foodcategory", "itemcategory"];
const PRICE_HEADERS = ["price", "priceinr", "singleprice", "regularprice", "baseprice", "rate", "amount"];
const SIZE_HEADERS: Record<MenuSize, string[]> = {
  half: ["half", "halfprice", "pricehalf"],
  full: ["full", "fullprice", "pricefull"],
  small: ["small", "smallprice", "pricesmall"],
  medium: ["medium", "mediumprice", "pricemedium", "med", "medprice"],
  large: ["large", "largeprice", "pricelarge"],
};
const SIZE_NAMES: Record<string, MenuSize> = {
  half: "half",
  full: "full",
  small: "small",
  medium: "medium",
  med: "medium",
  large: "large",
};

function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = new Map<string, number>([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (let index = 0; index < firstLine.length; index += 1) {
    if (firstLine[index] === '"') {
      if (quoted && firstLine[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && counts.has(firstLine[index])) {
      counts.set(firstLine[index], (counts.get(firstLine[index]) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0][0];
}

function parseRows(text: string, delimiter: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field.trim());
      field = "";
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else {
      field += character;
    }
  }

  row.push(field.trim());
  if (row.some((value) => value.length > 0)) rows.push(row);
  if (quoted) throw new Error("The CSV file has an unclosed quoted field.");
  return rows;
}

function findColumn(headers: string[], aliases: string[]): number {
  return headers.findIndex((header) => aliases.includes(header));
}

function parsePrice(value: string | undefined): number | null {
  if (!value?.trim()) return null;
  const cleaned = value
    .replace(/(?:₹|rs\.?|inr|usd|[$£€])/gi, "")
    .replace(/,/g, "")
    .trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const price = Number(cleaned);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (!value?.trim()) return fallback;
  const normalized = value.trim().toLowerCase();
  if (["yes", "y", "true", "1", "veg", "vegetarian"].includes(normalized)) return true;
  if (["no", "n", "false", "0", "nonveg", "non-veg", "non vegetarian", "non-vegetarian"].includes(normalized)) return false;
  return fallback;
}

function inferVegetarian(name: string): boolean {
  return !/\b(chicken|mutton|lamb|fish|prawn|shrimp|crab|seafood|bacon|pork|beef|egg)\b/i.test(name);
}

function getCell(row: CsvRow, column: number): string {
  return column >= 0 ? row[column] ?? "" : "";
}

export function parseMenuCsv(text: string): ParsedMenuItem[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("The CSV file is empty.");

  const rows = parseRows(trimmed, detectDelimiter(trimmed));
  if (rows.length < 2) throw new Error("The CSV needs a header row and at least one menu item.");

  const headers = rows[0].map(normalizeHeader);
  const nameColumn = findColumn(headers, NAME_HEADERS);
  if (nameColumn < 0) {
    throw new Error("Could not find an item-name column. Use a header such as Name, Item, Dish, or Item Name.");
  }

  const categoryColumn = findColumn(headers, CATEGORY_HEADERS);
  const priceColumn = findColumn(headers, PRICE_HEADERS);
  const vegColumn = findColumn(headers, ["isveg", "veg", "vegetarian", "foodtype", "type"]);
  const sizeColumn = findColumn(headers, ["size", "sizeoption", "portion", "variant", "option"]);
  const columnsBySize = new Map<MenuSize, number>();
  for (const size of Object.keys(SIZE_HEADERS) as MenuSize[]) {
    const column = findColumn(headers, SIZE_HEADERS[size]);
    if (column >= 0) columnsBySize.set(size, column);
  }

  const hasHalfFullColumns = columnsBySize.has("half") && columnsBySize.has("full");
  const hasSmallMediumLargeColumns = columnsBySize.has("small") && columnsBySize.has("medium") && columnsBySize.has("large");
  const rowsBySize = new Map<string, ParsedMenuItem>();
  const items: ParsedMenuItem[] = [];

  for (const row of rows.slice(1)) {
    const name = getCell(row, nameColumn).trim();
    if (!name) continue;
    const category = getCell(row, categoryColumn).trim() || null;
    const isVeg = parseBoolean(getCell(row, vegColumn), inferVegetarian(name));

    const rowSize = SIZE_NAMES[normalizeHeader(getCell(row, sizeColumn))];
    if (rowSize && priceColumn >= 0 && !hasHalfFullColumns && !hasSmallMediumLargeColumns) {
      const price = parsePrice(getCell(row, priceColumn));
      if (price == null) throw new Error(`Enter a valid price for "${name}" in the CSV.`);
      const key = `${name.toLowerCase()}\u0000${category?.toLowerCase() ?? ""}`;
      let item = rowsBySize.get(key);
      if (!item) {
        item = {
          name,
          category,
          sizeOption: rowSize === "half" || rowSize === "full" ? "half_full" : "small_medium_large",
          prices: {},
          isVeg,
        };
        rowsBySize.set(key, item);
        items.push(item);
      }
      item.prices[rowSize] = price;
      continue;
    }

    if (hasHalfFullColumns || hasSmallMediumLargeColumns) {
      const sizeOption: MenuSizeOption = hasHalfFullColumns ? "half_full" : "small_medium_large";
      const sizes: MenuSize[] = hasHalfFullColumns ? ["half", "full"] : ["small", "medium", "large"];
      const prices = Object.fromEntries(
        sizes.map((size) => [size, parsePrice(getCell(row, columnsBySize.get(size) ?? -1))])
      ) as Partial<Record<MenuSize, number>>;
      if (sizes.some((size) => prices[size] == null)) {
        throw new Error(`Enter a valid price for every size of "${name}" in the CSV.`);
      }
      items.push({ name, category, sizeOption, prices, isVeg });
      continue;
    }

    const price = parsePrice(getCell(row, priceColumn));
    if (price == null) throw new Error(`Could not find a valid price for "${name}". Add a Price column or all columns for its size options.`);
    items.push({ name, category, sizeOption: "none", prices: { small: price }, isVeg });
  }

  if (items.length === 0) throw new Error("No menu items were found in the CSV.");

  const uniqueItems = new Map<string, ParsedMenuItem>();
  for (const item of items) {
    const key = `${item.name.toLowerCase()}\u0000${item.category?.toLowerCase() ?? ""}`;
    const previous = uniqueItems.get(key);
    if (previous && previous.sizeOption === item.sizeOption && rowsBySize.has(key)) continue;
    if (uniqueItems.has(key)) {
      throw new Error(`"${item.name}" appears more than once. Keep one row per item, or use a Size column for its size rows.`);
    }
    uniqueItems.set(key, item);
  }
  for (const item of uniqueItems.values()) {
    const requiredSizes = item.sizeOption === "half_full" ? ["half", "full"] : item.sizeOption === "small_medium_large" ? ["small", "medium", "large"] : [];
    if (requiredSizes.some((size) => item.prices[size as MenuSize] == null)) {
      throw new Error(`"${item.name}" is missing a price for one of its sizes.`);
    }
  }

  return [...uniqueItems.values()];
}
