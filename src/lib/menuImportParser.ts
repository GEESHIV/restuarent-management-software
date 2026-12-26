import type { MenuSize, MenuSizeOption } from "@/types";

export interface ParsedMenuItem {
  name: string;
  category: string | null;
  sizeOption: MenuSizeOption;
  prices: Partial<Record<MenuSize, number>>;
  isVeg: boolean;
}

const SIZE_LABELS: Record<string, MenuSize> = {
  half: "half",
  full: "full",
  small: "small",
  medium: "medium",
  large: "large",
};

const CATEGORY_WORDS = /\b(starters?|appetizers?|soups?|salads?|mains?|main course|curries|breads?|rice|noodles?|pasta|desserts?|beverages?|drinks?|snacks?|sides?|thalis?|combos?|breakfast|lunch|dinner|vegetarian|vegetables?|paneer|non[- ]vegetarian|seafood|pizza|burgers?)\b/i;
const AMOUNT_PATTERN = /\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?/g;
const LABELED_SIZE_PATTERN = /\b(half|full|small|medium|large)\s*[:-]?\s*(?:₹|rs\.?|inr)?\s*(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)/gi;

function parseAmount(value: string): number {
  return Number(value.replace(/,/g, ""));
}

function cleanName(value: string): string {
  return value
    .replace(/^[\s•·●▪*=\-–—|]+/, "")
    .replace(/\b(?:q?rs)\.?\s*$/i, "")
    .replace(/[\s|:;,–—-]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isCategoryHeading(line: string): boolean {
  if (!line || AMOUNT_PATTERN.test(line)) {
    AMOUNT_PATTERN.lastIndex = 0;
    return false;
  }
  AMOUNT_PATTERN.lastIndex = 0;
  const text = line.replace(/[:|]+$/, "").trim();
  if (/^(menu|food menu|restaurant menu|welcome)$/i.test(text)) return false;
  const words = text.split(/\s+/);
  const uppercaseRatio = (text.match(/[A-Z]/g)?.length ?? 0) / Math.max(1, (text.match(/[a-z]/gi)?.length ?? 0));
  return words.length <= 5 && (CATEGORY_WORDS.test(text) || uppercaseRatio > 0.75);
}

function sizeModeFromHeader(line: string): MenuSizeOption | null {
  const text = line.toLowerCase();
  if (/\bsmall\b/.test(text) && /\bmedium\b/.test(text) && /\blarge\b/.test(text)) return "small_medium_large";
  if (/\bhalf\b/.test(text) && /\bfull\b/.test(text)) return "half_full";
  return null;
}

function inferVegetarian(name: string): boolean {
  return !/\b(chicken|mutton|lamb|fish|prawn|shrimp|crab|seafood|bacon|pork|beef|egg)\b/i.test(name);
}

function parseItemLine(line: string, category: string | null, sizeMode: MenuSizeOption | null): ParsedMenuItem | null {
  const labeledPrices = Array.from(line.matchAll(LABELED_SIZE_PATTERN));
  const labeled = new Map<MenuSize, number>();
  for (const match of labeledPrices) {
    const size = SIZE_LABELS[match[1].toLowerCase()];
    if (size) labeled.set(size, parseAmount(match[2]));
  }

  if (labeled.has("half") && labeled.has("full")) {
    const firstMatch = labeledPrices.find((match) => match.index != null);
    const name = cleanName(line.slice(0, firstMatch?.index ?? 0));
    if (name) {
      return {
        name,
        category,
        sizeOption: "half_full",
        prices: { half: labeled.get("half"), full: labeled.get("full") },
        isVeg: inferVegetarian(name),
      };
    }
  }

  if (labeled.has("small") && labeled.has("medium") && labeled.has("large")) {
    const firstMatch = labeledPrices.find((match) => match.index != null);
    const name = cleanName(line.slice(0, firstMatch?.index ?? 0));
    if (name) {
      return {
        name,
        category,
        sizeOption: "small_medium_large",
        prices: { small: labeled.get("small"), medium: labeled.get("medium"), large: labeled.get("large") },
        isVeg: inferVegetarian(name),
      };
    }
  }
  if (labeledPrices.length > 0) return null;

  const matches = Array.from(line.matchAll(AMOUNT_PATTERN));
  const amounts = matches.slice(-1);
  for (let index = matches.length - 2; index >= 0; index -= 1) {
    const previous = matches[index];
    const next = matches[index + 1];
    const separator = line.slice(previous.index! + previous[0].length, next.index);
    if (!/^(?:[\s|/,+·–—-]|₹|rs\.?|inr)*$/i.test(separator)) break;
    amounts.unshift(previous);
  }
  if (amounts.length === 0) return null;

  const inferredMode = sizeMode ?? (amounts.length >= 3 ? "small_medium_large" : amounts.length === 2 ? "half_full" : "none");
  const variantCount = inferredMode === "small_medium_large" ? 3 : inferredMode === "half_full" ? 2 : 0;
  const variantMatches = variantCount > 0 ? amounts.slice(-variantCount) : [];
  const firstPrice = variantMatches[0] ?? amounts[amounts.length - 1];
  const name = cleanName(line.slice(0, firstPrice.index));
  if (!name) return null;

  if (variantMatches.length === variantCount && variantCount > 0) {
    const values = variantMatches.map((match) => parseAmount(match[0]));
    const prices: Partial<Record<MenuSize, number>> = inferredMode === "half_full"
      ? { half: values[0], full: values[1] }
      : { small: values[0], medium: values[1], large: values[2] };
    return { name, category, sizeOption: inferredMode, prices, isVeg: inferVegetarian(name) };
  }

  const lastAmount = amounts[amounts.length - 1];
  return {
    name: cleanName(line.slice(0, lastAmount.index)),
    category,
    sizeOption: "none",
    prices: { small: parseAmount(lastAmount[0]) },
    isVeg: inferVegetarian(name),
  };
}

export function parseMenuText(text: string): ParsedMenuItem[] {
  const results: ParsedMenuItem[] = [];
  let category: string | null = null;
  let sizeMode: MenuSizeOption | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^[\s•·●▪*\-–—|]+/, "").trim();
    if (!line || line.length > 180) continue;

    const headerSizeMode = sizeModeFromHeader(line);
    if (headerSizeMode && !AMOUNT_PATTERN.test(line)) {
      AMOUNT_PATTERN.lastIndex = 0;
      sizeMode = headerSizeMode;
      continue;
    }
    AMOUNT_PATTERN.lastIndex = 0;

    if (isCategoryHeading(line)) {
      category = line.replace(/[:|]+$/, "").trim();
      sizeMode = null;
      continue;
    }

    const parsed = parseItemLine(line, category, sizeMode);
    if (parsed && Object.values(parsed.prices).every((price) => Number.isFinite(price) && price! >= 0)) {
      results.push(parsed);
    }
  }

  const seen = new Set<string>();
  return results.filter((item) => {
    const key = item.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
