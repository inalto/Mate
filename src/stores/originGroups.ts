// Groups the copies on a page that were sent from other pages. All copies of one send share the
// origin page and the same `createdAt` (see `copiesForPage`), so that pair is the group key and
// nothing extra needs storing. Old sends are covered too.
import { originOf } from "../model/content";
import type { Element } from "../model/types";
import { elementBounds, type Rect } from "../tools/spatialIndex";

export interface OriginGroup {
  key: string;
  pageId: string;
  /** The origin element of the group's first member (by id, so it does not depend on load order). */
  elementId: string;
  ids: string[];
  bounds: Rect;
}

/** The sent groups among `elements`; a group whose origin page is gone is dropped. Sorted by key. */
export function originGroups(elements: Iterable<Element>, pageExists: (pageId: string) => boolean): OriginGroup[] {
  const byKey = new Map<string, Element[]>();
  const origins = new Map<string, string>();
  for (const el of elements) {
    if (el.deletedAt) continue;
    const o = originOf(el);
    if (!o) continue;
    origins.set(el.id, o.elementId);
    const key = `${o.pageId}|${el.createdAt}`;
    const list = byKey.get(key);
    if (list) list.push(el);
    else byKey.set(key, [el]);
  }
  const out: OriginGroup[] = [];
  for (const [key, members] of byKey) {
    const pageId = key.slice(0, key.indexOf("|"));
    if (!pageExists(pageId)) continue;
    members.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const m of members) {
      const b = elementBounds(m);
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width);
      y1 = Math.max(y1, b.y + b.height);
    }
    out.push({
      key,
      pageId,
      elementId: origins.get(members[0].id)!,
      ids: members.map((m) => m.id),
      bounds: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
