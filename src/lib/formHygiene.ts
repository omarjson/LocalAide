// Gives every text field a `name` and `autocomplete="off"` when the markup has
// none. LocalAide has no login or address forms, so the browser and password
// managers should not offer to fill them, and a named field is easier to test
// and to read in a screen reader's form list. Fields that set either attribute
// keep their own value.

const SKIP_TYPES = new Set(["checkbox", "radio", "range", "file", "color", "hidden", "submit", "button", "reset", "image"]);

export function fieldName(el: HTMLInputElement | HTMLTextAreaElement): string {
  const raw = el.id || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.type || "field";
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "field";
}

export function tidyField(el: Element): void {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return;
  if (el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) return;
  if (!el.hasAttribute("autocomplete")) el.setAttribute("autocomplete", "off");
  if (!el.hasAttribute("name")) el.setAttribute("name", fieldName(el));
}

function tidyTree(node: Node): void {
  if (!(node instanceof Element)) return;
  tidyField(node);
  node.querySelectorAll("input, textarea").forEach(tidyField);
}

/** Tidy the fields already in the page, then every field added later. */
export function watchForms(root: Document = document): void {
  tidyTree(root.documentElement);
  new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(tidyTree);
  }).observe(root.documentElement, { childList: true, subtree: true });
}
