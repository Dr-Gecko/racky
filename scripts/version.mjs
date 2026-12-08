#!/usr/bin/env node
/* Racky version tool. The version lives in VERSION (e.g. 1.4.2). Every local file index.html loads
 * (<script src>, <link href>) gets ?v=<version> so browsers fetch the new copy after an update.
 *
 *   node scripts/version.mjs            show the version and check index.html is stamped with it
 *   node scripts/version.mjs patch      1.4.2 -> 1.4.3, then stamp (also: minor, major)
 *   node scripts/version.mjs 2.0.0      set an exact version, then stamp
 *   node scripts/version.mjs stamp      re-stamp index.html with the current version
 *   node scripts/version.mjs check      exit 1 if any reference is missing or has an old version
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = join(root, 'VERSION');
const HTML_FILES = ['index.html'].map((f) => join(root, f));
const SEMVER = /^\d+\.\d+\.\d+$/;

const readVersion = () => {
  const v = readFileSync(VERSION_FILE, 'utf8').trim();
  if (!SEMVER.test(v)) throw new Error(`VERSION must look like 1.2.3, found "${v}"`);
  return v;
};

function bump(v, part) {
  const [ma, mi, pa] = v.split('.').map(Number);
  if (part === 'major') return `${ma + 1}.0.0`;
  if (part === 'minor') return `${ma}.${mi + 1}.0`;
  return `${ma}.${mi}.${pa + 1}`;
}

/* local .js / .css references in src= or href= (skips http(s):, //, data: and anchors) */
const REF = /\b(src|href)=(["'])(?![a-z][a-z0-9+.-]*:|\/\/|#)([^"'?#]+\.(?:js|mjs|css))(?:\?[^"'#]*)?(#[^"']*)?\2/gi;

function stamp(html, v) {
  let out = html.replace(REF, (_, attr, q, path, hash = '') => `${attr}=${q}${path}?v=${v}${hash}${q}`);
  const meta = `<meta name="app-version" content="${v}">`;
  out = /<meta name="app-version"[^>]*>/.test(out)
    ? out.replace(/<meta name="app-version"[^>]*>/, meta)
    : out.replace(/(<meta charset[^>]*>)/i, `$1\n  ${meta}`);
  return out;
}

function problems(html, v) {
  const bad = [];
  for (const m of html.matchAll(REF)) {
    const got = /[?&]v=([^&"'#]*)/.exec(m[0])?.[1];
    if (got !== v) bad.push(`${m[3]} has ${got ? `v=${got}` : 'no ?v='}`);
  }
  const meta = /<meta name="app-version" content="([^"]*)">/.exec(html)?.[1];
  if (meta !== v) bad.push(`<meta name="app-version"> is ${meta ?? 'missing'}`);
  return bad;
}

function stampAll(v) {
  for (const f of HTML_FILES) writeFileSync(f, stamp(readFileSync(f, 'utf8'), v));
}

const arg = process.argv[2];
let v = readVersion();
if (['patch', 'minor', 'major'].includes(arg) || SEMVER.test(arg || '')) {
  const next = SEMVER.test(arg) ? arg : bump(v, arg);
  writeFileSync(VERSION_FILE, `${next}\n`);
  stampAll(next);
  console.log(`${v} -> ${next}`);
} else if (arg === 'stamp') {
  stampAll(v);
  console.log(`stamped ${v}`);
} else if (!arg || arg === 'check') {
  const bad = HTML_FILES.flatMap((f) => problems(readFileSync(f, 'utf8'), v).map((p) => `${f.slice(root.length + 1)}: ${p}`));
  if (bad.length) {
    console.error(`Version ${v}, but:\n  ${bad.join('\n  ')}\nRun: node scripts/version.mjs stamp`);
    process.exit(1);
  }
  console.log(`${v} (all references stamped)`);
} else {
  console.error('Usage: node scripts/version.mjs [patch|minor|major|<x.y.z>|stamp|check]');
  process.exit(2);
}
