export interface LocalFontEntry {
  filename: string;
  url: string;
  family: string;
  subfamily: string;
  weight: 400 | 700;
  style: "normal" | "italic";
  missingVnCount: number;
  size: number;
}

let cachedManifest: LocalFontEntry[] | null = null;
let manifestPromise: Promise<LocalFontEntry[]> | null = null;

/**
 * Fetches the list of local fonts under /public/fonts/vn/ dynamically via /api/fonts-manifest,
 * falling back to the static /fonts/vn/manifest.json on static-only hosts (e.g., Vercel).
 */
export async function fetchLocalFontsManifest(): Promise<LocalFontEntry[]> {
  if (cachedManifest) return cachedManifest;
  if (manifestPromise) return manifestPromise;

  manifestPromise = (async () => {
    for (const endpoint of ["/api/fonts-manifest", "/fonts/vn/manifest.json"]) {
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        if (!res.ok) continue;
        const data = await res.json();
        if (Array.isArray(data)) {
          cachedManifest = data.filter(
            (item): item is LocalFontEntry =>
              item &&
              typeof item.filename === "string" &&
              typeof item.url === "string" &&
              typeof item.family === "string"
          );
          return cachedManifest;
        }
      } catch {
        // Try fallback endpoint
      }
    }
    return [];
  })();

  const result = await manifestPromise;
  if (result.length === 0) manifestPromise = null;
  return result;
}

/**
 * Builds @font-face CSS rules pointing to complete Vietnamese fonts uploaded under /public/fonts/vn/.
 * Uses absolute URLs so they resolve cleanly inside sandboxed srcDoc preview iframes as well.
 */
export function buildLocalFontsCss(
  entries: LocalFontEntry[],
  embeddedSlots: Set<string> = new Set()
): { css: string; coveredFamilies: Set<string> } {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const coveredFamilies = new Set<string>();
  const rules: string[] = [];

  for (const entry of entries) {
    if (entry.missingVnCount > 0) continue;
    const lowerFam = entry.family.toLowerCase();
    coveredFamilies.add(lowerFam);

    const slotKey = `${lowerFam}|${entry.weight}|${entry.style}`;
    if (embeddedSlots.has(slotKey)) continue;

    const format = entry.filename.toLowerCase().endsWith(".otf") ? "opentype" : "truetype";
    const fontUrl = `${origin}${entry.url}`;
    const safeFamily = entry.family.replace(/"/g, '\\"');
    rules.push(
      `@font-face { font-family: "${safeFamily}"; font-weight: ${entry.weight}; font-style: ${entry.style}; font-display: swap; src: url("${fontUrl}") format("${format}"); }`
    );
  }

  return { css: rules.join("\n"), coveredFamilies };
}
