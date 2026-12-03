// What doesn't fit a page goes on to the next: flow(), from sizes as the preview measures them.
import { describe, expect, it } from "vitest";
import { drawToFit, flow, pieceCount, pieces, textOf, type Flowed, type ItemSize, type PageSize } from "./flow";
import { paginate } from "./pages";
import type { Shown } from "./preview";
import type { RichNode } from "./types";

const paragraph = (text: string): RichNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const list = (type: "bulletList" | "orderedList", items: string[], attrs?: Record<string, unknown>): RichNode =>
  ({ type, attrs, content: items.map((item) => ({ type: "listItem", content: [paragraph(item)] })) });

const text = (id: string, content: RichNode[] = [paragraph(id)]): Shown => ({ kind: "text", id, content: { type: "doc", content } });
const heading = (id: string): Shown => ({ kind: "heading", id, text: id });
const image = (id: string): Shown => ({ kind: "image", id, url: null, caption: "", width: "full", ratio: 0.6 });
const grid = (rows: number) => ({ headers: ["No.", "Serial"], rows: Array.from({ length: rows }, (_, i) => [String(i + 1), `WD-${i}`]) });
const table = (id: string, rows: number): Shown => ({ kind: "table", id, caption: id, grid: grid(rows), emptyText: "None" });
const answer = (id: string, more: Partial<Extract<Shown, { kind: "answer" }>>): Shown => ({ kind: "answer", id, label: id, text: null, rich: null, rows: null, ...more });
const section = (id: string, blocks: Shown[], more: Partial<Extract<Shown, { kind: "section" }>> = {}): Shown =>
  ({ kind: "section", id, title: id, intro: null, newPage: false, numbered: true, landscape: false, blocks, ...more });
const cover: Shown = { kind: "cover", id: "cover", title: "Report", subtitle: "", facts: [], showLogo: true };

/** A page as measured: blocks one under another, each this tall, with this much between them. */
function column(room: number, heights: number[], gap = 0): PageSize {
  let y = 0;
  return {
    room,
    items: heights.map((height, i) => {
      const top = y + (i ? gap : 0);
      y = top + height;
      return { top, bottom: y };
    }),
  };
}

/** A block's table as measured: a caption or question, a header row and the rows, each this tall. */
function withRows(item: ItemSize, rows: number[], caption = 10, head = 10): ItemSize {
  let y = item.top + caption + head;
  return { ...item, table: { top: item.top + caption, head: y, rows: rows.map((height) => (y += height)) } };
}

/** A block's text as measured: pieces one under another, each this tall. */
function withPieces(item: ItemSize, heights: number[], label = 0): ItemSize {
  let y = item.top + label;
  return { ...item, pieces: heights.map((height) => ({ top: y, bottom: (y += height) })) };
}

/** What's on each page: blocks by ID, with the rows or pieces of one that's divided. */
const shape = (flowed: Flowed) => flowed.pages.map((page) => page.items.map((item) => (item.part ? `${item.block.id} ${item.part.from}-${item.part.to}` : item.block.id)));

describe("flowing onto further pages", () => {
  it("leaves pages alone when everything fits, or nothing was measured", () => {
    const paged = paginate([cover, section("a", [text("t1"), table("rows", 3)]), section("b", [text("t2")], { newPage: true })]);
    const sizes = [column(100, [80]), column(100, [20, 30, 50]), column(100, [20, 30])];
    sizes[1].items[2] = withRows(sizes[1].items[2], [10, 10, 10]);
    for (const flowed of [flow(paged, sizes), flow(paged), flow(paged, [null, undefined])]) {
      expect(shape(flowed)).toEqual([["cover"], ["a", "t1", "rows"], ["b", "t2"]]);
      expect(flowed.pages.map((page) => page.reason)).toEqual(paged.pages.map((page) => page.reason));
      expect(flowed.pages.every((page) => !page.continued && !page.over)).toBe(true);
      expect(flowed.pages.map((page) => page.cover)).toEqual([true, false, false]);
      expect(flowed.contents).toEqual(paged.contents);
    }
    // Something that ends just where the text area does fits.
    expect(shape(flow(paginate([text("a"), text("b")]), [column(100, [60, 40])]))).toEqual([["a", "b"]]);
  });

  it("moves a block that doesn't fit to the next page, with everything after it", () => {
    const paged = paginate([text("a"), text("b"), image("c"), text("d"), section("next", [text("e")], { newPage: true })]);
    const flowed = flow(paged, [column(100, [40, 40, 40, 10]), column(100, [20, 20])]);
    expect(shape(flowed)).toEqual([["a", "b"], ["c", "d"], ["next", "e"]]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["First page", "Continues page 1", "Section “next” starts a new page"]);
    expect(flowed.pages.map((page) => page.continued)).toEqual([false, true, false]);
    expect(flowed.pages.every((page) => !page.over)).toBe(true);
    // Each has a name of its own on its page.
    expect(flowed.pages.flatMap((page) => page.items.map((item) => item.key))).toEqual(["a", "b", "c", "d", "next", "e"]);
  });

  it("goes on over as many pages as it takes", () => {
    const blocks = Array.from({ length: 10 }, (_, i) => text(`t${i}`));
    const flowed = flow(paginate(blocks), [column(100, Array(10).fill(30))]);
    expect(shape(flowed)).toEqual([["t0", "t1", "t2"], ["t3", "t4", "t5"], ["t6", "t7", "t8"], ["t9"]]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["First page", "Continues page 1", "Continues page 2", "Continues page 3"]);
  });

  it("gives a block that starts a page the space it had above it", () => {
    // 10 between blocks: b ends at 100 and fits; c would end at 140. On its page c starts 10 down, and d at 50 ends at 90.
    const paged = paginate([text("a"), text("b"), text("c"), text("d"), text("e")]);
    expect(shape(flow(paged, [column(100, [60, 30, 30, 40, 5], 10)]))).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  it("continues a table by whole rows, over three pages", () => {
    const paged = paginate([text("intro"), table("disks", 20), text("after")]);
    const size = column(100, [20, 220, 30]);
    size.items[1] = withRows(size.items[1], Array(20).fill(10));
    const flowed = flow(paged, [size]);
    // 20 for the text, 20 for the caption and the header row, then six rows; after that the header row and nine rows a page.
    expect(shape(flowed)).toEqual([["intro", "disks 0-6"], ["disks 6-15"], ["disks 15-20", "after"]]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["First page", "Continues page 1", "Continues page 2"]);
    expect(flowed.pages.every((page) => !page.over)).toBe(true);
    // The first part is the block itself, the caption with it; the others have names of their own.
    expect(flowed.pages.map((page) => page.items.map((item) => item.key))).toEqual([["intro", "disks"], ["disks+6"], ["disks+15", "after"]]);
    // What follows the table is placed after its last rows: 60 down the last page, it fits only up to 40.
    const taller = column(100, [20, 220, 50]);
    taller.items[1] = withRows(taller.items[1], Array(20).fill(10));
    expect(shape(flow(paged, [taller]))).toEqual([["intro", "disks 0-6"], ["disks 6-15"], ["disks 15-20"], ["after"]]);
  });

  it("continues a repeating group's answer the same way, rows of different heights whole", () => {
    const paged = paginate([answer("disks", { rows: grid(6) })]);
    const size = column(100, [200]);
    size.items[0] = withRows(size.items[0], [30, 30, 40, 20, 50, 10]);
    // 20 above the rows, then 30 and 30; the header row, then 40 and 20; the header row, then 50 and 10.
    expect(shape(flow(paged, [size]))).toEqual([["disks 0-2"], ["disks 2-4"], ["disks 4-6"]]);
  });

  it("moves a table whole when not one row fits the rest of the page", () => {
    const paged = paginate([text("intro"), table("disks", 4)]);
    const size = column(100, [75, 60]);
    size.items[1] = withRows(size.items[1], Array(4).fill(10));
    expect(shape(flow(paged, [size]))).toEqual([["intro"], ["disks"]]);
    // A table with one row, or with none, is a block like any other.
    const one = column(100, [75, 30]);
    one.items[1] = withRows(one.items[1], [10]);
    expect(shape(flow(paginate([text("intro"), table("disks", 1)]), [one]))).toEqual([["intro"], ["disks"]]);
    expect(shape(flow(paginate([text("intro"), table("disks", 0)]), [column(100, [75, 30])]))).toEqual([["intro"], ["disks"]]);
  });

  it("never leaves a section's title or a heading last on a page", () => {
    // The heading fits, the text after it doesn't: both move.
    expect(shape(flow(paginate([text("a"), heading("h"), text("b")]), [column(100, [80, 15, 30])]))).toEqual([["a"], ["h", "b"]]);
    // A section's title and a heading under it move together with what follows them.
    const titles = paginate([text("a"), section("s", [heading("h"), image("i"), text("b")])]);
    expect(shape(flow(titles, [column(100, [60, 15, 15, 30, 10])]))).toEqual([["a"], ["s", "h", "i", "b"]]);
    // With a table after it, the title stays if the table's first row does.
    const rows = paginate([text("a"), heading("h"), table("disks", 5)]);
    const fits = column(100, [40, 15, 70]);
    fits.items[2] = withRows(fits.items[2], Array(5).fill(10));
    expect(shape(flow(rows, [fits]))).toEqual([["a", "h", "disks 0-2"], ["disks 2-5"]]);
    const not = column(100, [60, 15, 70]);
    not.items[2] = withRows(not.items[2], Array(5).fill(10));
    expect(shape(flow(rows, [not]))).toEqual([["a"], ["h", "disks"]]);
    // A heading that's last by the page rules has nothing to move on with.
    expect(shape(flow(paginate([text("a"), heading("h"), section("s", [text("b")], { newPage: true })]), [column(100, [80, 15]), column(100, [20, 20])]))).toEqual([["a", "h"], ["s", "b"]]);
  });

  it("leaves a block taller than a page on a page that runs over, and goes on after it", () => {
    const paged = paginate([text("a"), image("tall"), text("b"), text("c")]);
    const flowed = flow(paged, [column(100, [30, 150, 20, 20])]);
    expect(shape(flowed)).toEqual([["a"], ["tall"], ["b", "c"]]);
    expect(flowed.pages.map((page) => page.over)).toEqual([false, true, false]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["First page", "Continues page 1", "Continues page 2"]);
    // First on its page already, it stays there: nothing is moved on for ever.
    const first = flow(paginate([image("tall"), text("b")]), [column(100, [150, 20])]);
    expect(shape(first)).toEqual([["tall"], ["b"]]);
    expect(first.pages.map((page) => page.over)).toEqual([true, false]);
    // A title stays with it.
    const titled = flow(paginate([text("a"), heading("h"), image("tall"), text("b")]), [column(100, [30, 15, 150, 20])]);
    expect(shape(titled)).toEqual([["a"], ["h", "tall"], ["b"]]);
    expect(titled.pages.map((page) => page.over)).toEqual([false, true, false]);
    // However little room there is, every page takes something.
    const tiny = flow(paginate([heading("h"), text("a"), text("b")]), [column(5, [15, 30, 30])]);
    expect(shape(tiny)).toEqual([["h"], ["a"], ["b"]]);
    expect(tiny.pages.map((page) => page.over)).toEqual([true, true, true]);
  });

  it("breaks a run of titles longer than a page where the page ends", () => {
    const titles = Array.from({ length: 9 }, (_, i) => heading(`h${i}`));
    const flowed = flow(paginate([...titles, text("a")]), [column(100, [...Array(9).fill(30), 10])]);
    expect(shape(flowed)).toEqual([["h0", "h1", "h2"], ["h3", "h4", "h5"], ["h6", "h7", "h8", "a"]]);
    expect(flowed.pages.every((page) => !page.over)).toBe(true);
  });

  it("leaves a table row taller than a page on a page that runs over, under the header row", () => {
    const paged = paginate([table("disks", 4)]);
    const size = column(100, [220]);
    size.items[0] = withRows(size.items[0], [10, 150, 10, 30]);
    const flowed = flow(paged, [size]);
    expect(shape(flowed)).toEqual([["disks 0-1"], ["disks 1-2"], ["disks 2-4"]]);
    expect(flowed.pages.map((page) => page.over)).toEqual([false, true, false]);
  });

  it("moves a long text whole, and divides one taller than a page between its paragraphs and list items", () => {
    const long = text("long", [paragraph("one"), list("orderedList", ["two", "three", "four"]), paragraph("five")]);
    expect(pieceCount(textOf(long) ?? [])).toBe(5);
    const paged = paginate([text("a"), long, text("b")]);
    // Taller than what's left, not than a page: it moves whole.
    const moved = column(100, [30, 90, 5]);
    moved.items[1] = withPieces(moved.items[1], [20, 20, 20, 20, 10]);
    expect(shape(flow(paged, [moved]))).toEqual([["a"], ["long", "b"]]);
    // Taller than a page: as many pieces as fit stay, and the rest go on.
    const divided = column(100, [30, 200, 5]);
    divided.items[1] = withPieces(divided.items[1], [40, 40, 40, 40, 40]);
    const flowed = flow(paged, [divided]);
    expect(shape(flowed)).toEqual([["a", "long 0-1"], ["long 1-3"], ["long 3-5", "b"]]);
    expect(flowed.pages.every((page) => !page.over)).toBe(true);
    expect(flowed.pages.flatMap((page) => page.items.map((item) => item.key))).toEqual(["a", "long", "long+1", "long+3", "b"]);
    // Shorter than a page, but not under the heading it goes with: divided too, and nothing runs over.
    const titled = paginate([text("a"), heading("h"), long]);
    const under = column(100, [50, 15, 90]);
    under.items[2] = withPieces(under.items[2], [30, 20, 10, 10, 20]);
    const below = flow(titled, [under]);
    expect(shape(below)).toEqual([["a", "h", "long 0-1"], ["long 1-5"]]);
    expect(below.pages.every((page) => !page.over)).toBe(true);
    const top = column(100, [15, 90]);
    top.items[1] = withPieces(top.items[1], [30, 20, 10, 10, 20]);
    expect(shape(flow(paginate([heading("h"), long]), [top]))).toEqual([["h", "long 0-4"], ["long 4-5"]]);
    // An answer's long text too, its question with the first part.
    const asked = paginate([answer("notes", { rich: { type: "doc", content: [paragraph("one"), paragraph("two"), paragraph("three")] } })]);
    const notes = column(100, [200]);
    notes.items[0] = withPieces(notes.items[0], [60, 60, 60], 20);
    expect(shape(flow(asked, [notes]))).toEqual([["notes 0-1"], ["notes 1-2"], ["notes 2-3"]]);
  });

  it("leaves a text that can't be divided cleanly on a page that runs over", () => {
    // One paragraph taller than a page, between two that aren't.
    const paged = paginate([text("long", [paragraph("one"), paragraph("two"), paragraph("three")]), text("b")]);
    const size = column(100, [230, 10]);
    size.items[0] = withPieces(size.items[0], [40, 150, 40]);
    const flowed = flow(paged, [size]);
    expect(shape(flowed)).toEqual([["long 0-1"], ["long 1-2"], ["long 2-3", "b"]]);
    expect(flowed.pages.map((page) => page.over)).toEqual([false, true, false]);
    // A single paragraph, or pieces that aren't what the text holds: the whole text is one block.
    const one = flow(paginate([text("a"), text("long"), text("b")]), [column(100, [30, 150, 10])]);
    expect(shape(one)).toEqual([["a"], ["long"], ["b"]]);
    expect(one.pages.map((page) => page.over)).toEqual([false, true, false]);
    const odd = column(100, [230, 10]);
    odd.items[0] = withPieces(odd.items[0], [115, 115]);
    expect(shape(flow(paged, [odd]))).toEqual([["long"], ["b"]]);
    // A callout holds text too, and stays whole.
    const callout: Shown = { kind: "callout", id: "note", tone: "info", colour: null, title: "", content: { type: "doc", content: [paragraph("one"), paragraph("two")] } };
    const boxed = column(100, [150]);
    boxed.items[0] = withPieces(boxed.items[0], [75, 75]);
    expect(shape(flow(paginate([callout]), [boxed]))).toEqual([["note"]]);
  });

  it("gives the contents the pages the sections are on now", () => {
    const toc: Shown = { kind: "toc", id: "toc", title: "Contents", depth: 2 };
    const paged = paginate([
      cover,
      toc,
      section("a", [text("t1")]),
      section("b", [section("b1", [text("t2")])]),
      section("c", [text("t3")], { newPage: true }),
    ]);
    expect(paged.contents.map((entry) => entry.page)).toEqual([2, 2, 2, 3]);
    // Section b and what's in it don't fit page 2: its title moves on with them, and c starts page 4.
    const flowed = flow(paged, [column(100, [90]), column(100, [20, 15, 40, 15, 15, 40]), column(100, [15, 40])]);
    expect(shape(flowed)).toEqual([["cover"], ["toc", "a", "t1"], ["b", "b1", "t2"], ["c", "t3"]]);
    expect(flowed.contents).toEqual([
      { number: "1", title: "a", depth: 0, page: 2 },
      { number: "2", title: "b", depth: 0, page: 3 },
      { number: "2.1", title: "b1", depth: 1, page: 3 },
      { number: "3", title: "c", depth: 0, page: 4 },
    ]);
    // What the page rules gave isn't changed.
    expect(paged.contents.map((entry) => entry.page)).toEqual([2, 2, 2, 3]);
    // Contents for more pages than are drawn (a template's card shows the first only) keep the rest as they were.
    const first = flow({ pages: paged.pages.slice(0, 2), contents: paged.contents }, [column(100, [90]), column(100, [20, 15, 40, 15, 15, 40])]);
    expect(first.contents.map((entry) => entry.page)).toEqual([2, 3, 3, 3]);
  });

  it("continues a landscape page on landscape pages, each kind with its own room", () => {
    const paged = paginate([text("a"), section("wide", [text("w1"), text("w2"), text("w3")], { landscape: true }), text("b"), text("c")]);
    expect(paged.pages.map((page) => page.orientation)).toEqual(["portrait", "landscape", "portrait"]);
    const flowed = flow(paged, [column(100, [50]), column(60, [10, 30, 30, 30]), column(100, [70, 70])]);
    expect(shape(flowed)).toEqual([["a"], ["wide", "w1"], ["w2", "w3"], ["b"], ["c"]]);
    expect(flowed.pages.map((page) => page.orientation)).toEqual(["portrait", "landscape", "landscape", "portrait", "portrait"]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["First page", "Landscape section", "Continues page 2", "Back to portrait", "Continues page 4"]);
  });

  it("keeps the cover on a page of its own, running over if it must", () => {
    const paged = paginate([cover, text("a"), text("b")]);
    const flowed = flow(paged, [column(100, [130]), column(100, [60, 60])]);
    expect(shape(flowed)).toEqual([["cover"], ["a"], ["b"]]);
    expect(flowed.pages.map((page) => page.cover)).toEqual([true, false, false]);
    expect(flowed.pages.map((page) => page.over)).toEqual([true, false, false]);
    expect(flowed.pages.map((page) => page.reason)).toEqual(["Cover page", "First page", "Continues page 2"]);
  });

  it("leaves a page as it is when its sizes aren't its own", () => {
    const paged = paginate([text("a"), text("b"), section("s", [text("c"), text("d")], { newPage: true })]);
    // One block too few on the first page, no room on the second.
    expect(shape(flow(paged, [column(100, [150]), column(0, [10, 60, 60])]))).toEqual([["a", "b"], ["s", "c", "d"]]);
    // A table measured with other rows than it has now, with none, or where there is no table.
    const rows = column(100, [20, 150, 20]);
    rows.items[1] = withRows(rows.items[1], Array(13).fill(10));
    for (const blocks of [[text("a"), table("disks", 4), text("b")], [text("a"), table("disks", 0), text("b")], [text("a"), image("i"), text("b")]]) {
      const flowed = flow(paginate(blocks), [rows]);
      expect(flowed.pages.map((page) => page.items.length)).toEqual([3]);
      expect(flowed.pages[0].over).toBe(false);
    }
    expect(shape(flow(paginate([text("a"), table("disks", 4), text("b")]), [column(100, [20, 150, 20])]))).toEqual([["a", "disks", "b"]]);
  });
});

describe("a text's pieces", () => {
  const nodes = [paragraph("one"), list("bulletList", ["two", "three"]), { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "four" }] },
    list("orderedList", ["five", "six", "seven"], { start: 3 }), paragraph("eight")];

  it("are its paragraphs and headings, and each item of its lists", () => {
    expect(pieceCount(nodes)).toBe(8);
    expect(pieceCount([])).toBe(0);
    // Only what's drawn counts.
    expect(pieceCount([paragraph("one"), { type: "horizontalRule" }, { type: "bulletList" }])).toBe(1);
  });

  it("are given back whole when all are asked for", () => {
    expect(pieces(nodes, { from: 0, to: 8 })).toEqual(nodes);
  });

  it("divide a list between its items, a numbered one counting on", () => {
    expect(pieces(nodes, { from: 0, to: 2 })).toEqual([paragraph("one"), list("bulletList", ["two"])]);
    expect(pieces(nodes, { from: 2, to: 5 })).toEqual([list("bulletList", ["three"]), nodes[2], list("orderedList", ["five"], { start: 3 })]);
    expect(pieces(nodes, { from: 5, to: 8 })).toEqual([list("orderedList", ["six", "seven"], { start: 4 }), paragraph("eight")]);
    expect(pieces([list("orderedList", ["a", "b", "c"])], { from: 2, to: 3 })).toEqual([list("orderedList", ["c"], { start: 3 })]);
  });
});

describe("drawing until the pages hold", () => {
  const sizes = [column(100, [50, 60]), column(80, [30])];

  it("draws once when nothing runs over, or by no more than the slack", () => {
    for (const past of [[], [0, -12], [2, 1.5]]) {
      const drawn: PageSize[][] = [];
      drawToFit(sizes, (given) => (drawn.push(given), past), 2, 4);
      expect(drawn).toEqual([sizes]);
    }
  });

  it("gives every page less room by what ran over, and draws again", () => {
    const rooms: number[][] = [];
    // The pages are 5 taller drawn than they measured, and then 1 more.
    const runsOver = [[-20, 5, -3], [1, 0, 3], [0, 0, 0]];
    drawToFit(sizes, (given) => (rooms.push(given.map((page) => page.room)), runsOver[rooms.length - 1]), 2, 4);
    expect(rooms).toEqual([[100, 80], [95, 75], [92, 72]]);
    // The sizes it was given are left as they were.
    expect(sizes.map((page) => page.room)).toEqual([100, 80]);
  });

  it("stops after so many rounds, whatever happens", () => {
    let draws = 0;
    drawToFit(sizes, () => (draws++, [40]), 2, 4);
    expect(draws).toBe(4);
    draws = 0;
    drawToFit(sizes, () => (draws++, [40]), 2, 1);
    expect(draws).toBe(1);
  });
});
