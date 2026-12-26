import { useRef, useState } from "react";
import { LoaderCircle, Plus, Trash2, Upload } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseMenuText, type ParsedMenuItem } from "@/lib/menuImportParser";
import { readMenuFile } from "@/lib/readMenuFile";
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
  name: string;
  category: string;
  sizeOption: MenuSizeOption;
  prices: Record<MenuSize, string>;
  isVeg: boolean;
}

const EMPTY_PRICES: Record<MenuSize, string> = {
  small: "",
  medium: "",
  large: "",
  half: "",
  full: "",
};

function toDraft(item: ParsedMenuItem): ImportDraft {
  return {
    name: item.name,
    category: item.category ?? "",
    sizeOption: item.sizeOption,
    prices: {
      ...EMPTY_PRICES,
      ...Object.fromEntries(Object.entries(item.prices).map(([size, price]) => [size, String(price ?? "")])),
    },
    isVeg: item.isVeg,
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
    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    if (!isImage && file.type !== "application/pdf") {
      onNotify("Choose a JPG, PNG, WebP, or PDF menu file", "error");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      onNotify("Menu files must be 15 MB or smaller", "error");
      return;
    }

    setBusy(true);
    setRows([]);
    setProgress("Preparing text recognition…");
    try {
      const text = await readMenuFile(file, (message, amount) => {
        setProgress(`${message} ${Math.round(amount * 100)}%`);
      });
      const parsedItems = parseMenuText(text);
      if (parsedItems.length === 0) {
        onNotify("No menu items were detected. Try a clearer image or PDF.", "error");
      } else {
        setRows(parsedItems.map(toDraft));
        setProgress(`Found ${parsedItems.length} items. Review them before saving.`);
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
    setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row));
  }

  function addRow() {
    setRows((current) => [...current, {
      name: "",
      category: "",
      sizeOption: "none",
      prices: { ...EMPTY_PRICES },
      isVeg: true,
    }]);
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
          image_url: null,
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
          Choose a clear menu photo or PDF. Text recognition runs in your browser; review the names and prices before adding them.
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(event) => void readFile(event.target.files?.[0])}
        />
        <Button type="button" variant="outline" disabled={busy || saving} onClick={() => inputRef.current?.click()}>
          {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Upload size={16} />}
          {busy ? "Reading menu…" : "Choose menu photo or PDF"}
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
                  <div key={index} className="rounded-xl border border-stone-200 p-3">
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
