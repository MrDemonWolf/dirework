/**
 * A small scanner for the docs export's HTML (87-docs-export reads every page with it, no
 * browser and no parser dependency). The files are Next's own output, so start tags with
 * quoted attributes and character references are all it has to understand. Script and style
 * bodies are blanked first (`markup`), so a string inside the RSC payload is never read as a
 * tag, and inline SVG is dropped where its own <title> would count as the document's.
 */

/** One start tag: its lowercase name and its attributes, values decoded. */
export interface Tag {
  name: string;
  attrs: Map<string, string>;
}

/** An element with no element of the same name inside it (a, h1, main, title): its start tag and inner HTML. */
export interface HtmlElement extends Tag {
  inner: string;
}

const NAMED_REFERENCES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Text with its character references (`&amp;`, `&#x27;`, `&#39;`) decoded. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref.startsWith("#")) {
      const hex = ref[1] === "x" || ref[1] === "X";
      const code = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_REFERENCES[ref.toLowerCase()] ?? whole;
  });
}

/** The document with every <script> and <style> body blanked; the tags (and `src`) stay. */
export function markup(html: string): string {
  return html.replace(/<(script|style)\b([^>]*)>[\s\S]*?<\/\1\s*>/gi, "<$1$2></$1>");
}

/** The document without inline SVG, whose <title> and <a> belong to the drawing. */
export function withoutSvg(html: string): string {
  return html.replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, "");
}

// A start tag: name, then anything up to the `>` that isn't inside a quoted value.
const START_TAG = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const [, name = "", double, single, bare] of source.matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase();
    if (!attrs.has(key)) attrs.set(key, decodeEntities(double ?? single ?? bare ?? ""));
  }
  return attrs;
}

/** Every start tag in `html` (pass it through `markup` first), or only those named `name`. */
export function startTags(html: string, name?: string): Tag[] {
  const tags: Tag[] = [];
  for (const [, tagName = "", source = ""] of html.matchAll(START_TAG)) {
    const lower = tagName.toLowerCase();
    if (name && lower !== name) continue;
    tags.push({ name: lower, attrs: parseAttributes(source) });
  }
  return tags;
}

/** Every `name` element with its inner HTML. Only for elements that never nest in themselves. */
export function elements(html: string, name: string): HtmlElement[] {
  const pattern = new RegExp(
    `<${name}\\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\\s\\S]*?)</${name}\\s*>`,
    "gi",
  );
  return [...html.matchAll(pattern)].map(([, source = "", inner = ""]) => ({
    name,
    attrs: parseAttributes(source),
    inner,
  }));
}

/** The visible text of an HTML fragment: tags removed, references decoded, spaces collapsed. */
export function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Every `id` in the document: the fragments a link into it can name. */
export function idsOf(html: string): Set<string> {
  const ids = new Set<string>();
  for (const tag of startTags(html)) {
    const id = tag.attrs.get("id");
    if (id) ids.add(id);
  }
  return ids;
}
