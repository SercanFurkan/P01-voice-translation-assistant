import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const NAMES = ['Ada Example', 'Bora Example', 'Cem Example', 'Dara Example', 'Deniz Example', 'Hasan Example'] as const;

export function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'meet', name), 'utf8');
}

export function load(name: string): void {
  document.body.innerHTML = fixture(name);
}

export const pidOfDevice = (n: number) => `spaces/AAA/devices/${n}`;

/** The first element carrying that participant id (the camera tile in the fixtures). */
export function tile(n: number): Element {
  const el = document.querySelector(`[data-participant-id="${pidOfDevice(n)}"]`);
  if (!el) throw new Error(`no tile ${n}`);
  return el;
}

/** An adder for a new camera tile (join). */
export function addTile(n: number, name: string, meter: 'jsname' | 'none' = 'jsname'): Element {
  const el = document.createElement('div');
  el.setAttribute('data-participant-id', pidOfDevice(n));
  el.setAttribute('data-tile-media-id', pidOfDevice(n));
  el.innerHTML =
    (meter === 'jsname' ? '<div jsname="QgSmzd" class="gjg47c"><div class="m"></div></div>' : '') +
    `<div data-tooltip-id="x${n}" data-tooltip-anchor-boundary-type="1"><span class="notranslate">${name}</span></div>`;
  (document.querySelector('.grid') ?? document.body).appendChild(el);
  return el;
}

/** A MutationObserver stand-in: the test feeds class mutations itself, deterministically. */
export function fakeObserver() {
  let callback: MutationCallback | null = null;
  const created = {
    create: (cb: MutationCallback): MutationObserver => {
      callback = cb;
      return { observe: () => undefined, disconnect: () => undefined, takeRecords: () => [] } as unknown as MutationObserver;
    },
    mutate: (target: Element) => {
      callback?.([{ type: 'attributes', target, attributeName: 'class' } as unknown as MutationRecord], {} as MutationObserver);
    },
  };
  return created;
}
