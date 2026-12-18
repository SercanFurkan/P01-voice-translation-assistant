import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../../scripts/pack-extension.mjs');

interface PackModule {
  packExtension(src: string, out: string): number;
}

/** Reads the central directory of a ZIP and returns name -> content. */
function readZip(buf: Buffer): Map<string, Buffer> {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd).toBeGreaterThan(-1);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localAt = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const raw = buf.subarray(dataAt, dataAt + size);
    files.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pack-ext-'));
  dirs.push(d);
  return d;
}

it('zips the extension under minuvo-extension/ with manifest.json and intact contents', async () => {
  const { packExtension } = (await import(pathToFileURL(SCRIPT).href)) as PackModule;
  const src = tmp();
  mkdirSync(join(src, 'assets'));
  const manifest = JSON.stringify({ manifest_version: 3, name: 'Minuvo' });
  const big = 'hello minuvo '.repeat(500);
  writeFileSync(join(src, 'manifest.json'), manifest);
  writeFileSync(join(src, 'assets', 'panel.js'), big);
  writeFileSync(join(src, 'assets', 'icon.bin'), Buffer.from([1, 2, 3]));
  const out = join(tmp(), 'nested', 'minuvo-extension.zip');

  expect(packExtension(src, out)).toBe(3);
  const files = readZip(readFileSync(out));
  expect([...files.keys()].sort()).toEqual([
    'minuvo-extension/assets/icon.bin',
    'minuvo-extension/assets/panel.js',
    'minuvo-extension/manifest.json',
  ]);
  expect(JSON.parse(files.get('minuvo-extension/manifest.json')!.toString()).manifest_version).toBe(3);
  expect(files.get('minuvo-extension/assets/panel.js')!.toString()).toBe(big);
  expect([...files.get('minuvo-extension/assets/icon.bin')!]).toEqual([1, 2, 3]);
});

it('refuses to pack a folder without manifest.json', async () => {
  const { packExtension } = (await import(pathToFileURL(SCRIPT).href)) as PackModule;
  const src = tmp();
  writeFileSync(join(src, 'a.js'), 'x');
  expect(() => packExtension(src, join(tmp(), 'x.zip'))).toThrow(/manifest\.json/);
});
