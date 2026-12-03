// How large each picture on the pages is, by its address, once it has loaded. Pages
// drawn again after they were measured make their pictures again: with its size known,
// a picture takes its room at once, before it has loaded there, so what's measured is
// what stays.

const sizes = new Map<string, [number, number]>();

/** For an <img>: gives it the size its picture had when it last loaded, and notes the size when it loads. */
export function sized(node: HTMLImageElement, address: string) {
  let from = address;
  const apply = () => {
    const [width, height] = sizes.get(from) ?? [0, 0];
    if (width && height) [node.width, node.height] = [width, height];
  };
  const loaded = () => {
    if (node.naturalWidth && node.naturalHeight) sizes.set(from, [node.naturalWidth, node.naturalHeight]);
  };
  apply();
  node.addEventListener("load", loaded);
  return {
    update(next: string) {
      from = next;
      apply();
    },
    destroy: () => node.removeEventListener("load", loaded),
  };
}
