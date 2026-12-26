import { useRef, useState } from "react";
import { LoaderCircle, Plus, Search, Trash2, Upload } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseMenuText, type ParsedMenuItem } from "@/lib/menuImportParser";
import { parseMenuCsv } from "@/lib/menuCsvParser";
import { readMenuFile } from "@/lib/readMenuFile";
import { searchDishImages, type DishImageSuggestion } from "@/lib/searchDishImages";
import { HALF_FULL_SIZES, MENU_SIZES, menuSizeLabel } from "@/lib/menuPricing";
import { Modal } from "@/components/Modal";
import { Button, Field, Input, Select } from "@/components/ui";
import type { Category, MenuItem, MenuSize, MenuSizeOption } from "@/types";

interface MenuImportProps {
  categories: Category[];
  items: MenuItem[];
  restaurantId: string;
  currency: string;
  onClose: () => void;
  onImported: () => void;
  onNotify: (message: string, type?: "success" | "error") => void;
}

interface ImportDraft {
  id: string;
  name: string;
  category: string;
  sizeOption: MenuSizeOption;
  prices: Record<MenuSize, string>;
  isVeg: boolean;
  imageUrl: string | null;
  imageSuggestions: DishImageSuggestion[];
  imageLoading: boolean;
  imageError: string;
}

const MAX_AUTOMATIC_PHOTO_SEARCHES = 10;

const EMPTY_PRICES: Record<MenuSize, string> = {
  small: "",
  medium: "",
  large: "",
  half: "",
  full: "",
};

function toDraft(item: ParsedMenuItem): ImportDraft {
  return {
    id: crypto.randomUUID(),
    name: item.name,
    category: item.category ?? "",
    sizeOption: item.sizeOption,
    prices: {
      ...EMPTY_PRICES,
      ...Object.fromEntries(Object.entries(item.prices).map(([size, price]) => [size, String(price ?? "")])),
    },
    isVeg: item.isVeg,
    imageUrl: null,
    imageSuggestions: [],
    imageLoading: false,
    imageError: "",
  };
}

export function MenuImport({ categories, items, restaurantId, currency, onClose, onImported, onNotify }: MenuImportProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ImportDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [saving, setSaving] = useState(false);

  async function readFile(file?: File) {
    if (!file) return;
    const isCsv = file.type === "text/csv" || file.name.toLowerCase().endsWith(".csv");
    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    if (!isCsv && !isImage && file.type !== "application/pdf") {
      onNotify("Choose a CSV, JPG, PNG, WebP, or PDF menu file", "error");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      onNotify("Menu files must be 15 MB or smaller", "error");
      return;
    }

    setBusy(true);
    setRows([]);
    setProgress(isCsv ? "Reading CSV file…" : "Preparing text recognition…");
    try {
      const parsedItems = isCsv
        ? parseMenuCsv(await file.text())
        : parseMenuText(await readMenuFile(
          file,
          (message, amount) => setProgress(`${message} ${Math.round(amount * 100)}%`),
          [...items.map((item) => item.name), ...categories.map((category) => category.name)]
        )
      );
      if (parsedItems.length === 0) {
        onNotify(isCsv ? "No menu items were found in the CSV." : "No menu items were detected. Try a clearer image or PDF.", "error");
      } else {
        const drafts = parsedItems.map(toDraft);
        setRows(drafts);
        setProgress(`Found ${parsedItems.length} items. Searching for photo suggestions…`);
        void findPhotosAutomatically(drafts);
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "Unable to read this menu file", "error");
      setProgress("");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function updateRow(index: number, patch: Partial<ImportDraft>) {
    setRows((current) => current.map((row, rowIndex) => {
      if (rowIndex !== index) return row;
      const changedName = patch.name !== undefined && patch.name.trim() !== row.name.trim();
      return {
        ...row,
        ...patch,
        ...(changedName ? { imageUrl: null, imageSuggestions: [], imageLoading: false, imageError: "" } : {}),
      };
    }));
  }

  function addRow() {
    setRows((current) => [...current, {
      id: crypto.randomUUID(),
      name: "",
      category: "",
      sizeOption: "none",
      prices: { ...EMPTY_PRICES },
      isVeg: true,
      imageUrl: null,
      imageSuggestions: [],
      imageLoading: false,
      imageError: "",
    }]);
  }

  async function findImages(rowId: string) {
    const row = rows.find((item) => item.id === rowId);
    if (!row?.name.trim()) {
      onNotify("Enter an item name before searching for a photo", "error");
      return;
    }

    await loadImageSuggestions(rowId, row.name.trim());
  }

  async function loadImageSuggestions(rowId: string, query: string): Promise<string | null> {
    updateImageRow(rowId, { imageLoading: true, imageError: "" });
    try {
      const imageSuggestions = await searchDishImages(query);
      setRows((current) => current.map((item) => item.id === rowId && item.name.trim() === query
        ? {
            ...item,
            imageLoading: false,
            imageSuggestions,
            imageUrl: imageSuggestions[0]?.imageUrl ?? null,
            imageError: imageSuggestions.length === 0 ? "No CC0 or public-domain photos found for this item." : "",
          }
        : item));
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to search for photos";
      setRows((current) => current.map((item) => item.id === rowId && item.name.trim() === query
        ? {
            ...item,
            imageLoading: false,
            imageError: message,
          }
        : item));
      return message;
    }
  }

  async function findPhotosAutomatically(drafts: ImportDraft[]) {
    const searchRows = drafts.slice(0, MAX_AUTOMATIC_PHOTO_SEARCHES);
    let searched = 0;
    for (const row of searchRows) {
      searched += 1;
      const error = await loadImageSuggestions(row.id, row.name.trim());
      if (error?.toLowerCase().includes("limit")) break;
    }
    setProgress(
      `Found ${drafts.length} items. Photo search attempted for ${searched}; review results before saving.`
    );
  }

  function updateImageRow(rowId: string, patch: Partial<ImportDraft>) {
    setRows((current) => current.map((row) => row.id === rowId ? { ...row, ...patch } : row));
  }

  async function saveItems() {
    if (rows.length === 0) {
      onNotify("Add at least one menu item", "error");
      return;
    }
    for (const row of rows) {
      if (!row.name.trim()) {
        onNotify("Every item needs a name", "error");
        return;
      }
      const sizes = row.sizeOption === "half_full" ? HALF_FULL_SIZES : row.sizeOption === "small_medium_large" ? MENU_SIZES : [];
      const enteredPrices = sizes.length ? sizes.map((size) => row.prices[size]) : [row.prices.small];
      if (enteredPrices.some((value) => value.trim() === "" || !Number.isFinite(Number(value)) || Number(value) < 0)) {
        onNotify(`Enter valid prices for ${row.name.trim()}`, "error");
        return;
      }
    }

    setSaving(true);
    try {
      const categoryNames = [...new Set(rows.map((row) => row.category.trim()).filter(Boolean))];
      const categoryIds = new Map(categories.map((category) => [category.name.toLowerCase(), category.id]));
      const newCategoryNames = categoryNames.filter((name) => !categoryIds.has(name.toLowerCase()));
      if (newCategoryNames.length > 0) {
        const { data, error } = await supabase
          .from("categories")
          .insert(newCategoryNames.map((name, index) => ({ restaurant_id: restaurantId, name, sort_order: categories.length + index })))
          .select("id, name");
        if (error) throw error;
        for (const category of data ?? []) categoryIds.set(category.name.toLowerCase(), category.id);
      }

      const newItems = rows.map((row) => {
        const sizeOption = row.sizeOption;
        const sizePrices = (size: MenuSize) => sizeOption === "none" || !row.prices[size].trim() ? null : Number(row.prices[size]);
        const basePrice = sizeOption === "half_full" ? sizePrices("half") : sizeOption === "small_medium_large" ? sizePrices("small") : Number(row.prices.small);
        return {
          restaurant_id: restaurantId,
          category_id: categoryIds.get(row.category.trim().toLowerCase()) ?? null,
          name: row.name.trim(),
          description: null,
          price: basePrice,
          size_option: sizeOption,
          small_price: sizePrices("small"),
          medium_price: sizePrices("medium"),
          large_price: sizePrices("large"),
          half_price: sizePrices("half"),
          full_price: sizePrices("full"),
          is_veg: row.isVeg,
          is_available: true,
          is_bestseller: false,
          image_url: row.imageUrl,
        };
      });
      const { error } = await supabase.from("menu_items").insert(newItems);
      if (error) throw error;
      onNotify(`Added ${rows.length} menu ${rows.length === 1 ? "item" : "items"}`, "success");
      onImported();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "Unable to save imported menu items", "error");
    } finally {
      setSaving(false);
    }
  }

  const existingNames = new Set(items.map((item) => item.name.trim().toLowerCase()));

  return (
    <Modal open onClose={onClose} title="Import menu from file" maxWidth="max-w-5xl">
      <div className="space-y-4">
        <div className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
          Upload a CSV with columns such as Name, Category, and Price; use Half Price / Full Price or Small Price / Medium Price / Large Price for size options. Photos and PDFs are read in your browser. Photo suggestions use CC0 or public-domain images from Openverse, with Wikimedia Commons as a fallback.
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.pdf,image/jpeg,image/png,image/webp,text/csv"
          className="hidden"
          onChange={(event) => void readFile(event.target.files?.[0])}
        />
        <Button type="button" variant="outline" disabled={busy || saving} onClick={() => inputRef.current?.click()}>
          {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Upload size={16} />}
          {busy ? "Reading menu…" : "Choose menu CSV, photo, or PDF"}
        </Button>
        {progress && <p className="text-sm text-stone-500">{progress}</p>}

        {rows.length > 0 && (
          <>
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-stone-900">Review {rows.length} detected items</h4>
              <Button type="button" variant="outline" size="sm" onClick={addRow}><Plus size={14} /> Add row</Button>
            </div>
            <div className="max-h-[48vh] space-y-3 overflow-y-auto pr-1">
              {rows.map((row, index) => {
                const sizes = row.sizeOption === "half_full" ? HALF_FULL_SIZES : row.sizeOption === "small_medium_large" ? MENU_SIZES : [];
                const possibleDuplicate = existingNames.has(row.name.trim().toLowerCase());
                return (
                  <div key={row.id} className="rounded-xl border border-stone-200 p-3">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <Field label="Item name">
                        <Input value={row.name} onChange={(event) => updateRow(index, { name: event.target.value })} />
                        {possibleDuplicate && <span className="mt-1 block text-xs text-amber-700">This name already exists in your menu.</span>}
                      </Field>
                      <Field label="Category">
                        <Input list="menu-import-categories" value={row.category} onChange={(event) => updateRow(index, { category: event.target.value })} placeholder="Optional" />
                      </Field>
                      <Field label="Sizes">
                        <Select value={row.sizeOption} onChange={(event) => updateRow(index, { sizeOption: event.target.value as MenuSizeOption })}>
                          <option value="none">Single price</option>
                          <option value="half_full">Half / Full</option>
                          <option value="small_medium_large">Small / Medium / Large</option>
                        </Select>
                      </Field>
                      <div className="flex items-end justify-between gap-3">
                        <label className="flex items-center gap-2 pb-2 text-sm text-stone-700">
                          <input type="checkbox" checked={row.isVeg} onChange={(event) => updateRow(index, { isVeg: event.target.checked })} />
                          Vegetarian
                        </label>
                        <button type="button" onClick={() => setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))} className="mb-1 rounded-lg p-2 text-stone-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove ${row.name || "item"}`}>
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                    <div className="mt-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <Button type="button" variant="outline" size="sm" disabled={row.imageLoading || !row.name.trim()} onClick={() => void findImages(row.id)}>
                          {row.imageLoading ? <LoaderCircle size={14} className="animate-spin" /> : <Search size={14} />}
                          {row.imageLoading ? "Searching photos…" : row.imageUrl ? "Change photo" : "Find a free photo"}
                        </Button>
                        {row.imageUrl && <span className="text-xs text-emerald-700">Photo selected</span>}
                      </div>
                      {row.imageError && <p className="mt-2 text-xs text-amber-700">{row.imageError}</p>}
                      {row.imageSuggestions.length > 0 && (
                        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                          {row.imageSuggestions.map((suggestion) => (
                            <div key={suggestion.id} className={`overflow-hidden rounded-lg border ${row.imageUrl === suggestion.imageUrl ? "border-emerald-500 ring-2 ring-emerald-100" : "border-stone-200"}`}>
                              <button type="button" onClick={() => updateImageRow(row.id, { imageUrl: suggestion.imageUrl })} className="block w-full text-left">
                                <img src={suggestion.imageUrl} alt={suggestion.title} className="h-24 w-full bg-stone-100 object-cover" loading="lazy" />
                                <span className="block truncate px-2 pt-1 text-xs font-medium text-stone-800">{suggestion.title}</span>
                              </button>
                              <a href={suggestion.sourceUrl} target="_blank" rel="noreferrer" className="block truncate px-2 pb-2 text-[11px] text-stone-500 hover:text-emerald-700">
                                {suggestion.creator} · {suggestion.license}
                              </a>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className={`mt-3 grid gap-3 ${sizes.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                      {(sizes.length ? sizes : ["small" as const]).map((size) => (
                        <Field key={size} label={`${sizes.length ? menuSizeLabel(size) : "Price"} (${currency})`}>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.prices[size]}
                            onChange={(event) => updateRow(index, { prices: { ...row.prices, [size]: event.target.value } })}
                            placeholder="0.00"
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <datalist id="menu-import-categories">
              {categories.map((category) => <option key={category.id} value={category.name} />)}
              {[...new Set(rows.map((row) => row.category).filter(Boolean))].map((name) => <option key={name} value={name} />)}
            </datalist>
          </>
        )}
        <div className="flex justify-end gap-2 border-t border-stone-100 pt-4">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="button" onClick={() => void saveItems()} disabled={saving || busy || rows.length === 0}>
            {saving ? "Adding items…" : `Add ${rows.length || ""} ${rows.length === 1 ? "item" : "items"} to menu`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
