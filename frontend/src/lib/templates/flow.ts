// What doesn't fit a page goes on to the next: the step after the page rules (pages.ts),
// for the preview. The pages are drawn and measured with everything a rule page holds
// in one column; flow() decides from those sizes what stays and what goes on, and the
// preview draws that and checks it (components/preview/PdfPages.svelte).
//
// A block that doesn't fit the rest of its page moves to the next, with all that
// follows it. A table goes on by whole rows, with its header row again on each page
// and its caption with its first part. A section's title or a heading is never the
// last thing on a page: it moves on with what follows it. A text that no page could
// hold whole, under the titles it goes with, is divided between its paragraphs and list
// items. What can't be divided and is taller than a page (an image, a callout, the
// signatures, one long paragraph, one table row), by itself or with the titles above
// it, stays on a page that runs over, and what follows it starts the next. A page
// always takes at least one thing, so nothing is moved on for ever.

import type { Contents, Page, Paged, Placed } from "./pages";
import type { Grid, Shown } from "./preview";
import type { RichNode } from "./types";

/** Where something starts and ends, down from the top of its page's text area. */
export interface Span {
  top: number;
  bottom: number;
}

/** A block as it was measured, with everything on its page in one column. */
export interface ItemSize extends Span {
  /** Its table, if it prints rows (the block's own, not one inside columns): where the table starts, where its header row ends and where each row ends. */
  table?: { top: number; head: number; rows: number[] };
  /** Its text, if it prints one that can be divided: each paragraph, heading and list item, in order. */
  pieces?: Span[];
}

/** A page as it was measured: the height of its text area, and each block on it. */
export interface PageSize {
  room: number;
  items: ItemSize[];
}

/** Which rows of a table, or which pieces of a text: from one up to another, which isn't included. */
export interface Part {
  from: number;
  to: number;
}

export interface FlowItem extends Placed {
  /** A name no other block or part on its page has. */
  key: string;
  /** Only this part of the block is on this page. */
  part?: Part;
}

export interface FlowPage extends Page {
  items: FlowItem[];
  /** It continues the page before it. */
  continued: boolean;
  /** Something on it is taller than the page and can't be divided, so it runs over. */
  over: boolean;
}

export interface Flowed {
  pages: FlowPage[];
  /** The contents, with the pages the sections are on now. */
  contents: Contents[];
}

/** The table a block prints, if it prints one. */
export function gridOf(block: Shown): Grid | null {
  return block.kind === "table" ? block.grid : block.kind === "answer" ? block.rows : null;
}

/** The text a block prints that can be divided between pages, if it prints one. */
export function textOf(block: Shown): RichNode[] | null {
  if (block.kind === "text") return block.content.content;
  return block.kind === "answer" && block.rich ? block.rich.content : null;
}

const isList = (node: RichNode) => node.type === "bulletList" || node.type === "orderedList";
const isPiece = (node: RichNode) => node.type === "paragraph" || node.type === "heading";

/** How many pieces a text divides into: each paragraph and heading, and each item of a list. */
export function pieceCount(nodes: RichNode[]): number {
  return nodes.reduce((n, node) => n + (isList(node) ? (node.content ?? []).filter((item) => item.type === "listItem").length : isPiece(node) ? 1 : 0), 0);
}

/** Some of a text's pieces, as text to draw. A numbered list that was divided counts on from where it stopped. */
export function pieces(nodes: RichNode[], part: Part): RichNode[] {
  const out: RichNode[] = [];
  let n = 0;
  for (const node of nodes) {
    if (isList(node)) {
      const items = node.content ?? [];
      const [from, to] = [Math.max(part.from - n, 0), Math.min(part.to - n, items.length)];
      if (from === 0 && to === items.length) out.push(node);
      else if (from < to) {
        const attrs = node.type === "orderedList" ? { ...node.attrs, start: Number(node.attrs?.start ?? 1) + from } : node.attrs;
        out.push({ ...node, attrs, content: items.slice(from, to) });
      }
      n += items.length;
    } else if (isPiece(node)) {
      if (n >= part.from && n < part.to) out.push(node);
      n++;
    }
  }
  return out;
}

// One thing that stays whole on a page: a block, a table's row or a text's piece.
interface Unit {
  /** Which block on the page, and which of its rows or pieces (0 when it isn't divided). */
  item: number;
  part: number;
  /** Where it ends, in the column the page was measured as. */
  bottom: number;
  /** A title, which is never the last thing on a page. */
  title: boolean;
  /** What a page that starts with it has above it: its table's header row, again. */
  head: number;
}

const isTitle = (block: Shown) => block.kind === "section" || block.kind === "heading";

// A page's units, or null when its sizes were taken with other rows in a table than it
// has now: they are another page's sizes then.
function unitsOf(page: Page, size: PageSize): Unit[] | null {
  const units: Unit[] = [];
  // Where a page would start that began with the titles just above the block in hand.
  let titlesFrom = 0;
  for (const [item, placed] of page.items.entries()) {
    const { block } = placed;
    const measured = size.items[item];
    const rows = gridOf(block)?.rows.length ?? 0;
    const { table } = measured;
    if ((table?.rows.length ?? 0) !== rows) return null;
    const text = textOf(block);
    const parts = measured.pieces ?? [];
    if (table && rows > 1) {
      // The first row has the caption or the question and the header row with it.
      table.rows.forEach((bottom, part) => units.push({ item, part, bottom: part === rows - 1 ? measured.bottom : bottom, title: false, head: part ? table.head - table.top : 0 }));
    } else if (text && parts.length > 1 && parts.length === pieceCount(text) && measured.bottom - titlesFrom > size.room) {
      // A text is divided only if no page could hold it whole, under the titles it goes with.
      parts.forEach((piece, part) => units.push({ item, part, bottom: part === parts.length - 1 ? measured.bottom : piece.bottom, title: false, head: 0 }));
    } else {
      units.push({ item, part: 0, bottom: measured.bottom, title: isTitle(block), head: 0 });
    }
    if (!isTitle(block)) titlesFrom = measured.bottom;
  }
  return units;
}

// Which units each page gets. A page that starts further down the column starts where
// the unit before ended, so what's first on it keeps the space it had above it: never
// less room than it needs, as the space between two blocks is the larger of their
// margins. A table's later rows have the header row above them instead.
function cut(units: Unit[], room: number): { from: number; to: number; over: boolean }[] {
  const pages: { from: number; to: number; over: boolean }[] = [];
  let from = 0;
  let start = 0;
  while (from < units.length) {
    let to = from;
    while (to < units.length && units[to].bottom - start <= room) to++;
    let over = false;
    if (to < units.length) {
      // Titles just before what doesn't fit go on with it.
      let moved = to;
      while (moved > from && units[moved - 1].title) moved--;
      if (moved > from) to = moved;
      else if (to === from || !units[to].title) {
        // With nothing before it on the page, or only its titles, it stays, and the page runs over.
        over = true;
        to++;
      }
      // Otherwise the page holds nothing but titles, and this is one more: it starts the next.
    }
    pages.push({ from, to, over });
    if (to < units.length) start = units[to - 1].bottom - units[to].head;
    from = to;
  }
  return pages;
}

/**
 * The pages with what doesn't fit them continued on pages of their own, from how the
 * page rules' pages measured (one size for each page, in order). A page with no size,
 * or one that doesn't match it, stays as it is. The contents get the new page numbers.
 */
export function flow(paged: Paged, sizes: (PageSize | null | undefined)[] = []): Flowed {
  const pages: FlowPage[] = [];
  paged.pages.forEach((page, p) => {
    const size = sizes[p];
    const units = size && size.room > 0 && size.items.length === page.items.length ? unitsOf(page, size) : null;
    if (!size || !units) {
      pages.push({ ...page, items: page.items.map((placed) => ({ ...placed, key: placed.block.id })), continued: false, over: false });
      return;
    }
    cut(units, size.room).forEach(({ from, to, over }, n) => {
      const items: FlowItem[] = [];
      for (let u = from; u < to; ) {
        const { item } = units[u];
        let next = u;
        while (next < to && units[next].item === item) next++;
        const placed = page.items[item];
        const part = { from: units[u].part, to: units[next - 1].part + 1 };
        const whole = part.from === 0 && (next === units.length || units[next].item !== item);
        items.push(whole ? { ...placed, key: placed.block.id } : { ...placed, key: part.from ? `${placed.block.id}+${part.from}` : placed.block.id, part });
        u = next;
      }
      pages.push({ ...page, cover: page.cover && n === 0, items, reason: n ? `Continues page ${pages.length}` : page.reason, continued: n > 0, over });
    });
  });
  // The page rules listed the sections in the order they're placed.
  const contents = paged.contents.map((entry) => ({ ...entry }));
  let section = 0;
  pages.forEach((page, p) => {
    for (const item of page.items) {
      if (item.block.kind === "section" && section < contents.length) contents[section++].page = p + 1;
    }
  });
  return { pages, contents };
}

/**
 * Draws pages from their sizes until none runs over that shouldn't. `draw` draws them
 * from the sizes it's given and tells how far past its foot each page then ends, leaving
 * out the pages that hold something taller than a page. Sizes can be a little off (the
 * parts of a table are tables of their own), so when a page runs over by more than
 * `slack`, every page gets that much less room and they're drawn again: `rounds` times
 * at most, however it goes.
 */
export function drawToFit(sizes: PageSize[], draw: (sizes: PageSize[]) => number[], slack: number, rounds: number): void {
  for (let round = 1; ; round++) {
    const worst = Math.max(0, ...draw(sizes));
    if (worst <= slack || round >= rounds) return;
    sizes = sizes.map((page) => ({ ...page, room: page.room - worst }));
  }
}
