<script lang="ts" module>
  import { contrast } from "#lib/colours.js";

  /** The text colour for a custom fill: Midnat or white, whichever reads better. */
  export function inkFor(fill: string): { ink: string; ratio: number } {
    const dark = contrast("#0F1B2D", fill);
    const light = contrast("#FFFFFF", fill);
    return dark >= light ? { ink: "#0F1B2D", ratio: dark } : { ink: "#FFFFFF", ratio: light };
  }

  /** What was dropped on a page: a block moved there, or a new one from the palette. */
  export type Dropped = { move: string } | { add: string };
  /** Where: after a block, first in a section, before a block, or (null) at the end of the PDF. */
  export type DropAt = { after: string } | { first: string } | { before: string } | null;
</script>

<script lang="ts">
  import { flushSync, onDestroy, untrack } from "svelte";
  import { dndzone, type DndEvent } from "svelte-dnd-action";
  import { DRAG_OPTIONS, dragLook, Hooks, whileDragging } from "#lib/components/builder/drag.svelte.js";
  import type { Dragged } from "#lib/components/builder/Palette.svelte";
  import { sized } from "#lib/components/preview/pictures.js";
  import { BLOCK_TYPES } from "#lib/templates/blocks.js";
  import type { BlockKind } from "#lib/templates/types.js";
  import { FONT_STACKS, plainLook, pointsToCqi, textKey, type PageLook } from "#lib/reportStyles/look.js";
  import { colourOf, TONE_NAMES, type Element, type PageName } from "#lib/reportStyles/resolve.js";
  import { drawToFit, flow, pieces, type FlowItem, type ItemSize, type PageSize, type Part, type Span } from "#lib/templates/flow.js";
  import { drawPhoto, isLocalPhoto } from "#lib/templates/localPhotos.js";
  import type { Paged, Placed } from "#lib/templates/pages.js";
  import { sampleContext, type Grid, type Shown } from "#lib/templates/preview.js";
  import RichView from "./RichView.svelte";

  // The PDF's pages, as A4 sheets that scale with the space they have. The page rules
  // (pages.ts) decide what starts a page, and what doesn't fit a page goes on to pages
  // that continue it (flow.ts), from how the pages measure here. Only what can't be
  // divided and is taller than a page is left on a page flagged as running over. Drawn
  // in the report's style (its colours, fonts, margins and page designs) whatever the
  // app's theme: the cover's design on the cover, the first page's on the first page
  // after it, the other pages' on the rest, each placing the logos, the report number,
  // the classification and "Page X of Y" around the text. The art behind the report's
  // first page and behind the rest comes from the customer's background or the style.
  // DRAFT runs across every page until the report is signed.
  let {
    paged,
    look = plainLook(),
    reportNumber = "INC-2026-0142",
    classification = "TLP:AMBER",
    company = "Nordlys IT ApS",
    language = "en",
    selected = null,
    unsigned = false,
    clipped = false,
    onselect,
    onplace,
  }: {
    paged: Paged;
    look?: PageLook;
    reportNumber?: string;
    classification?: string;
    company?: string;
    language?: "en" | "da";
    selected?: string | null;
    /**
     * A real report that nobody has signed yet: where its technician, its reviewer and
     * the company will sign says "Not signed", as a signature question not signed yet
     * does. Left out, those places show the sample's signers, as the builder wants.
     */
    unsigned?: boolean;
    /** A small picture of the pages: what doesn't fit one is cut off at its foot, and not continued. */
    clipped?: boolean;
    onselect?: (id: string) => void;
    /** Given, blocks can be dragged on the pages, and the palette's dropped onto them. */
    onplace?: (dropped: Dropped, at: DropAt) => void;
  } = $props();

  // Who signs in the sample, and when: in the PDF, the signers' own signatures.
  // The sample report's author and reviewer, as its text names them. A signature
  // question is no sample: it prints the name typed in the form and when it was confirmed.
  const SAMPLE = sampleContext();
  const SAMPLE_SIGNERS = { technician: String(SAMPLE.author.display_name), reviewer: String(SAMPLE.reviewer.display_name) };
  const signedOn = $derived(
    new Intl.DateTimeFormat(language === "da" ? "da-DK" : "en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date("2026-10-24T09:30:00Z")),
  );

  const signedWord = $derived(language === "da" ? "underskrevet" : "signed");

  const base = (id: string) => id.split("~")[0];

  // Each page's body is a list to drag blocks in. While something is dragged, a page
  // shows the drag library's order, with its placeholder in it; once it's dropped, the
  // blocks around it say where it goes in the layout, and the pages are worked out anew.
  type OnPage = { id: string; placed: FlowItem };
  /** A block as a page has it: all of it, or the part that's on that page. */
  type Drawn = Placed & { part?: Part };
  type Entry = OnPage | Dragged;
  let dragging = $state.raw<Record<number, Entry[]>>({});
  const busy = $derived(Object.keys(dragging).length > 0);

  // What doesn't fit a page goes on to the next. The pages are drawn by the page rules
  // alone and measured so, everything a page holds in one column; flow() decides from
  // those sizes what goes where; that is drawn, and checked. The sizes are kept: pages
  // worked out anew are drawn with them straight away, and measured again only if
  // something on them has changed place.
  let root = $state<HTMLElement>();
  let known = $state.raw<{ sizes: PageSize[]; columns: Record<string, number[]> } | null>(null);
  let measuring = $state(false);
  let over = $state.raw<boolean[]>([]);
  // Pages worked out anew while something is dragged wait for the drop: a page gone
  // from under the drag would never hear that it ended.
  let held = $state.raw<Paged | null>(null);
  $effect(() => {
    if (!busy) held = paged;
  });
  const source = $derived(busy && held ? held : paged);
  const drawn = $derived(clipped || measuring || !known ? flow(source) : flow(source, known.sizes));
  const total = $derived(drawn.pages.length);

  const entriesOf = (p: number): Entry[] => dragging[p] ?? drawn.pages[p].items.map((placed) => ({ id: placed.key, placed }));

  function consider(p: number, event: CustomEvent<DndEvent<Entry>>) {
    const { [p]: _was, ...others } = dragging;
    const shown = whileDragging(event.detail.items, (drawn.pages[p]?.items ?? []).map((placed) => ({ id: placed.key })));
    dragging = shown ? { ...others, [p]: shown } : others;
  }

  const hooks = new Hooks();
  const carried = dragLook<Entry>((e) => {
    if ("palette" in e) return e.label;
    const b = e.placed.block as { kind: string; title?: string };
    return `${BLOCK_TYPES[b.kind as BlockKind]?.label ?? "Block"}${b.title ? `: ${b.title}` : ""}`;
  });
  // Each page's list: what the drag library is given.
  function zoneOf(p: number) {
    hooks.watch();
    // Pages only to look at are no stop for the keyboard.
    return { items: entriesOf(p), type: onplace ? "blocks" : "pages", dragDisabled: !onplace, dropFromOthersDisabled: !onplace, zoneTabIndex: onplace ? 0 : -1,
      flipDurationMs: 150, dropTargetClasses: ["dropping"], dropTargetStyle: {}, transformDraggedElement: carried, ...DRAG_OPTIONS };
  }

  function finalize(p: number, event: CustomEvent<DndEvent<Entry>>) {
    // The page as it was while this was dragged: with the drag over, it may be drawn anew.
    const before = (drawn.pages[p]?.items ?? []).map((placed) => placed.key);
    const { [p]: _done, ...rest } = dragging;
    dragging = rest;
    hooks.again();
    // Sizes that changed while it was dragged weren't looked at.
    lookAgain();
    const items = event.detail.items;
    const k = items.findIndex((e) => e.id === event.detail.info.id);
    // The page it left, or dropped back where it was: nothing to do here.
    if (k < 0 || !onplace) return;
    if (items.length === before.length && items.every((e, i) => e.id === before[i])) return;
    const dropped = items[k];
    const prev = items[k - 1] as OnPage | undefined;
    const next = items[k + 1] as OnPage | undefined;
    const blockOf = (entry: OnPage) => base(entry.placed.block.id);
    // The rest of a table or a text continued from the page before is one block with
    // its start: nothing goes into it, so what's dropped above it goes after it.
    const at: DropAt = prev
      ? prev.placed.block.kind === "section" ? { first: blockOf(prev) } : { after: blockOf(prev) }
      : next ? (next.placed.part?.from ? { after: blockOf(next) } : { before: blockOf(next) }) : null;
    onplace("palette" in dropped ? { add: dropped.kind } : { move: blockOf(dropped) }, at);
  }

  // A page's text area: where it starts on the screen, and how tall it is. What's cut
  // off at its foot can still be scrolled to (by the keyboard's focus, or a selection).
  const bodies = () => [...(root?.querySelectorAll<HTMLElement>(":scope > .sheet > .paper > .body") ?? [])];
  function area(body: HTMLElement) {
    const box = body.getBoundingClientRect();
    const style = getComputedStyle(body);
    const [above, below] = [parseFloat(style.paddingTop) || 0, parseFloat(style.paddingBottom) || 0];
    return { top: box.top + above - body.scrollTop, room: box.height - above - below };
  }

  // The pages as drawn, measured: each block, a table's header row and rows, a text's
  // paragraphs and list items, and the widths of a table's columns, as shares of it.
  // Positions, not heights: the space between two blocks is part of what a page holds.
  function measure(): { sizes: PageSize[]; columns: Record<string, number[]> } | null {
    const all = bodies();
    if (all.length !== drawn.pages.length) return null;
    const columns: Record<string, number[]> = {};
    const sizes: PageSize[] = [];
    for (const [p, body] of all.entries()) {
      const { top, room } = area(body);
      const items = drawn.pages[p].items;
      if (!(room > 0) || body.children.length !== items.length) return null;
      const span = (el: { getBoundingClientRect(): DOMRect }): Span => {
        const box = el.getBoundingClientRect();
        return { top: box.top - top, bottom: box.bottom - top };
      };
      sizes.push({
        room,
        items: [...body.children].map((el, i) => {
          const size: ItemSize = span(el);
          const table = el.querySelector<HTMLTableElement>(":scope > .answer > table, :scope > .grid-figure > table");
          const width = table?.getBoundingClientRect().width;
          if (table?.tHead && table.tBodies[0] && width) {
            size.table = { top: span(table).top, head: span(table.tHead).bottom, rows: [...table.tBodies[0].rows].map((row) => span(row).bottom) };
            columns[items[i].block.id] = [...(table.tHead.rows[0]?.cells ?? [])].map((cell) => cell.getBoundingClientRect().width / width);
          }
          const text = el.querySelector(":scope > .pieces, :scope > .answer > .pieces");
          if (text) size.pieces = [...text.children].flatMap((child) => (child.matches("ul, ol") ? [...child.children] : [child])).map(span);
          return size;
        }),
      });
    }
    return { sizes, columns };
  }

  /** How far past the foot of its text area each page's last block ends. Its margin doesn't count. */
  function past(): number[] {
    return bodies().map((body) => {
      const { top, room } = area(body);
      return body.lastElementChild ? body.lastElementChild.getBoundingClientRect().bottom - top - room : 0;
    });
  }

  /** Where everything on the pages is, in whole pixels: to tell whether anything has changed place since. */
  function placesNow(): string {
    return bodies().map((body) => [body.clientWidth, body.clientHeight, ...[...body.children].flatMap((el) => [(el as HTMLElement).offsetTop, (el as HTMLElement).offsetHeight])].join(" ")).join("|");
  }

  const FITS = 0.5; // What ends this little past the foot of the text area still fits: sizes are fractions of pixels.
  const OVER = 2; // Further past it than this, a page runs over.
  const ROUNDS = 4; // How many times the pages are drawn and checked before they're left as they are.
  const AGAIN = 40; // How many times sizes that change by themselves get the same pages settled again.
  const AGAIN_MS = 120;

  let wanted = $state(0);
  let answered = 0;
  let asked: string[] = [];
  let places = "";
  let settledAt = { width: 0, height: 0 };
  let observer: ResizeObserver | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;

  // Settles the pages: all at once, before the browser paints, so nothing of it is seen.
  // If nothing has changed place since the sizes were taken, they still hold. Otherwise
  // the pages are measured as the page rules give them, and drawn again from what was
  // measured until they hold, a few times at most (drawToFit).
  function settle() {
    const pages = root;
    if (!pages || busy || wanted === answered) return;
    answered = wanted;
    // Kept at its height meanwhile: the pages can be fewer for a moment, and a shorter
    // list would move what the reader has scrolled to.
    if (settledAt.height) pages.style.setProperty("min-height", `${settledAt.height}px`);
    try {
      if (!clipped && (!known || placesNow() !== places)) {
        measuring = true;
        flushSync();
        const measured = measure();
        if (!measured) known = null;
        else {
          const draw = (sizes: PageSize[]) => {
            known = { sizes, columns: measured.columns };
            measuring = false;
            flushSync();
            return past().filter((_, p) => !drawn.pages[p]?.over);
          };
          drawToFit(measured.sizes.map((page) => ({ ...page, room: page.room + FITS })), draw, OVER, ROUNDS);
        }
      }
    } finally {
      measuring = false;
      flushSync();
      pages.style.removeProperty("min-height");
    }
    over = past().map((by) => by > OVER);
    watch(pages);
  }

  // Watches every block and page for a change of size, and notes how things are now.
  function watch(pages: HTMLElement) {
    observer ??= new ResizeObserver(lookAgain);
    observer.disconnect();
    for (const body of bodies()) {
      observer.observe(body);
      for (const el of body.children) observer.observe(el);
    }
    places = placesNow();
    const box = pages.getBoundingClientRect();
    settledAt = { width: box.width, height: box.height };
  }

  // Something changed size by itself: a picture or a font arrived, or the window is
  // another width. A moment later, if anything has changed place, the pages are settled
  // again. Not when they have been settled from this very state before, at this width
  // and with these pages (and not for ever): something that never comes to rest can't
  // keep the pages moving.
  function lookAgain() {
    clearTimeout(later);
    later = setTimeout(() => {
      const now = placesNow();
      if (!root || busy || now === places) return;
      if (Math.abs(root.getBoundingClientRect().width - settledAt.width) > 0.5) asked = [];
      if (asked.includes(now) || asked.length >= AGAIN) {
        over = past().map((by) => by > OVER);
        return;
      }
      asked.push(now);
      wanted++;
    }, AGAIN_MS);
  }

  $effect(() => {
    // Everything that can change how much room things take.
    void [paged, look, language, reportNumber, classification, company, unsigned, clipped];
    untrack(() => {
      asked = [];
      wanted++;
    });
  });
  // Not while something is dragged: the lists are the drag library's then. And once
  // the page is drawn, outside any effect, so the pages can be drawn again in between.
  $effect(() => {
    if (wanted !== answered && !busy && root) queueMicrotask(settle);
  });
  onDestroy(() => {
    observer?.disconnect();
    clearTimeout(later);
  });

  // Which page design a sheet carries: the cover's, the first page's (the first sheet
  // after any cover) or the other pages'.
  const firstBody = $derived(drawn.pages.findIndex((page) => !page.cover));
  function designOf(index: number): PageName {
    return drawn.pages[index].cover ? "cover" : index === firstBody ? "first" : "other";
  }

  function pageNumber(index: number): string {
    return language === "da" ? `Side ${index + 1} af ${total}` : `Page ${index + 1} of ${total}`;
  }

  function words(e: Element, page: PageName, index: number): string {
    switch (e.kind) {
      case "text":
        return look.texts[textKey(page, e.id)] ?? e.text;
      case "page_number":
        return pageNumber(index);
      case "classification":
        return classification;
      case "report_number":
        return reportNumber;
      default:
        return "";
    }
  }

  // The style's values as custom properties on the pages, set through the CSSOM so the
  // strict Content-Security-Policy needs no inline styles.
  function dress(node: HTMLElement, current: PageLook) {
    const apply = (l: PageLook) => {
      const { style } = l;
      const set = (name: string, value: string) => node.style.setProperty(name, value);
      set("--r-text", style.colours.text);
      set("--r-muted", style.colours.muted);
      set("--r-heading", style.colours.heading);
      set("--r-accent", style.colours.accent);
      set("--r-link", style.colours.link);
      set("--r-line", style.colours.line);
      set("--r-head", style.colours.table_head);
      set("--r-head-ink", style.colours.table_head_text);
      set("--r-classification", style.colours.classification);
      for (const tone of TONE_NAMES) {
        set(`--r-${tone}-fill`, style.tones[tone].fill);
        set(`--r-${tone}-ink`, style.tones[tone].ink);
      }
      set("--r-font-heading", FONT_STACKS[style.fonts.heading]);
      set("--r-font-body", FONT_STACKS[style.fonts.body]);
      set("--r-size", `${pointsToCqi(style.sizes.body)}cqi`);
      set("--r-size-landscape", `${pointsToCqi(style.sizes.body, 297)}cqi`);
      set("--r-title", `${style.sizes.title / style.sizes.body}em`);
      set("--m-top", String(l.margins.top));
      set("--m-bottom", String(l.margins.bottom));
      set("--m-left", String(l.margins.left));
      set("--m-right", String(l.margins.right));
    };
    apply(current);
    return { update: apply };
  }

  // An element of a page design: where it sits, in shares of the page, and how it's drawn.
  function place(node: HTMLElement, e: Element) {
    const apply = (el: Element) => {
      const set = (name: string, value: string) => node.style.setProperty(name, value);
      set("left", `${(el.x / 210) * 100}%`);
      set("top", `${(el.y / 297) * 100}%`);
      set("width", `${(el.w / 210) * 100}%`);
      set("height", `${(el.h / 297) * 100}%`);
      set("font-family", FONT_STACKS[el.font === "heading" ? look.style.fonts.heading : el.font === "mono" ? "plex-mono" : look.style.fonts.body]);
      set("font-size", `${pointsToCqi(el.size)}cqi`);
      set("font-weight", el.weight === "bold" ? "600" : "400");
      set("color", colourOf(look.style, el.colour));
      set("text-align", el.align);
      set("justify-content", { left: "flex-start", center: "center", right: "flex-end" }[el.align]);
      if (el.kind === "box") {
        set("background", el.fill ? colourOf(look.style, el.fill) : "transparent");
        set("border", el.stroke && el.stroke_width ? `${(el.stroke_width / 210) * 100}cqi solid ${colourOf(look.style, el.stroke)}` : "none");
        set("border-radius", `${(el.radius / 210) * 100}cqi`);
      }
    };
    apply(e);
    return { update: apply };
  }

  // Clicking a block on a page chooses it: a shortcut for the mouse, beside the
  // outline, which is the way to choose one with the keyboard.
  function choose(node: HTMLElement) {
    const click = (event: MouseEvent) => {
      const block = (event.target as HTMLElement).closest<HTMLElement>("[data-block]");
      if (!block?.dataset.block || !onselect) return;
      // Out of any field typed in before: keys such as Delete are for the block now.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onselect(block.dataset.block);
    };
    node.addEventListener("click", click);
    return { destroy: () => node.removeEventListener("click", click) };
  }

  function paint(node: HTMLElement, colour: string | null) {
    const apply = (value: string | null) => {
      if (value) {
        node.style.setProperty("--fill", value);
        node.style.setProperty("--ink", inkFor(value).ink);
      } else {
        node.style.removeProperty("--fill");
        node.style.removeProperty("--ink");
      }
    };
    apply(colour);
    return { update: apply };
  }

  // A column of a table drawn in parts: as wide a share of the table as it was whole.
  function wide(node: HTMLElement, share: number) {
    const apply = (value: number) => node.style.setProperty("width", `${value * 100}%`);
    apply(share);
    return { update: apply };
  }

  function widthOf(node: HTMLElement, settings: { width: string; ratio: number }) {
    const apply = (s: { width: string; ratio: number }) => {
      const share = { full: 100, two_thirds: 66.7, half: 50, third: 33.3 }[s.width] ?? 100;
      // At most about 40% of the page's height.
      const most = (0.4 * 297) / 210 / Math.max(s.ratio, 0.01) * 100;
      node.style.setProperty("--share", `${Math.min(share, most)}%`);
      node.style.setProperty("--ratio", String(s.ratio));
    };
    apply(settings);
    return { update: apply };
  }
</script>

{#snippet grid(g: Grid, empty = "", part: Part | undefined = undefined, id = "")}
  {#if g.rows.length}
    <!-- A table continued over pages: each part has the header row, and the columns the widths they had with every row in one table. -->
    {@const shares = part && known?.columns[id]?.length === g.headers.length ? known.columns[id] : null}
    <table class:parted={!!shares}>
      {#if shares}<colgroup>{#each shares as share, i (i)}<col use:wide={share} />{/each}</colgroup>{/if}
      <thead><tr>{#each g.headers as h, i (i)}<th>{h}</th>{/each}</tr></thead>
      <tbody>{#each part ? g.rows.slice(part.from, part.to) : g.rows as row, r (r)}<tr>{#each row as cell, c (c)}<td>{cell}</td>{/each}</tr>{/each}</tbody>
    </table>
  {:else}
    <p class="muted">{empty}</p>
  {/if}
{/snippet}

{#snippet block(b: Shown, placed: Drawn | null)}
  <!-- Only part of it, when the rest is on other pages: some rows of its table, or some paragraphs of its text. -->
  {@const part = placed?.part}
  {#if b.kind === "cover"}
    <div class="cover">
      <p class="overline">{reportNumber}</p>
      <h1>{b.title}</h1>
      {#if b.subtitle}<p class="subtitle">{b.subtitle}</p>{/if}
      {#if b.facts.length}
        <dl class="cover-facts">{#each b.facts as fact, i (i)}<dt>{fact.label}</dt><dd>{fact.value}</dd>{/each}</dl>
      {/if}
    </div>
  {:else if b.kind === "toc"}
    <div class="toc">
      <h2>{b.title}</h2>
      <ol>
        {#each drawn.contents.filter((c) => c.depth < b.depth) as entry, i (i)}
          <li class="depth-{entry.depth}"><span>{entry.number ? `${entry.number} ` : ""}{entry.title}</span><span class="dots"></span><span>{entry.page}</span></li>
        {/each}
      </ol>
    </div>
  {:else if b.kind === "section"}
    <h2 class="section-heading depth-{placed?.depth ?? 0}">{placed?.number ? `${placed.number} ` : ""}{b.title}</h2>
    {#if b.intro}<div class="intro"><RichView nodes={b.intro.content} /></div>{/if}
  {:else if b.kind === "heading"}
    <h3>{b.text}</h3>
  {:else if b.kind === "text"}
    <div class="pieces"><RichView nodes={part ? pieces(b.content.content, part) : b.content.content} /></div>
  {:else if b.kind === "answer"}
    <div class="answer">
      {#if b.label && !part?.from}<p class="question">{b.label}</p>{/if}
      {#if b.rich}<div class="pieces"><RichView nodes={part ? pieces(b.rich.content, part) : b.rich.content} /></div>{:else if b.rows}{@render grid(b.rows, "", part, b.id)}
      {:else if b.signature}
        <!-- A signature question, signed: the name as a handwritten signature, and in print with when it was confirmed. -->
        <div class="hand"><span>{b.signature.name}</span></div>
        <p class="signed-by">{b.signature.name} · {signedWord} {b.signature.time}</p>
      {:else}<p>{b.text || "—"}</p>{/if}
    </div>
  {:else if b.kind === "table"}
    <figure class="grid-figure">
      {#if placed?.caption && !part?.from}<figcaption>{placed.caption}{b.caption ? `. ${b.caption}` : ""}</figcaption>{/if}
      {@render grid(b.grid, b.emptyText, part, b.id)}
    </figure>
  {:else if b.kind === "image"}
    <figure class="image" use:widthOf={{ width: b.width, ratio: b.ratio }}>
      {#if isLocalPhoto(b.url)}<canvas use:drawPhoto={b.url}>{b.caption || "The photo chosen"}</canvas>
      {:else if b.url}<img src={b.url} alt={b.caption} use:sized={b.url} />{:else}<div class="placeholder">The technician's photo goes here</div>{/if}
      {#if placed?.caption}<figcaption>{placed.caption}{b.caption ? `. ${b.caption}` : ""}</figcaption>{/if}
    </figure>
  {:else if b.kind === "gallery"}
    <figure class="gallery per-{b.perRow}">
      <div class="photos">
        {#each b.urls.length ? b.urls : [null, null] as url, i (i)}
          {#if isLocalPhoto(url)}<canvas use:drawPhoto={url}>Photo {i + 1}</canvas>
          {:else if url}<img src={url} alt="Photo {i + 1}" use:sized={url} />{:else}<div class="placeholder">Photo {i + 1}</div>{/if}
        {/each}
      </div>
      {#if placed?.caption}<figcaption>{placed.caption}{b.caption ? `. ${b.caption}` : ""}</figcaption>{/if}
    </figure>
  {:else if b.kind === "callout"}
    <aside class="callout tone-{b.tone}" use:paint={b.tone === "custom" ? b.colour : null}>
      {#if b.title}<p class="callout-title">{b.title}</p>{/if}
      <RichView nodes={b.content.content} />
    </aside>
  {:else if b.kind === "severity_summary"}
    <figure class="severity">
      <div class="counts">{#each b.counts as c, i (i)}<div class="count"><span class="n">{c.count}</span><span>{c.level}</span></div>{/each}</div>
      {#if b.caption}<figcaption>{b.caption}</figcaption>{/if}
    </figure>
  {:else if b.kind === "sources"}
    <div class="sources">
      {#if b.intro}<p>{b.intro}</p>{/if}
      <ol>{#each b.items as item, i (i)}<li>{item.title}{#if item.link} <span class="link">{item.link}</span>{/if}</li>{/each}</ol>
    </div>
  {:else if b.kind === "signatures"}
    <div class="signatures {b.layout}">
      {#each b.signers as signer, i (i)}
        <!-- Signed in the form (the stored role "pad"): the name typed there and when it was confirmed, in the look chosen. -->
        {@const typed = signer.role === "pad"}
        {@const open = typed ? !signer.signed : unsigned}
        {@const name = signer.role === "pad" ? (signer.signed?.name ?? "") : signer.role === "company" ? company : SAMPLE_SIGNERS[signer.role]}
        <figure class="signature">
          {#if open}
            <!-- Not signed yet: an empty line saying so. -->
            <div class="hand open"><span class="unsigned">{language === "da" ? "Ikke underskrevet" : "Not signed"}</span></div>
          {:else if signer.style === "stamp"}
            <!-- The logo and "Digitally signed" are for those who sign the PDF itself. -->
            <div class="stamp">
              {#if !typed && look.logos.company}<img src={look.logos.company} alt="" />{/if}
              <span><strong>{name}</strong>{typed ? (language === "da" ? "Skrevet og bekræftet" : "Typed and confirmed") : language === "da" ? "Digitalt underskrevet" : "Digitally signed"}</span>
            </div>
          {:else}
            <div class="hand"><span>{name}</span></div>
          {/if}
          {#if open}
            <figcaption><strong>{signer.label}</strong></figcaption>
          {:else}
            <figcaption><strong>{signer.label}</strong>{name}{b.showDate ? ` · ${signedWord} ${signer.signed?.time ?? signedOn}` : ""}</figcaption>
          {/if}
        </figure>
      {/each}
    </div>
    {#if !unsigned && b.signers.some((signer) => signer.role !== "pad")}
      <p class="sample-note">Sample signatures. In the PDF each one is a digital signature that can be checked.</p>
    {/if}
  {:else if b.kind === "columns"}
    <div class="columns">
      {#each b.columns as column, i (i)}<div class="column">{#each column as inner (inner.id)}{@render item(inner, placed?.inside?.[inner.id] ?? null)}{/each}</div>{/each}
    </div>
  {/if}
{/snippet}

{#snippet item(b: Shown, placed: Drawn | null)}
  <div class="item" class:chosen={selected !== null && base(b.id) === selected} data-block={base(b.id)}>
    {@render block(b, placed)}
  </div>
{/snippet}

{#snippet design(page: PageName, index: number, logos: boolean)}
  <div class="design" aria-hidden="true">
    <!-- Lines are drawn on the page in millimetres, so their widths are exact. -->
    <svg class="lines" viewBox="0 0 210 297" preserveAspectRatio="none">
      {#each look.style.pages[page].elements.filter((e) => e.kind === "line" && e.stroke) as e (e.id)}
        <line x1={e.x} y1={e.y} x2={e.x + e.w} y2={e.y + e.h} stroke={colourOf(look.style, e.stroke ?? "line")} stroke-width={e.stroke_width} />
      {/each}
    </svg>
    {#each look.style.pages[page].elements.filter((e) => e.kind !== "line" && (logos || e.kind !== "logo")) as e (e.id)}
      <div class="el kind-{e.kind}" use:place={e}>
        {#if e.kind === "logo"}
          {#if look.logos[e.logo]}<img src={look.logos[e.logo]} alt="" />{:else}<span class="logo-name">{e.logo === "company" ? company : "Customer logo"}</span>{/if}
        {:else if e.kind === "image"}
          {#if e.asset && look.image(e.asset)}<img src={look.image(e.asset)} alt="" />{/if}
        {:else if e.kind !== "box"}
          <span>{words(e, page, index)}</span>
        {/if}
      </div>
    {/each}
  </div>
{/snippet}

<div class="pages" class:choosing={!!onselect} aria-label="The PDF's pages, with the sample answers" bind:this={root} use:choose use:dress={look}>
  {#each drawn.pages as page, p (p)}
    <section class="sheet {page.orientation}" class:cover-sheet={page.cover} aria-label="Page {p + 1} of {total}">
      <div class="paper">
        {#if page.orientation === "portrait" && (p === 0 ? look.art.first : look.art.other)}
          <img class="art" src={p === 0 ? look.art.first : look.art.other} alt="" />
        {/if}
        {@render design(designOf(p), p, !page.items.some((placed) => placed.block.kind === "cover" && !placed.block.showLogo))}
        <div class="body" use:dndzone={zoneOf(p)} onconsider={(e) => consider(p, e)} onfinalize={(e) => finalize(p, e)}>
          {#each entriesOf(p) as entry (entry.id)}
            {#if "palette" in entry}
              <div class="item drop-here">{entry.label}</div>
            {:else}
              {@render item(entry.placed.block, entry.placed)}
            {/if}
          {/each}
        </div>
        {#if look.madeWith}<p class="made-with">Made with Skjald</p>{/if}
        <div class="watermark" aria-hidden="true">DRAFT</div>
      </div>
      <p class="why small">
        Page {p + 1}: {page.reason}{#if over[p]}<span class="over">· runs over: something here doesn't fit a page and can't be divided. The PDF continues it on the next page</span>{/if}
      </p>
    </section>
  {:else}
    <p class="muted">Nothing is printed yet: add blocks, or check the rules that hide them.</p>
  {/each}
</div>

<style>
  .pages {
    display: grid;
    gap: var(--space-4);
    align-content: start;
    justify-items: center;
  }
  .sheet {
    width: 100%;
    max-width: 794px;
  }
  .sheet.landscape {
    max-width: 1123px;
  }
  /* The report's own look (its style, or the Skjald default), whatever the app's theme. */
  .paper {
    --paper: #ffffff;
    --text-ink: var(--r-text, #0f1b2d);
    --text-soft: var(--r-muted, #5b6675);
    --rule: var(--r-line, #e5e5e5);
    --subtle: var(--r-head, #efefef);
    position: relative;
    container-type: inline-size;
    aspect-ratio: 210 / 297;
    overflow: hidden;
    border: 1px solid var(--border);
    background: var(--paper);
    color: var(--text-ink);
    font-family: var(--r-font-body, var(--font-sans));
  }
  .landscape .paper {
    aspect-ratio: 297 / 210;
  }
  .art,
  .design,
  .lines {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .art {
    object-fit: fill;
  }
  .el {
    position: absolute;
    display: flex;
    align-items: center;
    overflow: hidden;
    line-height: 1.2;
    white-space: nowrap;
  }
  .el img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  .kind-logo,
  .kind-image {
    align-items: flex-start;
  }
  .logo-name {
    font-family: var(--r-font-heading, var(--font-display));
  }
  /* The margins, in millimetres, as shares of the page; the body reaches --room past
     them, padded back by as much, so a chosen block's outline isn't cut off where the
     text area ends (overflow is clipped at the padding's edge). */
  .body {
    --room: 0.6em;
    position: absolute;
    top: calc(var(--m-top, 22) / 297 * 100% - var(--room));
    bottom: calc(var(--m-bottom, 20) / 297 * 100% - var(--room));
    left: calc(var(--m-left, 18) / 210 * 100% - var(--room));
    right: calc(var(--m-right, 18) / 210 * 100% - var(--room));
    padding: var(--room);
    overflow: hidden;
    font-size: var(--r-size, 1.764cqi);
    line-height: 1.6;
  }
  .landscape .body {
    top: calc(var(--m-top, 22) / 210 * 100% - var(--room));
    bottom: calc(var(--m-bottom, 20) / 210 * 100% - var(--room));
    left: calc(var(--m-left, 18) / 297 * 100% - var(--room));
    right: calc(var(--m-right, 18) / 297 * 100% - var(--room));
    font-size: var(--r-size-landscape, 1.247cqi);
  }
  .made-with {
    position: absolute;
    bottom: 1.6%;
    left: 0;
    right: 0;
    margin: 0;
    color: var(--text-soft);
    font-size: 0.95cqi;
    text-align: center;
  }
  .watermark {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: rgb(15 27 45 / 0.06);
    font-family: var(--font-display);
    font-size: 22cqi;
    pointer-events: none;
    rotate: -30deg;
  }
  .why {
    margin: var(--space-1) 0 0;
    color: var(--text-muted);
  }
  /* The space before it: one typed at the start of the element isn't kept. */
  .over {
    margin-left: 0.3em;
    color: var(--warning-text);
    font-weight: 600;
  }
  .item {
    border-radius: 0.2em;
    outline-offset: 0.15em;
  }
  .choosing .item:hover {
    outline: 1px dashed var(--link);
    cursor: pointer;
  }
  .item.chosen {
    outline: 2px solid var(--link);
  }
  .body:global(.dropping) {
    outline: 2px dashed var(--link);
    outline-offset: -2px;
  }
  /* Where a block from the palette would land. */
  .drop-here {
    padding: 0.4em 0.8em;
    border: 1px dashed var(--link);
    color: var(--link);
    font-family: var(--font-sans);
    font-size: 0.9em;
  }
  .body :global(p) {
    margin: 0 0 0.6em;
  }
  .body :global(ul),
  .body :global(ol) {
    margin: 0 0 0.6em;
    padding-left: 1.4em;
  }
  .body :global(code) {
    font-family: var(--font-mono);
    font-size: 0.87em;
  }
  .body :global(a) {
    color: var(--r-link, #2b5d8a);
  }
  h1,
  h2,
  h3,
  .body :global(h3),
  .body :global(h4) {
    margin: 0.8em 0 0.4em;
    color: var(--r-heading, #0f1b2d);
    font-family: var(--r-font-heading, var(--font-display));
    font-weight: 400;
    line-height: 1.2;
  }
  h1 {
    font-size: var(--r-title, 2.86em);
  }
  .section-heading {
    font-size: 1.87em;
  }
  .section-heading.depth-1,
  .section-heading.depth-2 {
    font-size: 1.47em;
  }
  h3,
  .body :global(h3) {
    font-size: 1.2em;
  }
  .body :global(h4) {
    font-size: 1.07em;
  }
  .overline {
    margin: 0;
    color: var(--text-soft);
    font-size: 0.8em;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .cover {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 100%;
    padding-top: 30%;
  }
  .cover h1 {
    margin-top: 0.2em;
  }
  .subtitle {
    color: var(--text-soft);
    font-size: 1.33em;
  }
  /* Not "facts": the app has a style of its own by that name. */
  .cover-facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.3em 1.2em;
    margin: 2em 0 0;
  }
  .cover-facts dt {
    color: var(--text-soft);
  }
  .cover-facts dd {
    margin: 0;
  }
  .toc ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .toc li {
    display: flex;
    gap: 0.4em;
  }
  .toc li.depth-1 {
    padding-left: 1.4em;
  }
  .toc .dots {
    flex: 1;
    border-bottom: 1px dotted var(--rule);
    margin-bottom: 0.45em;
  }
  .intro {
    color: var(--text-soft);
  }
  .question {
    margin-bottom: 0.2em;
    font-weight: 600;
  }
  figure {
    margin: 0 0 1em;
  }
  figcaption {
    margin-top: 0.3em;
    color: var(--text-soft);
    font-size: 0.87em;
  }
  .grid-figure figcaption {
    margin: 0 0 0.3em;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.87em;
  }
  th,
  td {
    padding: 0.35em 0.5em;
    border-bottom: 1px solid var(--rule);
    text-align: left;
  }
  /* A part of a table: its columns are as wide as the whole table's were. */
  .parted {
    table-layout: fixed;
  }
  th {
    background: var(--subtle);
    color: var(--r-head-ink, #0f1b2d);
    font-weight: 600;
  }
  .image {
    width: var(--share, 100%);
  }
  .image img,
  .image canvas,
  .gallery img,
  .gallery canvas {
    display: block;
    width: 100%;
    height: auto;
  }
  .placeholder {
    display: grid;
    place-items: center;
    aspect-ratio: 4 / 3;
    border: 1px dashed var(--rule);
    color: var(--text-soft);
    font-size: 0.87em;
  }
  .photos {
    display: grid;
    gap: 0.5em;
    grid-template-columns: repeat(2, 1fr);
  }
  .per-3 .photos {
    grid-template-columns: repeat(3, 1fr);
  }
  .callout {
    margin: 0 0 1em;
    padding: 0.8em 1em;
    border-radius: 0.4em;
    background: var(--fill, var(--r-info-fill, #dce6ee));
    color: var(--ink, var(--r-info-ink, #234c72));
  }
  .callout :global(p:last-child) {
    margin-bottom: 0;
  }
  .tone-note {
    --fill: var(--r-note-fill, #efefef);
    --ink: var(--r-note-ink, #0f1b2d);
  }
  .tone-warning {
    --fill: var(--r-warning-fill, #fbefd9);
    --ink: var(--r-warning-ink, #8a5a12);
  }
  .tone-critical {
    --fill: var(--r-critical-fill, #f9e3e0);
    --ink: var(--r-critical-ink, #a3352a);
  }
  .tone-success {
    --fill: var(--r-success-fill, #e3f1e8);
    --ink: var(--r-success-ink, #2f6b47);
  }
  .callout-title {
    font-weight: 600;
  }
  .counts {
    display: flex;
    gap: 0.6em;
  }
  .count {
    display: grid;
    flex: 1;
    padding: 0.5em;
    border: 1px solid var(--rule);
    border-radius: 0.4em;
    text-align: center;
  }
  .count .n {
    font-family: var(--r-font-heading, var(--font-display));
    font-size: 1.6em;
  }
  .sources .link {
    color: var(--text-soft);
    font-family: var(--font-mono);
    font-size: 0.8em;
    overflow-wrap: anywhere;
  }
  .signatures {
    display: flex;
    gap: 1.5em;
    margin-top: 1.5em;
  }
  .signatures.stack {
    flex-direction: column;
    max-width: 50%;
  }
  .signature {
    display: grid;
    flex: 1;
    align-content: start;
    gap: 0.5em;
    min-width: 0;
    margin: 0;
  }
  .hand,
  .stamp {
    display: flex;
    align-items: center;
    height: 4em;
  }
  .hand {
    padding-left: 0.4em;
    overflow: hidden;
    border-bottom: 1px solid var(--text-ink);
    color: #1b2f55;
    font-family: "Mr Dafoe", cursive;
    white-space: nowrap;
  }
  .hand span {
    font-size: 2.2em;
  }
  /* Where a signature question will sign, while it isn't signed: the line, saying so in the page's own type. */
  .hand.open {
    padding-left: 0;
    font-family: inherit;
  }
  .hand .unsigned {
    align-self: end;
    padding: 0 0 0.3em 0.4em;
    color: var(--text-soft);
    font-size: 0.85em;
  }
  /* A signature question printed as an answer: the name as signed, with no line to sign on. */
  .answer .hand {
    padding-left: 0;
    border-bottom: 0;
  }
  .answer .signed-by {
    color: var(--text-soft);
    font-size: 0.85em;
  }
  /* The company seal: a double frame in the style's link colour, with the logo. */
  .stamp {
    gap: 0.7em;
    padding: 0 0.8em;
    overflow: hidden;
    border: 2px solid var(--r-link, #2b5d8a);
    border-radius: 0.4em;
    box-shadow: inset 0 0 0 2px var(--paper), inset 0 0 0 3px var(--r-link, #2b5d8a);
    color: var(--r-link, #2b5d8a);
    line-height: 1.25;
  }
  .stamp img {
    max-width: 2.4em;
    max-height: 2.4em;
    object-fit: contain;
  }
  .stamp span {
    display: grid;
    min-width: 0;
    font-size: 0.85em;
  }
  .stamp strong,
  .signature figcaption strong {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .signature figcaption {
    display: grid;
    color: var(--text-soft);
    font-size: 0.85em;
  }
  /* A label is printed whole, on as many lines as it takes. */
  .signature figcaption strong {
    overflow: visible;
    color: var(--text-ink);
    white-space: normal;
  }
  .sample-note {
    margin-top: 0.8em;
    color: var(--text-soft);
    font-size: 0.8em;
  }
  .columns {
    display: flex;
    gap: 1.2em;
  }
  .column {
    flex: 1;
    min-width: 0;
  }
  .muted {
    color: var(--text-soft);
  }
</style>
