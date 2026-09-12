/**
 * SINZO storefront is a Next.js App Router site. Product pages embed a fully
 * structured RSC flight payload (price, comparePrice, variants[], images[],
 * sizeChartImage). We parse that structured payload instead of scraping DOM
 * markup, so the data we get is exactly what the store's own backend returned.
 */

/** Reassemble the RSC flight stream from the inline self.__next_f.push() calls. */
export function extractFlight(html: string): string {
  const out: string[] = [];
  const re = /self\.__next_f\.push\(\s*(\[[\s\S]*?\])\s*\)\s*(?:<\/script>|;)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const arr = JSON.parse(m[1]) as unknown[];
      if (arr.length > 1 && typeof arr[1] === 'string') out.push(arr[1]);
    } catch {
      /* skip malformed chunk */
    }
  }
  return out.join('');
}

/** Read a balanced JSON object starting at the '{' at `start`. */
export function readObject(text: string, start: number): string | null {
  if (text[start] !== '{') return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Find the value of `"<key>":{...}` and JSON.parse it. */
export function findObjectByKey<T = Record<string, unknown>>(text: string, key: string): T | null {
  const needle = `"${key}":{`;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    const raw = readObject(text, idx + needle.length - 1);
    if (raw) {
      try {
        return JSON.parse(raw) as T;
      } catch {
        /* try the next occurrence */
      }
    }
    idx = text.indexOf(needle, idx + needle.length);
  }
  return null;
}

/** Find a scalar string value for `"<key>":"..."` or `"<key>":null`. */
export function findStringByKey(text: string, key: string): string | null {
  const re = new RegExp(`"${key}":\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|null)`);
  const m = re.exec(text);
  if (!m) return null;
  if (m[1] === undefined) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return m[1];
  }
}
