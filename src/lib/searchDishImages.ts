export interface DishImageSuggestion {
  id: string;
  title: string;
  creator: string;
  imageUrl: string;
  sourceUrl: string;
  license: string;
}

interface OpenverseResponse {
  results?: {
    id: string;
    title?: string;
    creator?: string;
    url?: string;
    thumbnail?: string;
    foreign_landing_url?: string;
    license?: string;
  }[];
}

const cache = new Map<string, DishImageSuggestion[]>();

export async function searchDishImages(query: string): Promise<DishImageSuggestion[]> {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];
  const cached = cache.get(normalizedQuery);
  if (cached) return cached;

  const params = new URLSearchParams({
    q: query.trim(),
    license: "cc0,pdm",
    page_size: "4",
  });
  const response = await fetch(`https://api.openverse.org/v1/images/?${params}`);
  if (response.status === 429) {
    throw new Error("Openverse image search limit reached. Try again later or add a photo manually.");
  }
  if (!response.ok) {
    throw new Error(`Image search failed (${response.status}). Please try again later.`);
  }

  const result = await response.json() as OpenverseResponse;
  const suggestions = (result.results ?? [])
    .filter((image) => image.license === "cc0" || image.license === "pdm")
    .filter((image) => image.url?.startsWith("https://") && image.foreign_landing_url?.startsWith("https://"))
    .map((image) => ({
      id: image.id,
      title: image.title?.trim() || "Untitled photo",
      creator: image.creator?.trim() || "Unknown creator",
      imageUrl: image.url!,
      sourceUrl: image.foreign_landing_url!,
      license: image.license!.toUpperCase(),
    }));

  cache.set(normalizedQuery, suggestions);
  return suggestions;
}
