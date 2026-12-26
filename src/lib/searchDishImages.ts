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

interface CommonsSearchResponse {
  pages?: {
    id: number;
    title: string;
    thumbnail?: { url: string };
  }[];
}

interface CommonsInfoResponse {
  query?: {
    pages?: Record<string, {
      pageid: number;
      title: string;
      imageinfo?: {
        thumburl?: string;
        descriptionurl?: string;
        extmetadata?: {
          LicenseShortName?: { value?: string };
          Artist?: { value?: string };
        };
      }[];
    }>;
  };
}

const cache = new Map<string, DishImageSuggestion[]>();
const COMMONS_HEADERS = { "Api-User-Agent": "RestaurantMenuImporter/1.0 (menu photo search)" };

function stripHtml(value: string | undefined): string {
  return (value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function searchWikimediaCommons(query: string): Promise<DishImageSuggestion[]> {
  const searchParams = new URLSearchParams({ q: query.trim(), limit: "12" });
  const searchResponse = await fetch(`https://commons.wikimedia.org/w/rest.php/v1/search/page?${searchParams}`, {
    headers: COMMONS_HEADERS,
  });
  if (!searchResponse.ok) throw new Error(`Wikimedia Commons search failed (${searchResponse.status}).`);
  const searchResult = await searchResponse.json() as CommonsSearchResponse;
  const pages = (searchResult.pages ?? []).filter((page) => page.title.startsWith("File:"));
  if (pages.length === 0) return [];

  const infoParams = new URLSearchParams({
    action: "query",
    pageids: pages.map((page) => page.id).join("|"),
    prop: "imageinfo",
    iiprop: "url|extmetadata",
    iiurlwidth: "400",
    format: "json",
    origin: "*",
  });
  const infoResponse = await fetch(`https://commons.wikimedia.org/w/api.php?${infoParams}`, {
    headers: COMMONS_HEADERS,
  });
  if (!infoResponse.ok) throw new Error(`Wikimedia Commons image details failed (${infoResponse.status}).`);
  const infoResult = await infoResponse.json() as CommonsInfoResponse;
  const suggestions = Object.values(infoResult.query?.pages ?? []).flatMap((page) => {
    const image = page.imageinfo?.[0];
    const license = image?.extmetadata?.LicenseShortName?.value?.trim() ?? "";
    const allowedLicense = /\bcc0\b|public domain/i.test(license);
    if (!allowedLicense || !image?.thumburl?.startsWith("https://") || !image.descriptionurl?.startsWith("https://")) {
      return [];
    }
    return [{
      id: `commons-${page.pageid}`,
      title: page.title.replace(/^File:/, "").replace(/_/g, " "),
      creator: stripHtml(image.extmetadata?.Artist?.value) || "Unknown creator",
      imageUrl: image.thumburl,
      sourceUrl: image.descriptionurl,
      license,
    }];
  });
  return suggestions.slice(0, 4);
}

export async function searchDishImages(query: string): Promise<DishImageSuggestion[]> {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];
  const cached = cache.get(normalizedQuery);
  if (cached) return cached;

  let openverseError = "Openverse returned no CC0 or public-domain photos.";
  try {
    const params = new URLSearchParams({
      q: query.trim(),
      license: "cc0,pdm",
      page_size: "4",
    });
    const response = await fetch(`https://api.openverse.org/v1/images/?${params}`);
    if (!response.ok) {
      openverseError = response.status === 429
        ? "Openverse image search limit reached."
        : `Openverse image search failed (${response.status}).`;
    } else {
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
      if (suggestions.length > 0) {
        cache.set(normalizedQuery, suggestions);
        return suggestions;
      }
    }
  } catch (error) {
    openverseError = error instanceof Error ? error.message : "Openverse image search failed.";
  }

  try {
    const commonsSuggestions = await searchWikimediaCommons(query);
    cache.set(normalizedQuery, commonsSuggestions);
    return commonsSuggestions;
  } catch (error) {
    const commonsError = error instanceof Error ? error.message : "Wikimedia Commons image search failed.";
    throw new Error(`${openverseError} ${commonsError} Try again later or add a photo manually.`);
  }
}
