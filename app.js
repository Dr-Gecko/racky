'use strict';
/* Racky — rack, device, patch panel & cable manager.
 *
 * Runs entirely in the browser: no server. Data is kept in this browser's localStorage
 * (key 'racky-data'); use Export / Import to back it up or move it to another browser.
 *
 * Data model:
 *   racks:   { id, name, units, location, notes }
 *   devices: { id, name, type, rackId|null, u|null (lowest U), height, portCount, portPrefix,
 *              portLabels: {portNum: label}, color, model, serial, ip, notes }
 *            rackId set + u null  => 0U / side-mounted in that rack
 *            rackId null          => not in a rack (wall jacks, desks, other rooms…)
 *            mount: 'full' (default: front-to-back, seen from both sides) | 'front' | 'rear'
 *                   (half-depth on one set of rails: a front and a rear device can share a U)
 *            ports[].side: 'rear' for ports on the back of the device (default: front)
 *            shelfId set           => sitting on a free-standing shelf (rackId/u null),
 *                                     on level shelfLevel (1 = bottom), spot shelfPos (left → right)
 *   shelves: { id, name, levels, rackId|null (the rack it stands beside), notes }
 *   cables:  { id, a: Endpoint, b: Endpoint, label, type, color, length, notes }
 *   Endpoint = { d: deviceId, p: portNumber (1-based), s: 'front' | 'rear' }
 *   Patch panels have a front and a rear on every port; tracing passes through them.
 */

const TYPES = {
  server:       { label: 'Server',            color: '#4f7cff', ports: 2,  height: 1 },
  desktop:      { label: 'PC / tower',        color: '#38bdf8', ports: 1,  height: 4 },
  switch:       { label: 'Switch',            color: '#22a06b', ports: 24, height: 1 },
  router:       { label: 'Router / gateway',  color: '#e8a33d', ports: 4,  height: 1 },
  modem:        { label: 'Modem / ONT',       color: '#eab308', ports: 2,  height: 1 },
  firewall:     { label: 'Firewall',          color: '#e5484d', ports: 4,  height: 1 },
  'patch-panel':{ label: 'Patch panel',       color: '#9ca3af', ports: 24, height: 1 },
  storage:      { label: 'Storage / NAS',     color: '#8e4ec6', ports: 2,  height: 2 },
  pdu:          { label: 'PDU',               color: '#d6409f', ports: 8,  height: 1 },
  ups:          { label: 'UPS',               color: '#ad7f58', ports: 6,  height: 2 },
  'wall-jack':  { label: 'Wall jack / outlet',color: '#14b8a6', ports: 2,  height: 1 },
  shelf:        { label: 'Shelf',             color: '#6b7280', ports: 0,  height: 1 },
  'cable-mgmt': { label: 'Cable management',  color: '#4b5563', ports: 0,  height: 1 },
  blank:        { label: 'Blank panel',       color: '#374151', ports: 0,  height: 1 },
  other:        { label: 'Other',             color: '#0ea5e9', ports: 4,  height: 1 },
};
const CABLE_TYPES = ['Cat5e', 'Cat6', 'Cat6a', 'Cat8', 'Fiber SM', 'Fiber MM', 'DAC', 'AOC', 'Coax', 'Power', 'Console', 'USB', 'HDMI', 'Other'];
// Typical top speed for each cable type, shown in the cable Type dropdown.
const CABLE_SPEEDS = { Cat5e: '1G', Cat6: '10G up to 55 m', Cat6a: '10G', Cat8: '40G up to 30 m', 'Fiber SM': '100G+', 'Fiber MM': '100G', DAC: '10–100G, short runs', AOC: '10–400G', HDMI: '48 Gbps (HDMI 2.1)' };

const PORT_KINDS = { rj45: 'RJ45', sfp: 'SFP/SFP+', coax: 'Coax', console: 'Console', usb: 'USB', hdmi: 'HDMI', power: 'Power', other: 'Other' };
const FACES = { dark: 'Dark', silver: 'Silver / white' };

/* Real-world device models. Port order = the device's own port numbering.
 * group = which cluster of ports it sits in on the faceplate; rows[group] = rows in that cluster. */
const seq = (count, start, namer, spec, group) => Array.from({ length: count }, (_, i) => ({ name: namer(start + i), group, ...spec }));
const LIBRARY = [
  {
    id: 'firewalla-gold-plus-sfp', vendor: 'Firewalla', model: 'Gold Plus SFP', short: 'Firewalla Gold Plus SFP',
    type: 'firewall', height: 1, face: 'dark', rows: [1, 1, 1],
    notes: 'Ports 1 and 4: 10G RJ45 · Ports 2 and 3: 2.5G RJ45 · Port 5: 10G SFP+ · console. Port 4 is the default WAN in Router mode; any port can be WAN or LAN. 5 Gbps firewall throughput. Desktop unit; rack ears sold separately.',
    ports: [
      { name: 'Port 1', kind: 'rj45', speed: '10G', group: 0 },
      { name: 'Port 2', kind: 'rj45', speed: '2.5G', group: 0 },
      { name: 'Port 3', kind: 'rj45', speed: '2.5G', group: 0 },
      { name: 'Port 4', kind: 'rj45', speed: '10G', role: 'WAN (default)', group: 0 },
      { name: 'Port 5 (SFP+)', kind: 'sfp', speed: '10G', group: 1 },
      { name: 'Console', kind: 'console', speed: '', group: 2 },
    ],
  },
  {
    id: 'firewalla-gold-plus', vendor: 'Firewalla', model: 'Gold Plus', short: 'Firewalla Gold Plus',
    type: 'firewall', height: 1, face: 'dark', rows: [1],
    notes: '4× 2.5G RJ45. Port 4 is the default WAN in Router mode; any port can be WAN or LAN. Desktop unit.',
    ports: [
      ...seq(3, 1, (n) => `Port ${n}`, { kind: 'rj45', speed: '2.5G' }, 0),
      { name: 'Port 4', kind: 'rj45', speed: '2.5G', role: 'WAN (default)', group: 0 },
    ],
  },
  {
    id: 'unifi-udm-se', vendor: 'Ubiquiti', model: 'UniFi Dream Machine SE (UDM-SE)', short: 'UDM-SE',
    type: 'router', height: 1, face: 'silver', rows: [2, 1, 2],
    notes: '8× 1G RJ45 LAN, all PoE (two are PoE+ 30 W); Port 9 = 2.5G RJ45 WAN; Port 10 = 10G SFP+ LAN; Port 11 = 10G SFP+ WAN. 3.5" HDD bay.',
    ports: [
      ...seq(8, 1, (n) => `Port ${n}`, { kind: 'rj45', speed: '1G', poe: 'PoE', role: 'LAN' }, 0),
      { name: 'Port 9', kind: 'rj45', speed: '2.5G', role: 'WAN', group: 1 },
      { name: 'Port 10 (SFP+)', kind: 'sfp', speed: '10G', role: 'LAN', group: 2 },
      { name: 'Port 11 (SFP+)', kind: 'sfp', speed: '10G', role: 'WAN', group: 2 },
    ],
  },
  {
    id: 'unifi-uci', vendor: 'Ubiquiti', model: 'UniFi Cable Internet (UCI)', short: 'UniFi Cable Modem',
    type: 'modem', height: 1, face: 'silver', rows: [1, 1],
    notes: 'DOCSIS 3.1 cable modem, 1U rack mount. Coax in from the ISP, 2.5G RJ45 out to your gateway WAN.',
    ports: [
      { name: 'Coax', kind: 'coax', speed: 'DOCSIS 3.1', role: 'ISP', group: 0 },
      { name: 'Ethernet', kind: 'rj45', speed: '2.5G', role: 'WAN out', group: 1 },
    ],
  },
  {
    id: 'unifi-usw-pro-max-16', vendor: 'Ubiquiti', model: 'UniFi Switch Pro Max 16 (USW-Pro-Max-16)', short: 'USW Pro Max 16',
    type: 'switch', height: 1, face: 'silver', rows: [1, 1, 1],
    notes: 'Front, left to right: 1.3" touchscreen, then all 16 RJ45 ports in a single row (12× 1G, 4× 2.5G), then 2× 10G SFP+. Layer 3, fanless, Etherlighting. Non-PoE model. Half-width (325 mm) 1U unit; the 19" rack kit is sold separately.',
    ports: [
      ...seq(12, 1, (n) => `Port ${n}`, { kind: 'rj45', speed: '1G' }, 0),
      ...seq(4, 13, (n) => `Port ${n}`, { kind: 'rj45', speed: '2.5G' }, 1),
      ...seq(2, 17, (n) => `Port ${n} (SFP+)`, { kind: 'sfp', speed: '10G' }, 2),
    ],
  },
  {
    id: 'unifi-uck-g2-plus', vendor: 'Ubiquiti', model: 'UniFi Cloud Key Gen2 Plus (UCK-G2-PLUS)', short: 'Cloud Key+',
    type: 'server', height: 1, face: 'silver', rows: [1],
    notes: 'UniFi OS console (Network + Protect). 1× 1G RJ45, powered by 802.3af PoE or USB-C. 1 TB 2.5" HDD/SSD bay. Desktop unit; mounts in 1U with the Cloud Key Rack Mount (CKG2-RM).',
    ports: [{ name: 'Ethernet', kind: 'rj45', speed: '1G', poe: 'PoE in', group: 0 }],
  },
  {
    id: 'generic-pc-tower', vendor: 'Generic', model: 'PC tower — 1× 1G Ethernet', short: '',
    type: 'desktop', height: 4, face: 'dark', rows: [1],
    notes: 'Desktop / tower PC with one onboard Ethernet port. Usually lives outside the rack (put it under "Not in a rack").',
    ports: [{ name: 'Ethernet', kind: 'rj45', speed: '1G', side: 'rear', group: 0 }],
  },
  {
    id: 'generic-pc-tower-25g', vendor: 'Generic', model: 'PC tower — 1× 2.5G Ethernet', short: '',
    type: 'desktop', height: 4, face: 'dark', rows: [1],
    notes: 'Desktop / tower PC with a 2.5G onboard Ethernet port (common on newer motherboards).',
    ports: [{ name: 'Ethernet', kind: 'rj45', speed: '2.5G', side: 'rear', group: 0 }],
  },
  {
    id: 'generic-pc-tower-dual', vendor: 'Generic', model: 'PC tower — onboard + add-in NIC', short: '',
    type: 'desktop', height: 4, face: 'dark', rows: [1],
    notes: 'Tower with onboard Ethernet plus a PCIe network card (edit speeds/connector to match, e.g. a 10G SFP+ card).',
    ports: [
      { name: 'Onboard Ethernet', kind: 'rj45', speed: '1G', side: 'rear', group: 0 },
      { name: 'PCIe NIC', kind: 'rj45', speed: '10G', side: 'rear', group: 0 },
    ],
  },
  {
    id: 'generic-patch-24', vendor: 'Generic', model: '24-port Cat6 patch panel', short: 'Patch Panel',
    type: 'patch-panel', height: 1, face: 'dark', rows: [1],
    notes: '1U, 24 keystone/RJ45 ports, front and rear.',
    ports: seq(24, 1, (n) => `Port ${n}`, { kind: 'rj45', speed: '' }, 0),
  },
  {
    id: 'generic-patch-48', vendor: 'Generic', model: '48-port Cat6 patch panel (2U)', short: 'Patch Panel',
    type: 'patch-panel', height: 2, face: 'dark', rows: [2],
    notes: '2U, 48 RJ45 ports, front and rear.',
    ports: seq(48, 1, (n) => `Port ${n}`, { kind: 'rj45', speed: '' }, 0),
  },
];
/* Firewalla Gold Rack Mount: holds one Gold-series unit in 1U, with 8 keystone slots on each side of it
 * (left: 8 keystones, then the Firewalla, then 8 more). Keystones pass through front ↔ rear like a patch panel.
 * The Firewalla keeps its own port numbers, so cables match the standalone model. */
for (const baseId of ['firewalla-gold-plus-sfp', 'firewalla-gold-plus']) {
  const i = LIBRARY.findIndex((m) => m.id === baseId);
  const base = LIBRARY[i];
  const groups = Math.max(...base.ports.map((x) => x.group)) + 1;
  const keystones = (start, group) => seq(8, start, (n) => `Keystone ${n}`, { kind: 'rj45', speed: '', through: true }, group);
  LIBRARY.splice(i + 1, 0, {
    id: `${baseId}-rack-mount`, vendor: 'Firewalla', model: `${base.model} in Gold Rack Mount (16 keystones)`, short: base.short,
    type: 'firewall', height: 1, face: base.face, rows: [1, ...base.rows, 1],
    notes: `Firewalla Gold Rack Mount: 1U, holds one ${base.model}, with 8 keystone slots on each side (keystones 1–8 left, 9–16 right). `
      + 'Keystones pass through front ↔ rear like a patch panel; connect cables to their front or rear. '
      + `${base.model}: ${base.notes.split('. ')[0]}.`,
    ports: [...base.ports.map((x) => ({ ...x, group: x.group + 1 })), ...keystones(1, 0), ...keystones(9, groups + 1)],
  });
}
const allModels = () => [...LIBRARY, ...(db.library || []).map((m) => ({ ...m, custom: true }))];
const findModel = (id) => allModels().find((m) => m.id === id);
const CABLE_COLORS = [
  ['Blue', '#3b82f6'], ['Yellow', '#eab308'], ['Red', '#ef4444'], ['Green', '#22c55e'],
  ['Orange', '#f97316'], ['Purple', '#a855f7'], ['Pink', '#ec4899'], ['Aqua', '#06b6d4'],
  ['White', '#e5e7eb'], ['Gray', '#9ca3af'], ['Black', '#1f2937'],
];

/* ---------------- utils ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
const clone = (o) => JSON.parse(JSON.stringify(o));
/* the version in index.html's app-version meta tag (kept up to date by .githooks/pre-commit) */
const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || 'dev';

/* ---------------- state ---------------- */
let db = null;
const ui = { rackId: null, deviceId: null, port: null, tab: 'rack', devFilter: '', cableFilter: '', devSort: 'location', face: 'front' };
let undoStack = [];
let redoStack = [];
let saveTimer = null;
let savePending = false;

/* ---------------- model helpers ---------------- */
const dev = (id) => db.devices.find((d) => d.id === id);
const rack = (id) => db.racks.find((r) => r.id === id);
const shelf = (id) => (db.shelves || []).find((x) => x.id === id);
const onShelf = (d) => !!(d.shelfId && shelf(d.shelfId));
/* devices on one level of a shelf, left → right */
const shelfItems = (sid, level) => db.devices.filter((d) => d.shelfId === sid && d.shelfLevel === level).sort((a, b) => a.shelfPos - b.shelfPos);
/* put d on shelf sid, level, at index (default: the right-hand end), and renumber that level's spots 1..n */
function placeOnShelf(d, sid, level, index = Infinity) {
  const oldSid = d.shelfId, oldLevel = d.shelfLevel;
  const row = shelfItems(sid, level).filter((x) => x.id !== d.id);
  row.splice(Math.min(index, row.length), 0, d);
  Object.assign(d, { shelfId: sid, shelfLevel: level, rackId: null, u: null });
  row.forEach((x, i) => { x.shelfPos = i + 1; });
  if (oldSid && (oldSid !== sid || oldLevel !== level)) shelfItems(oldSid, oldLevel).forEach((x, i) => { x.shelfPos = i + 1; });
}
function unshelve(d) {
  if (!d.shelfId) return;
  const sid = d.shelfId, level = d.shelfLevel;
  d.shelfId = null;
  shelfItems(sid, level).forEach((x, i) => { x.shelfPos = i + 1; });
}
const typeOf = (d) => TYPES[d.type] || TYPES.other;
const devColor = (d) => d.color || typeOf(d).color;
/* Pass-through ports (patch panel ports, keystone slots) have a front and a rear, and path traces go through them. */
const portThrough = (d, p) => d?.type === 'patch-panel' || !!d?.ports?.[p - 1]?.through;
/* the device has at least one pass-through port */
const hasRear = (d) => d?.type === 'patch-panel' || !!d?.ports?.some((x) => x?.through);
/* Front / rear: where a device mounts, and which face each of its ports is on. */
const MOUNTS = { full: 'Full depth (front and rear)', front: 'Half depth, front rails', rear: 'Half depth, rear rails' };
const FACE_NAMES = { front: 'Front', rear: 'Rear' };
const mountOf = (d) => (d?.mount === 'front' || d?.mount === 'rear' ? d.mount : 'full');
const onFace = (d, face) => mountOf(d) === 'full' || mountOf(d) === face;
const portSide = (d, p) => (d.ports?.[p - 1]?.side === 'rear' ? 'rear' : 'front');
/* Which side of the device you see from a face of the rack. Gear on the rear rails faces backwards, so from
 * the rear of the rack you see its front. */
const deviceSideFrom = (d, face) => (mountOf(d) === 'rear' ? (face === 'front' ? 'rear' : 'front') : face);
/* ports drawn on a face of the rack: patch panels show every port on both sides, other gear only the ports on
 * the side of the device that faces you ('any' = every port) */
const facePorts = (d, face) => Array.from({ length: d.portCount }, (_, i) => i + 1)
  .filter((p) => face === 'any' || portThrough(d, p) || portSide(d, p) === deviceSideFrom(d, face));
/* 'front' | 'rear' | 'mixed' for a device's ports */
function portsSideSummary(d) {
  const sides = new Set(Array.from({ length: d.portCount }, (_, i) => portSide(d, i + 1)));
  return sides.size > 1 ? 'mixed' : sides.has('rear') ? 'rear' : 'front';
}
/* two rack devices clash on the same U unless one is front-only and the other rear-only */
const mountsClash = (a, b) => a === 'full' || b === 'full' || a === b;
/* IP helpers: sort IPv4 numerically, anything else (hostnames, IPv6) after, alphabetically. */
const ipKey = (ip) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/\d+)?$/.exec((ip || '').trim());
  return m ? m.slice(1).map((n) => String(+n).padStart(3, '0')).join('.') : `~${(ip || '').trim().toLowerCase()}`;
};
const ipDupes = (ip, exceptId) => (ip ? db.devices.filter((x) => x.id !== exceptId && x.ip && x.ip.trim().toLowerCase() === ip.trim().toLowerCase()) : []);
const portName = (d, p) => d.ports?.[p - 1]?.name || (d.portPrefix ? `${d.portPrefix}${p}` : `Port ${p}`);
const portDef = (d, p) => d.ports?.[p - 1] || null;
const portKind = (d, p) => portDef(d, p)?.kind || 'rj45';
function portSpec(d, p) {
  const s = portDef(d, p);
  if (!s) return '';
  return [PORT_KINDS[s.kind] || s.kind, s.speed, s.role, s.poe].filter(Boolean).join(' · ');
}
/* Ports grouped as on the faceplate: [{ ports: [portNumbers], rows }] */
function portGroups(d) {
  const groups = [];
  for (let p = 1; p <= d.portCount; p++) {
    const g = portDef(d, p)?.group ?? 0;
    (groups[g] ||= { ports: [], rows: d.portRows?.[g] }).ports.push(p);
  }
  return groups.filter(Boolean).map((g) => ({ ...g, rows: g.rows || (g.ports.length > 24 || (d.height >= 2 && g.ports.length > 12) ? 2 : 1) }));
}
function groupLabel(d, ports) {
  const specs = ports.map((p) => portDef(d, p)).filter(Boolean);
  if (specs.length !== ports.length) return '';
  const common = (k) => (specs.every((s) => s[k] === specs[0][k]) ? specs[0][k] : '');
  return [PORT_KINDS[common('kind')], common('speed'), common('poe'), common('role')].filter(Boolean).join(' · ');
}
/* Give a device an explicit per-port list (so individual ports can be edited). */
function ensurePorts(d) {
  if (!Array.isArray(d.ports)) d.ports = [];
  for (let p = d.ports.length + 1; p <= d.portCount; p++) d.ports.push({ name: '', kind: 'rj45', speed: '', group: d.ports.at(-1)?.group ?? 0 });
  d.ports.length = d.portCount;
  return d.ports;
}
const sameEp = (a, b) => a.d === b.d && a.p === b.p && a.s === b.s;
const colorName = (hex) => (CABLE_COLORS.find(([, h]) => h.toLowerCase() === String(hex).toLowerCase()) || [hex])[0];

function cableAt(d, p, s) {
  return db.cables.find((c) => (c.a.d === d && c.a.p === p && c.a.s === s) || (c.b.d === d && c.b.p === p && c.b.s === s));
}
const otherEnd = (c, ep) => (sameEp(c.a, ep) ? c.b : c.a);
const cablesOf = (devId) => db.cables.filter((c) => c.a.d === devId || c.b.d === devId);

function epText(ep, withLabel = true) {
  const d = dev(ep.d);
  if (!d) return '(missing device)';
  let t = `${d.name} · ${portName(d, ep.p)}`;
  if (portThrough(d, ep.p)) t += ` (${ep.s})`;
  const l = d.portLabels?.[ep.p];
  if (withLabel && l) t += ` “${l}”`;
  return t;
}
function cableDesc(c) {
  return [c.label, c.type, c.color && colorName(c.color), c.length].filter(Boolean).join(' · ') || 'Cable';
}
function uRange(d) {
  if (onShelf(d)) {
    const sh = shelf(d.shelfId);
    return `${sh.name}${sh.levels > 1 ? ` · level ${d.shelfLevel}` : ''} · spot ${d.shelfPos}`;
  }
  if (!d.rackId || !rack(d.rackId)) return 'Not in a rack';
  if (d.u == null) return '0U / side-mounted';
  const half = mountOf(d) === 'full' ? '' : ` · ${mountOf(d)}`;
  return (d.height > 1 ? `U${d.u}–U${d.u + d.height - 1}` : `U${d.u}`) + half;
}
function fits(r, u, h, ignoreId, mount = 'full') {
  if (!r || u < 1 || u + h - 1 > r.units) return false;
  return !db.devices.some((o) => o.id !== ignoreId && o.rackId === r.id && o.u != null && o.u <= u + h - 1 && u <= o.u + o.height - 1
    && mountsClash(mount, mountOf(o)));
}
function firstFree(r, h, ignoreId, mount = 'full') {
  if (!r) return null;
  for (let u = r.units - h + 1; u >= 1; u--) if (fits(r, u, h, ignoreId, mount)) return u;
  return null;
}
function usedPorts(d) {
  let n = 0;
  for (let p = 1; p <= d.portCount; p++) if (cableAt(d.id, p, 'front') || (portThrough(d, p) && cableAt(d.id, p, 'rear'))) n++;
  return n;
}
function nextCableLabel() {
  let max = 0;
  for (const c of db.cables) {
    const m = /^C-?(\d+)$/i.exec(c.label || '');
    if (m) max = Math.max(max, +m[1]);
  }
  return `C-${String(max + 1).padStart(3, '0')}`;
}

/* Follow a cable from an endpoint, passing through patch panels (front <-> rear). */
function walk(start) {
  const hops = [];
  const seen = new Set();
  let cur = start;
  for (;;) {
    const c = cableAt(cur.d, cur.p, cur.s);
    if (!c || seen.has(c.id)) break;
    seen.add(c.id);
    const other = otherEnd(c, cur);
    hops.push({ cable: c, ep: other });
    if (!portThrough(dev(other.d), other.p)) break;
    cur = { d: other.d, p: other.p, s: other.s === 'front' ? 'rear' : 'front' };
  }
  return hops;
}
function fullTrace(devId, p) {
  const d = dev(devId);
  const fwd = walk({ d: devId, p, s: 'front' });
  const back = portThrough(d, p) ? walk({ d: devId, p, s: 'rear' }) : [];
  const seq = [];
  for (let i = back.length - 1; i >= 0; i--) {
    seq.push({ kind: 'port', ...back[i].ep });
    seq.push({ kind: 'cable', cable: back[i].cable });
  }
  seq.push({ kind: 'port', d: devId, p, self: true });
  for (const h of fwd) {
    seq.push({ kind: 'cable', cable: h.cable });
    seq.push({ kind: 'port', ...h.ep });
  }
  return seq;
}

/* ---------------- persistence ---------------- */
function cleanPort(s) {
  s = s || {};
  const o = { name: String(s.name || ''), kind: PORT_KINDS[s.kind] ? s.kind : 'rj45', speed: String(s.speed || ''), group: Math.max(0, +s.group || 0) };
  if (s.poe) o.poe = String(s.poe);
  if (s.role) o.role = String(s.role);
  if (s.side === 'rear') o.side = 'rear';
  if (s.through === true || s.through === 'true') o.through = true;
  return o;
}
function normalize(data) {
  if (!data || typeof data !== 'object') return null;
  const out = { version: 1, racks: [], shelves: [], devices: [], cables: [], library: [] };
  out.racks = (Array.isArray(data.racks) ? data.racks : []).map((r) => ({
    id: r.id || uid('r'), name: r.name || 'Rack', units: Math.max(1, +r.units || 42), location: r.location || '', notes: r.notes || '',
  }));
  out.shelves = (Array.isArray(data.shelves) ? data.shelves : []).map((x) => ({
    id: x.id || uid('s'), name: x.name || 'Shelf', levels: Math.min(12, Math.max(1, +x.levels || 3)),
    rackId: x.rackId || null, notes: x.notes || '',
  }));
  const shelfIds = new Set(out.shelves.map((x) => x.id));
  out.devices = (Array.isArray(data.devices) ? data.devices : []).map((d) => ({
    id: d.id || uid('d'), name: d.name || 'Device', type: TYPES[d.type] ? d.type : 'other',
    rackId: d.rackId || null, u: d.u == null || d.u === '' ? null : +d.u, height: Math.max(1, +d.height || 1),
    portCount: Math.max(0, +d.portCount || 0), portPrefix: d.portPrefix || '', portLabels: d.portLabels || {},
    color: d.color || '', model: d.model || '', serial: d.serial || '', ip: d.ip || '', notes: d.notes || '',
    ports: Array.isArray(d.ports) ? d.ports.map(cleanPort) : null,
    // USW Pro Max 16 was first defined with 2 rows of RJ45; the real front panel is one row.
    portRows: d.templateId === 'unifi-usw-pro-max-16' && String(d.portRows) === '2,2,1' ? [1, 1, 1] : Array.isArray(d.portRows) ? d.portRows : null,
    face: FACES[d.face] ? d.face : 'dark', templateId: d.templateId || null, mount: MOUNTS[d.mount] ? d.mount : 'full',
    shelfId: shelfIds.has(d.shelfId) ? d.shelfId : null, shelfLevel: Math.max(1, +d.shelfLevel || 1), shelfPos: +d.shelfPos || 0,
  }));
  out.devices.forEach((d) => {
    if (d.ports) d.portCount = d.ports.length;
    if (d.shelfId) { d.rackId = null; d.u = null; d.shelfLevel = Math.min(d.shelfLevel, out.shelves.find((x) => x.id === d.shelfId).levels); }
  });
  out.library = (Array.isArray(data.library) ? data.library : []).filter((m) => m && m.id && Array.isArray(m.ports)).map((m) => ({
    id: m.id, vendor: m.vendor || 'Custom', model: m.model || 'Model', short: m.short || m.model || 'Device',
    type: TYPES[m.type] ? m.type : 'other', height: Math.max(1, +m.height || 1), face: FACES[m.face] ? m.face : 'dark',
    rows: Array.isArray(m.rows) ? m.rows : [], notes: m.notes || '', color: m.color || '', ports: m.ports.map(cleanPort),
  }));
  const ids = new Set(out.devices.map((d) => d.id));
  out.cables = (Array.isArray(data.cables) ? data.cables : [])
    .filter((c) => c && c.a && c.b && ids.has(c.a.d) && ids.has(c.b.d))
    .map((c) => ({
      id: c.id || uid('c'),
      a: { d: c.a.d, p: +c.a.p, s: c.a.s === 'rear' ? 'rear' : 'front' },
      b: { d: c.b.d, p: +c.b.p, s: c.b.s === 'rear' ? 'rear' : 'front' },
      label: c.label || '', type: c.type || '', color: c.color || '#9ca3af', length: c.length || '', notes: c.notes || '',
    }));
  return out;
}

function load() {
  const ver = $('#appVersion');
  if (ver) ver.textContent = `v${APP_VERSION}`;
  const year = $('#copyYear');
  if (year) year.textContent = new Date().getFullYear();
  let data = null;
  try { data = JSON.parse(localStorage.getItem('racky-data')); } catch { data = null; }
  db = normalize(data);
  // first run in this browser: start from seed-data.js if present (your previous data), else the example rack
  if (!db) { db = normalize(window.RACKY_SEED) || normalize(sampleData()); scheduleSave(); }
  try {
    const saved = JSON.parse(localStorage.getItem('racky-ui') || '{}');
    if (saved.rackId && rack(saved.rackId)) ui.rackId = saved.rackId;
    if (['rack', 'devices', 'cables'].includes(saved.tab)) ui.tab = saved.tab;
    if (['front', 'rear', 'both'].includes(saved.face)) ui.face = saved.face;
  } catch { /* ignore */ }
  render();
  setStatus('saved');
}

function scheduleSave() {
  savePending = true;
  setStatus('saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}
function flush() {
  try {
    localStorage.setItem('racky-data', JSON.stringify(db));
    savePending = false;
    setStatus('saved');
  } catch (e) {
    setStatus('error', `${e.message} — use Export to keep a copy`);
  }
}
function setStatus(state, msg) {
  const el = $('#status');
  el.className = 'status' + (state === 'error' ? ' error' : '');
  el.textContent = {
    saving: 'Saving…', saved: 'Saved in this browser', error: `Save failed: ${msg || ''}`,
  }[state];
}
window.addEventListener('beforeunload', (e) => { if (savePending) { e.preventDefault(); e.returnValue = ''; } });

function mutate(fn) {
  undoStack.push(JSON.stringify(db));
  if (undoStack.length > 100) undoStack.shift();
  redoStack = [];
  fn();
  scheduleSave();
  render();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify(db));
  db = JSON.parse(undoStack.pop());
  scheduleSave();
  render();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify(db));
  db = JSON.parse(redoStack.pop());
  scheduleSave();
  render();
}

/* ---------------- rendering ---------------- */
function fixUi() {
  if (!rack(ui.rackId)) ui.rackId = db.racks[0]?.id ?? null;
  if (ui.deviceId && !dev(ui.deviceId)) { ui.deviceId = null; ui.port = null; }
  const d = ui.deviceId && dev(ui.deviceId);
  if (d && ui.port != null && ui.port > d.portCount) ui.port = null;
}

function render() {
  fixUi();
  const scroll = {};
  $$('[data-keep-scroll]').forEach((el) => { scroll[el.dataset.keepScroll] = el.scrollTop; });

  renderHeader();
  const v = $('#view');
  v.innerHTML = ui.tab === 'rack' ? rackView() : ui.tab === 'devices' ? devicesView() : cablesView();

  $$('[data-keep-scroll]').forEach((el) => { if (scroll[el.dataset.keepScroll] != null) el.scrollTop = scroll[el.dataset.keepScroll]; });
  try { localStorage.setItem('racky-ui', JSON.stringify({ rackId: ui.rackId, tab: ui.tab, face: ui.face })); } catch { /* ignore */ }
}

function renderHeader() {
  const sel = $('#rackSelect');
  sel.innerHTML = db.racks.length
    ? db.racks.map((r) => `<option value="${r.id}" ${r.id === ui.rackId ? 'selected' : ''}>${esc(r.name)} (${r.units}U)</option>`).join('')
    : '<option>No racks</option>';
  sel.disabled = !db.racks.length;
  $('#rackSettingsBtn').disabled = !db.racks.length;
  $$('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}

/* ----- rack view ----- */
function rackView() {
  const r = rack(ui.rackId);
  if (!r) {
    return `<div class="empty-state"><h2>No racks yet</h2><p>Create a rack to start placing devices.</p>
      <button class="primary" data-action="new-rack">+ New rack</button></div>`;
  }
  const d = ui.deviceId && dev(ui.deviceId);
  const faces = ui.face === 'both' ? ['front', 'rear'] : [ui.face];
  const seg = ['front', 'rear', 'both'].map((f) => `<button data-action="rack-face" data-face="${f}" class="${ui.face === f ? 'active' : ''}"
    title="${f === 'both' ? 'Front and rear side by side' : `View the rack from the ${f}`}">${f === 'both' ? 'Both' : FACE_NAMES[f]}</button>`).join('');
  return `<div class="rack-layout ${ui.face === 'both' ? 'both' : ''}">
    <section class="rack-col" data-keep-scroll="rack">
      <div class="face-bar"><span class="muted">View</span><div class="seg">${seg}</div>
        <span class="muted face-hint">${ui.face === 'rear' ? 'Seen from behind: left and right are swapped.' : ui.face === 'both' ? 'Front and rear, side by side.' : ''}</span></div>
      <div class="rack-pair">${faces.map((f) => rackElevation(r, f)).join('')}</div>
      ${shelvesBeside(r)}${zones(r)}</section>
    <section class="detail-col" data-keep-scroll="detail">${d ? deviceDetail(d) : rackSummary(r)}</section>
  </div>`;
}

/* One face of the rack. Devices mounted on that face (or full depth) are solid and draggable; half-depth
 * devices on the other face show as a faint outline, and their U stays free here. */
function rackElevation(r, face = 'front') {
  const N = r.units;
  const inRack = db.devices.filter((d) => d.rackId === r.id && d.u != null);
  const devs = inRack.filter((d) => onFace(d, face));
  const behind = inRack.filter((d) => !onFace(d, face));
  const occupied = new Set();
  devs.forEach((d) => { for (let i = 0; i < d.height; i++) occupied.add(d.u + i); });

  let rails = '';
  let slots = '';
  for (let u = N; u >= 1; u--) {
    rails += `<div>${u}</div>`;
    if (!occupied.has(u)) {
      slots += `<div class="slot" style="grid-row:${N - u + 1}" data-action="add-at" data-u="${u}" data-face="${face}" title="Add device at U${u} (${face})">+</div>`;
    }
  }
  const row = (d) => `grid-row:${N - d.u - d.height + 2} / span ${d.height}`;
  const shadows = behind.map((d) => `
    <div class="dev-behind" style="${row(d)};--c:${esc(devColor(d))}" title="${esc(d.name)}: half depth on the ${mountOf(d)} rails, this U is free on the ${face}">
      <span>${esc(d.name)} <small>(${mountOf(d)})</small></span></div>`).join('');
  const blocks = devs.map((d) => {
    const label = d.ip ? `<span class="ip">${esc(d.ip)}</span>${d.height > 1 ? ` · ${esc(d.model || typeOf(d).label)}` : ''}` : esc(d.model || typeOf(d).label);
    return `
    <div class="dev t-${d.type} face-${d.face || 'dark'} ${deviceSideFrom(d, face) === 'rear' ? 'rear' : ''} ${mountOf(d) !== 'full' ? 'half' : ''} ${d.id === ui.deviceId ? 'sel' : ''}" draggable="true" data-drag="${d.id}"
         data-action="select-device" data-id="${d.id}" title="${esc(d.name)}${d.ip ? ` (${esc(d.ip)})` : ''} — ${uRange(d)} · ${face}"
         style="${row(d)};--c:${esc(devColor(d))}">
      <div class="dev-name"><b>${esc(d.name)}</b><small>${label}</small></div>
      ${portDots(d, face)}
    </div>`;
  }).join('');

  const used = [...occupied].filter((u) => u <= N).length;
  return `<div class="rack face-${face}">
    <div class="rack-head"><span>${esc(r.name)} <em class="face-tag ${face}">${FACE_NAMES[face]}</em></span><small>${esc(r.location)}${r.location ? ' · ' : ''}${used}/${N}U used</small></div>
    <div class="rack-body">
      <div class="rail">${rails}</div>
      <div class="rack-slots" data-rack="${r.id}" data-face="${face}" style="grid-template-rows:repeat(${N}, var(--u))">
        ${shadows}${slots}${blocks}<div class="ghost"></div>
      </div>
      <div class="rail">${rails}</div>
    </div>
  </div>`;
}

/* Port dots on a faceplate. face: the face of the rack it is seen from ('any' = every port, for shelves). On the rear of a patch panel the
 * ports run right to left (they are seen from behind) and light up for the rear cables. */
function portDots(d, face = 'front') {
  if (!d.portCount) return '';
  const show = new Set(facePorts(d, face));
  if (!show.size) return '';
  const seen = face === 'any' ? 'front' : deviceSideFrom(d, face);
  const sideOf = (p) => (portThrough(d, p) ? seen : 'front');
  let budget = 64; // keep huge port counts from overflowing the block
  const groups = portGroups(d).map((g) => {
    const ports = g.ports.filter((p) => show.has(p)).slice(0, Math.max(0, budget));
    budget -= ports.length;
    if (!ports.length) return '';
    const h = ports.map((p) => {
      const c = cableAt(d.id, p, sideOf(p)) || (portThrough(d, p) && face === 'any' ? cableAt(d.id, p, 'rear') : null);
      return `<i class="k-${portKind(d, p)} ${c ? 'on' : ''}" data-pd="${d.id}" data-pp="${p}" ${c ? `data-hp style="--pc:${esc(c.color)}"` : ''}></i>`;
    }).join('');
    return `<div class="pg" style="--rows:${Math.min(g.rows, d.height * 2)}">${h}</div>`;
  }).join('');
  return `<div class="dots ${hasRear(d) && seen === 'rear' ? 'mirror' : ''}">${groups}</div>`;
}

function chip(d) {
  return `<div class="chip ${d.id === ui.deviceId ? 'sel' : ''}" draggable="true" data-drag="${d.id}" data-action="select-device"
    data-id="${d.id}" style="--c:${esc(devColor(d))}" title="${esc(d.name)}${d.ip ? ` (${esc(d.ip)})` : ''}">${esc(d.name)}<small>${d.ip ? `<span class="ip">${esc(d.ip)}</span>` : esc(typeOf(d).label)}</small></div>`;
}

function zones(r) {
  const side = db.devices.filter((d) => d.rackId === r.id && d.u == null);
  const off = db.devices.filter((d) => (!d.rackId || !rack(d.rackId)) && !onShelf(d));
  return `
    <div class="zone" data-zone="side" data-rack="${r.id}">
      <h4>0U / side-mounted <small>vertical PDUs, cable trays — drag here</small></h4>
      <div class="chips">${side.map(chip).join('') || '<span class="muted">Nothing here</span>'}</div>
    </div>
    <div class="zone" data-zone="off">
      <h4>Not in a rack <small>wall jacks, desks, other rooms</small></h4>
      <div class="chips">${off.map(chip).join('')}<button class="small" data-action="add-off">+ Add</button></div>
    </div>`;
}

/* ----- shelves standing beside the rack ----- */
function shelvesBeside(r) {
  // a shelf whose rack was deleted shows under every rack, so it is never lost
  const list = (db.shelves || []).filter((x) => x.rackId === r.id || !rack(x.rackId));
  return `<div class="shelves">
    <div class="shelves-h"><h4>Shelves <small>computers and gear beside the rack — drag to rearrange</small></h4>
      <button class="small" data-action="new-shelf">+ Shelf</button></div>
    ${list.map(shelfView).join('')}
  </div>`;
}
function shelfView(sh) {
  const count = db.devices.filter((d) => d.shelfId === sh.id).length;
  let levels = '';
  for (let L = sh.levels; L >= 1; L--) {
    const items = shelfItems(sh.id, L);
    levels += `<div class="shelf-level">
      ${sh.levels > 1 ? `<div class="shelf-num" title="Level ${L}">${L}</div>` : ''}
      <div class="shelf-bay" data-shelf="${sh.id}" data-level="${L}">
        ${items.map(shelfItem).join('')}
        <button class="shelf-add" data-action="add-shelf-at" data-shelf="${sh.id}" data-level="${L}" title="Add a device on this level">+</button>
      </div>
    </div>`;
  }
  return `<div class="shelf">
    <div class="shelf-head"><span>${esc(sh.name)}</span>
      <small>${sh.levels} level${sh.levels > 1 ? 's' : ''} · ${count} device${count === 1 ? '' : 's'}${sh.notes ? ` · ${esc(sh.notes)}` : ''}</small>
      <button class="small" data-action="edit-shelf" data-id="${sh.id}">Edit</button></div>
    <div class="shelf-body">${levels}</div>
  </div>`;
}
function shelfItem(d) {
  const tall = d.type === 'desktop' || ((d.type === 'server' || d.type === 'storage') && d.height > 1);
  return `<div class="sitem t-${d.type} ${tall ? 'tall' : ''} face-${d.face || 'dark'} ${d.id === ui.deviceId ? 'sel' : ''}" draggable="true" data-drag="${d.id}"
      data-action="select-device" data-id="${d.id}" title="${esc(d.name)}${d.ip ? ` (${esc(d.ip)})` : ''} — ${esc(uRange(d))}" style="--c:${esc(devColor(d))}">
    <span class="sitem-pos">${d.shelfPos}</span>
    <b>${esc(d.name)}</b><small>${d.ip ? `<span class="ip">${esc(d.ip)}</span>` : esc(d.model || typeOf(d).label)}</small>
    ${portDots(d, 'any')}
  </div>`;
}

function openShelfDialog(sh) {
  const v = sh || { name: `Shelf ${(db.shelves || []).length + 1}`, levels: 3, rackId: ui.rackId, notes: '' };
  const rackOpts = '<option value="">No rack</option>' + db.racks.map((r) => `<option value="${r.id}" ${r.id === v.rackId ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
  openDialog(sh ? 'Edit shelf' : 'New shelf', `<div class="grid2">
      <label class="span2">Name<input name="name" required autofocus value="${esc(v.name)}" placeholder="e.g. Wire shelf left of rack"></label>
      <label>Levels<input type="number" name="levels" min="1" max="12" required value="${v.levels}"></label>
      <label>Stands beside<select name="rackId">${rackOpts}</select></label>
      <label class="span2">Notes<textarea name="notes" rows="2">${esc(v.notes)}</textarea></label>
    </div>`, {
    submitLabel: sh ? 'Save' : 'Create shelf',
    extraFooter: sh ? '<button type="button" class="danger" data-dlg="delete-shelf">Delete shelf</button>' : '',
    onSubmit(f) {
      const name = f.name.value.trim();
      const levels = parseInt(f.levels.value, 10);
      if (!name) return 'Name is required.';
      if (!(levels >= 1 && levels <= 12)) return 'Levels must be between 1 and 12.';
      mutate(() => {
        db.shelves ||= [];
        const t = sh || { id: uid('s') };
        Object.assign(t, { name, levels, rackId: f.rackId.value || null, notes: f.notes.value.trim() });
        if (!sh) db.shelves.push(t);
        // levels removed: their devices move down onto the new top level
        db.devices.filter((d) => d.shelfId === t.id && d.shelfLevel > levels).sort((a, b) => a.shelfLevel - b.shelfLevel || a.shelfPos - b.shelfPos)
          .forEach((d) => placeOnShelf(d, t.id, levels));
        if (t.rackId) ui.rackId = t.rackId;
      });
    },
    async onClick(e) {
      if (e.target.closest('[data-dlg]')?.dataset.dlg !== 'delete-shelf') return;
      const n = db.devices.filter((d) => d.shelfId === sh.id).length;
      if (!await ask(n ? `Its ${n} device(s) and their cables are kept and moved to “Not in a rack”.` : 'The shelf is empty.',
        { title: `Delete shelf “${sh.name}”?`, confirmText: 'Delete shelf', danger: true })) return;
      dlg.close();
      mutate(() => {
        db.devices.forEach((d) => { if (d.shelfId === sh.id) d.shelfId = null; });
        db.shelves = db.shelves.filter((x) => x.id !== sh.id);
      });
    },
  });
}

function rackSummary(r) {
  const inRack = db.devices.filter((d) => d.rackId === r.id).sort((a, b) => (b.u ?? -1) - (a.u ?? -1));
  const ids = new Set(inRack.map((d) => d.id));
  const cables = db.cables.filter((c) => ids.has(c.a.d) || ids.has(c.b.d));
  const usedU = inRack.reduce((s, d) => s + (d.u != null ? d.height : 0), 0);
  const ports = inRack.reduce((s, d) => s + d.portCount, 0);
  const portsUsed = inRack.reduce((s, d) => s + usedPorts(d), 0);
  return `<div class="card">
    <div class="dd-head" style="--c:var(--accent)">
      <div><h2>${esc(r.name)}</h2><div class="muted">${esc(r.location || 'No location set')}</div></div>
      <div class="btns"><button data-action="edit-rack">Edit rack</button><button class="primary" data-action="add-device">+ Add device</button></div>
    </div>
    ${r.notes ? `<p style="white-space:pre-wrap">${esc(r.notes)}</p>` : ''}
    <div class="stats">
      <div class="stat"><b>${usedU}/${r.units}</b><span>rack units used</span></div>
      <div class="stat"><b>${inRack.length}</b><span>devices</span></div>
      <div class="stat"><b>${portsUsed}/${ports}</b><span>ports in use</span></div>
      <div class="stat"><b>${cables.length}</b><span>cables</span></div>
    </div>
    <ul class="tips">
      <li>Click an empty <b>+</b> slot in the rack to add a device there.</li>
      <li>Switch the view to <b>Rear</b> or <b>Both</b> to plan the back of the rack. Half-depth gear on the front and rear rails can share a U.</li>
      <li>Drag devices to move them between U positions, the 0U area, or off-rack.</li>
      <li>Select a device, then a port, to connect a cable or trace its full path.</li>
      <li>Patch panels have a <b>front</b> and <b>rear</b> on every port — traces pass through them.</li>
    </ul>
  </div>
  ${inRack.length ? `<div class="card"><h3 style="margin-bottom:8px">Devices in this rack</h3>
    <table class="compact"><thead><tr><th>Position</th><th>Name</th><th>Type</th><th>Ports</th></tr></thead><tbody>
    ${inRack.map((d) => `<tr class="clickable" data-action="select-device" data-id="${d.id}">
      <td>${uRange(d)}</td><td><span class="swatch" style="background:${esc(devColor(d))}"></span> ${esc(d.name)}</td>
      <td>${esc(typeOf(d).label)}</td><td>${d.portCount ? `${usedPorts(d)}/${d.portCount}` : '—'}</td></tr>`).join('')}
    </tbody></table></div>` : ''}`;
}

function deviceDetail(d) {
  const r = rack(d.rackId);
  const sideTxt = { front: 'on the front', rear: 'on the rear', mixed: 'front and rear' }[portsSideSummary(d)];
  const mounting = r && d.u != null ? `${MOUNTS[mountOf(d)]}${d.portCount && d.type !== 'patch-panel' ? ` · ports ${sideTxt}` : ''}` : '';
  const meta = [['Mounting', mounting], ['Model', d.model], ['Serial', d.serial], ['Notes', d.notes]].filter(([, v]) => v);
  const dupes = ipDupes(d.ip, d.id);
  return `<div class="card">
    <div class="dd-head" style="--c:${esc(devColor(d))}">
      <div><h2>${esc(d.name)}</h2>
        <div class="muted">${esc(typeOf(d).label)} · ${r ? `${esc(r.name)} · ` : ''}${uRange(d)}${d.u != null ? ` · ${d.height}U` : ''}</div></div>
      <div class="btns">
        <button data-action="edit-device" data-id="${d.id}">Edit</button>
        <button data-action="dup-device" data-id="${d.id}">Duplicate</button>
        <button data-action="save-model" data-id="${d.id}" title="Save this device's ports and size as a reusable model">Save as model</button>
        <button class="danger" data-action="delete-device" data-id="${d.id}">Delete</button>
        <button data-action="close-detail" title="Close (Esc)">✕</button>
      </div>
    </div>
    <dl class="meta">
      <dt>IP / host</dt><dd><input class="ip-input" data-dev-ip="${d.id}" value="${esc(d.ip)}" placeholder="e.g. 192.168.1.10 (Enter to save)" spellcheck="false" autocomplete="off">
        ${dupes.length ? `<div class="warn">Also used by ${dupes.map((x) => `<a data-action="select-device" data-id="${x.id}">${esc(x.name)}</a>`).join(', ')}</div>` : ''}</dd>
      ${meta.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}
    </dl>
    ${d.portCount ? portsSection(d) : '<p class="muted">This device has no ports. Edit it to add some.</p>'}
    ${d.portCount && ui.port ? portDetail(d, ui.port) : ''}
  </div>
  ${connectionsCard(d)}`;
}

function portsSection(d) {
  const tile = (p) => {
    const panel = portThrough(d, p);
    const f = cableAt(d.id, p, 'front');
    const rr = panel ? cableAt(d.id, p, 'rear') : null;
    const label = d.portLabels?.[p];
    const spec = portSpec(d, p);
    const tip = [portName(d, p) + (label ? ` “${label}”` : ''), spec, !panel && portSide(d, p) === 'rear' ? 'On the rear of the device' : null,
      f ? `${panel ? 'Front' : ''}→ ${epText(otherEnd(f, { d: d.id, p, s: 'front' }))}` : (panel ? 'Front: free' : 'Free'),
      panel ? (rr ? `Rear → ${epText(otherEnd(rr, { d: d.id, p, s: 'rear' }))}` : 'Rear: free') : null].filter(Boolean).join('\n');
    const def = portDef(d, p);
    const sub = def ? (def.kind === 'rj45' ? def.speed : PORT_KINDS[def.kind].replace('SFP/', '')) : '';
    return `<button class="port k-${portKind(d, p)} ${f || rr ? 'on' : ''} ${panel ? 'panel' : ''} ${ui.port === p ? 'sel' : ''}" data-action="select-port" data-p="${p}" data-pd="${d.id}" data-pp="${p}" ${f || rr ? 'data-hp' : `title="${esc(tip)}"`}>
      ${p}${sub ? `<small>${esc(sub)}</small>` : ''}${panel && rr ? `<span class="bar r" style="--bc:${esc(rr.color)}"></span>` : ''}${f ? `<span class="bar f" style="--bc:${esc(f.color)}"></span>` : ''}${label ? '<span class="has-label"></span>' : ''}${!panel && portSide(d, p) === 'rear' ? '<span class="rear-mark" title="On the rear">R</span>' : ''}
    </button>`;
  };
  const groups = portGroups(d);
  const body = groups.length > 1
    ? `<div class="port-groups">${groups.map((g) => `<div class="port-group"><div class="pg-h">${esc(groupLabel(d, g.ports) || 'Ports')}</div>
        <div class="ports" style="grid-template-columns:repeat(${Math.min(g.ports.length, 12)}, 44px)">${g.ports.map(tile).join('')}</div></div>`).join('')}</div>`
    : `<div class="ports">${groups[0].ports.map(tile).join('')}</div>`;
  return `<div class="section-h"><h3>Ports</h3><span class="legend">${usedPorts(d)}/${d.portCount} in use${hasRear(d) ? ' · pass-through ports: top bar = rear, bottom bar = front' : ''} · dot = has label${d.type !== 'patch-panel' && portsSideSummary(d) !== 'front' ? ' · R = on the rear' : ''}</span></div>
    ${body}`;
}

function portDetail(d, p) {
  const sides = portThrough(d, p) ? ['front', 'rear'] : ['front'];
  const rows = sides.map((s) => {
    const ep = { d: d.id, p, s };
    const c = cableAt(d.id, p, s);
    let body;
    if (c) {
      const o = otherEnd(c, ep);
      body = `<div class="conn"><span class="swatch" style="background:${esc(c.color)}"></span>
        <div><a data-action="goto" data-d="${o.d}" data-p="${o.p}">${esc(epText(o))}</a><div class="muted">${esc(cableDesc(c))}${c.notes ? ` — ${esc(c.notes)}` : ''}</div></div>
        <div class="btns"><button class="small" data-action="edit-cable" data-id="${c.id}">Edit</button>
        <button class="small danger" data-action="disconnect" data-id="${c.id}">Disconnect</button></div></div>`;
    } else {
      body = `<div><button class="small primary" data-action="connect" data-d="${d.id}" data-p="${p}" data-s="${s}">+ Connect cable</button> <span class="muted">free</span></div>`;
    }
    return `<div class="side"><div class="side-name">${sides.length > 1 ? s : 'Cable'}</div>${body}</div>`;
  }).join('');

  const seq = fullTrace(d.id, p);
  const trace = seq.length >= 3 ? `<div class="trace"><h4>Path trace</h4><ol>${seq.map((it) => {
    if (it.kind === 'cable') return `<li class="tc" style="--cc:${esc(it.cable.color)}">${esc(cableDesc(it.cable))}</li>`;
    const td = dev(it.d);
    if (!td) return '<li class="tp">(missing device)</li>';
    const tr = rack(td.rackId);
    return `<li class="tp ${it.self ? 'self' : ''}"><a data-action="goto" data-d="${td.id}" data-p="${it.p}">${esc(td.name)}</a> ·
      ${esc(portName(td, it.p))}${td.portLabels?.[it.p] ? ` “${esc(td.portLabels[it.p])}”` : ''}
      <small>${tr ? esc(tr.name) + ' ' : ''}${uRange(td)}${portThrough(td, it.p) ? ' · passes front ↔ rear' : ''}</small></li>`;
  }).join('')}</ol></div>` : '';

  const def = portDef(d, p) || { name: '', kind: 'rj45', speed: '' };
  const spec = portSpec(d, p);
  return `<div class="port-detail">
    <div class="pd-head"><h3>${esc(portName(d, p))}</h3>
      <input data-port-label="${p}" value="${esc(d.portLabels?.[p] || '')}" placeholder="Port label, e.g. “Office 101” (Enter to save)"></div>
    ${spec ? `<div class="muted" style="margin:-4px 0 8px">${esc(spec)}</div>` : ''}
    ${rows}${trace}
    <details class="port-spec" ${ui.specOpen ? 'open' : ''}><summary>Port hardware (name, connector, speed, PoE, role, side)</summary>
      <div class="spec-grid">
        <label>Name<input data-port-field="name" value="${esc(def.name)}" placeholder="${esc(portName({ ...d, ports: null }, p))}"></label>
        <label>Connector<select data-port-field="kind">${Object.entries(PORT_KINDS).map(([k, l]) => `<option value="${k}" ${k === def.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Speed<input data-port-field="speed" value="${esc(def.speed)}" placeholder="1G, 2.5G, 10G…"></label>
        <label>PoE<input data-port-field="poe" value="${esc(def.poe || '')}" placeholder="PoE, PoE+, PoE++"></label>
        <label>Role<input data-port-field="role" value="${esc(def.role || '')}" placeholder="WAN, LAN, uplink…"></label>
        <label>Faceplate group<input type="number" min="1" data-port-field="group" value="${(def.group ?? 0) + 1}"></label>
        ${d.type === 'patch-panel' ? '' : `<label title="Keystone slots and other ports with a front and a rear: cables connect to either, and traces pass through">Pass-through<select data-port-field="through">${[['no', 'No'], ['yes', 'Yes, front + rear']].map(([k, l]) => `<option value="${k}" ${(k === 'yes') === !!def.through ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
        ${portThrough(d, p) ? '' : `<label>Side of device<select data-port-field="side">${['front', 'rear'].map((k) => `<option value="${k}" ${k === portSide(d, p) ? 'selected' : ''}>${FACE_NAMES[k]}</option>`).join('')}</select></label>`}
      </div>
    </details>
  </div>`;
}

function connectionsCard(d) {
  const cs = cablesOf(d.id);
  if (!cs.length) return '';
  const rows = cs.map((c) => {
    const mine = c.a.d === d.id ? c.a : c.b;
    const o = otherEnd(c, mine);
    return { mine, o, c };
  }).sort((x, y) => x.mine.p - y.mine.p || x.mine.s.localeCompare(y.mine.s));
  return `<div class="card"><h3 style="margin-bottom:8px">Connections (${cs.length})</h3>
    <table class="compact"><thead><tr><th>Port</th><th>Connected to</th><th>Cable</th></tr></thead><tbody>
    ${rows.map(({ mine, o, c }) => `<tr><td><a data-action="goto" data-d="${d.id}" data-p="${mine.p}">${esc(portName(d, mine.p))}${portThrough(d, mine.p) ? ` (${mine.s})` : ''}</a></td>
      <td><a data-action="goto" data-d="${o.d}" data-p="${o.p}">${esc(epText(o))}</a></td>
      <td><span class="swatch" style="background:${esc(c.color)}"></span> ${esc(cableDesc(c))}</td></tr>`).join('')}
    </tbody></table></div>`;
}

/* ----- devices table ----- */
function devicesView() {
  return `<div class="table-view">
    <div class="tv-head"><h2>Devices</h2><input id="devFilter" placeholder="Filter by name, type, model, IP…" value="${esc(ui.devFilter)}">
      <span class="spacer"></span><button data-action="export-devices-csv">Export CSV</button><button class="primary" data-action="add-device">+ Add device</button></div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th><button class="th-sort ${ui.devSort === 'ip' ? 'on' : ''}" data-action="sort-devices-ip" title="Sort by IP address (click again for location order)">IP / host ${ui.devSort === 'ip' ? '▲' : '↕'}</button></th><th>Type</th><th>Rack</th><th>Position</th><th>Ports</th><th>Model</th><th>Notes</th></tr></thead>
    <tbody id="devBody">${devRows()}</tbody></table></div></div>`;
}
function devRows() {
  const q = ui.devFilter.trim().toLowerCase();
  const list = db.devices
    .map((d) => ({ d, r: rack(d.rackId) }))
    .filter(({ d, r }) => !q || [d.name, typeOf(d).label, d.model, d.serial, d.ip, d.notes, r?.name].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (ui.devSort === 'ip' ? (!a.d.ip - !b.d.ip) || ipKey(a.d.ip).localeCompare(ipKey(b.d.ip)) : 0)
      || (a.r?.name || '￿').localeCompare(b.r?.name || '￿') || (b.d.u ?? -1) - (a.d.u ?? -1) || a.d.name.localeCompare(b.d.name));
  const counts = {};
  db.devices.forEach((x) => { const k = x.ip?.trim().toLowerCase(); if (k) counts[k] = (counts[k] || 0) + 1; });
  if (!list.length) return '<tr><td colspan="8" class="muted">No devices match.</td></tr>';
  return list.map(({ d, r }) => `<tr class="clickable" data-action="select-device" data-id="${d.id}">
    <td><span class="swatch" style="background:${esc(devColor(d))}"></span> ${esc(d.name)}</td>
    <td class="ip">${esc(d.ip)}${counts[d.ip?.trim().toLowerCase()] > 1 ? ' <span class="warn" title="Another device has this IP">duplicate</span>' : ''}</td><td>${esc(typeOf(d).label)}</td>
    <td>${esc(r?.name || '—')}</td><td>${uRange(d)}</td><td>${d.portCount ? `${usedPorts(d)}/${d.portCount}` : '—'}</td>
    <td>${esc(d.model)}</td><td class="notes">${esc(d.notes)}</td></tr>`).join('');
}

/* ----- cables table ----- */
function cablesView() {
  return `<div class="table-view">
    <div class="tv-head"><h2>Cables</h2><input id="cableFilter" placeholder="Filter by label, device, port, type…" value="${esc(ui.cableFilter)}">
      <span class="spacer"></span><button data-action="export-cables-csv">Export CSV</button><button class="primary" data-action="add-cable">+ Add cable</button></div>
    <div class="table-wrap"><table><thead><tr><th>Label</th><th>From</th><th>To</th><th>Type</th><th>Length</th><th>Notes</th><th></th></tr></thead>
    <tbody id="cableBody">${cableRows()}</tbody></table></div></div>`;
}
function cableRows() {
  const q = ui.cableFilter.trim().toLowerCase();
  const list = db.cables
    .filter((c) => !q || [c.label, c.type, colorName(c.color), c.length, c.notes, epText(c.a), epText(c.b)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (a.label || '').localeCompare(b.label || '', undefined, { numeric: true }));
  if (!list.length) return `<tr><td colspan="7" class="muted">${db.cables.length ? 'No cables match.' : 'No cables yet — select a device port to connect one.'}</td></tr>`;
  return list.map((c) => `<tr>
    <td><span class="swatch" style="background:${esc(c.color)}" title="${esc(colorName(c.color))}"></span> ${esc(c.label || '—')}</td>
    <td><a data-action="goto" data-d="${c.a.d}" data-p="${c.a.p}">${esc(epText(c.a))}</a></td>
    <td><a data-action="goto" data-d="${c.b.d}" data-p="${c.b.p}">${esc(epText(c.b))}</a></td>
    <td>${esc(c.type)}</td><td>${esc(c.length)}</td><td class="notes">${esc(c.notes)}</td>
    <td class="actions"><button class="small" data-action="edit-cable" data-id="${c.id}">Edit</button>
      <button class="small danger" data-action="delete-cable" data-id="${c.id}">Delete</button></td></tr>`).join('');
}

/* ---------------- dialogs ---------------- */
const dlg = $('#dlg');
/* ---------------- confirmations (SweetAlert2) ----------------
 * vendor/sweetalert2.all.min.js. Enter confirms, Escape cancels. When a form dialog is open the popup is
 * placed inside it, so it shows above it. Falls back to the browser's own boxes if the library didn't load. */
const swalOpts = (danger) => ({
  target: dlg.open ? dlg : 'body', theme: 'auto', buttonsStyling: false, reverseButtons: true,
  focusConfirm: true, allowEnterKey: true, returnFocus: true,
  customClass: { popup: 'racky-swal', confirmButton: danger ? 'danger-fill' : 'primary', cancelButton: '', input: 'racky-swal-input' },
});
async function ask(text, { title = 'Are you sure?', confirmText = 'OK', danger = false } = {}) {
  if (!window.Swal) return confirm(`${title}\n\n${text}`);
  const r = await Swal.fire({ ...swalOpts(danger), title, text, icon: danger ? 'warning' : 'question', showCancelButton: true, confirmButtonText: confirmText });
  return r.isConfirmed;
}
async function tell(text, { title = '', icon = 'error' } = {}) {
  if (!window.Swal) { alert(text); return; }
  await Swal.fire({ ...swalOpts(false), title, text, icon });
}
async function askText(title, value = '', { confirmText = 'OK', text = '' } = {}) {
  if (!window.Swal) return prompt(title, value);
  const r = await Swal.fire({ ...swalOpts(false), title, text, input: 'text', inputValue: value, showCancelButton: true, confirmButtonText: confirmText });
  return r.isConfirmed ? r.value : null;
}
const swalOpen = () => !!window.Swal?.isVisible();

let dlgHandlers = {};

function openDialog(title, body, { onSubmit, onChange, onClick, submitLabel = 'Save', extraFooter = '' }) {
  dlg.innerHTML = `<form method="dialog">
    <header><h3>${esc(title)}</h3><button type="button" class="x" data-close aria-label="Close">✕</button></header>
    <div class="dlg-body">${body}</div>
    <div class="err" id="dlgErr"></div>
    <footer>${extraFooter}<span class="spacer"></span><button type="button" data-close>Cancel</button>
      <button type="submit" class="primary">${esc(submitLabel)}</button></footer></form>`;
  dlgHandlers = { onSubmit, onChange, onClick };
  dlg.showModal();
  const af = $('[autofocus]', dlg);
  if (af) { af.focus(); af.select?.(); }
}
dlg.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = await dlgHandlers.onSubmit?.(e.target);
  if (err) $('#dlgErr').textContent = err;
  else dlg.close();
});
dlg.addEventListener('click', (e) => {
  if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); return; }
  dlgHandlers.onClick?.(e, $('form', dlg));
});
dlg.addEventListener('cancel', (e) => { if (swalOpen()) e.preventDefault(); });
dlg.addEventListener('change', (e) => dlgHandlers.onChange?.(e, $('form', dlg)));
dlg.addEventListener('input', (e) => dlgHandlers.onChange?.(e, $('form', dlg)));

/* ----- rack dialog ----- */
function openRackDialog(r) {
  const v = r || { name: `Rack ${db.racks.length + 1}`, units: 42, location: '', notes: '' };
  openDialog(r ? 'Rack settings' : 'New rack', `<div class="grid2">
      <label class="span2">Name<input name="name" required autofocus value="${esc(v.name)}"></label>
      <label>Height (U)<input type="number" name="units" min="1" max="60" required value="${v.units}"></label>
      <label>Location<input name="location" value="${esc(v.location)}" placeholder="e.g. Basement closet"></label>
      <label class="span2">Notes<textarea name="notes" rows="3">${esc(v.notes)}</textarea></label>
    </div>`, {
    submitLabel: r ? 'Save' : 'Create rack',
    extraFooter: r ? '<button type="button" class="danger" data-dlg="delete-rack">Delete rack</button><button type="button" class="danger" data-dlg="clear-all">Delete ALL data</button>' : '',
    onSubmit(f) {
      const name = f.name.value.trim();
      const units = parseInt(f.units.value, 10);
      if (!name) return 'Name is required.';
      if (!(units >= 1 && units <= 60)) return 'Height must be between 1 and 60U.';
      if (r) {
        const over = db.devices.filter((d) => d.rackId === r.id && d.u != null && d.u + d.height - 1 > units);
        if (over.length) return `Can't shrink: ${over.map((d) => d.name).join(', ')} sit above U${units}. Move them first.`;
      }
      mutate(() => {
        if (r) Object.assign(r, { name, units, location: f.location.value.trim(), notes: f.notes.value.trim() });
        else {
          const nr = { id: uid('r'), name, units, location: f.location.value.trim(), notes: f.notes.value.trim() };
          db.racks.push(nr);
          ui.rackId = nr.id; ui.deviceId = null; ui.port = null; ui.tab = 'rack';
        }
      });
    },
    async onClick(e) {
      const a = e.target.closest('[data-dlg]')?.dataset.dlg;
      if (a === 'delete-rack') {
        const n = db.devices.filter((d) => d.rackId === r.id).length;
        if (!await ask(n ? `Its ${n} device(s) and their cables are kept and moved to “Not in a rack”.` : 'The rack is empty.',
          { title: `Delete rack “${r.name}”?`, confirmText: 'Delete rack', danger: true })) return;
        dlg.close();
        mutate(() => {
          db.devices.forEach((d) => { if (d.rackId === r.id) { d.rackId = null; d.u = null; } });
          db.racks = db.racks.filter((x) => x.id !== r.id);
          (db.shelves || []).forEach((x) => { if (x.rackId === r.id) x.rackId = null; });
          ui.rackId = db.racks[0]?.id ?? null;
        });
      } else if (a === 'clear-all') {
        if (!await ask('Every rack, shelf, device and cable is removed. You can still Undo right after.',
          { title: 'Delete ALL data?', confirmText: 'Delete everything', danger: true })) return;
        dlg.close();
        mutate(() => { db = { version: 1, racks: [], shelves: [], devices: [], cables: [], library: db.library || [] }; ui.deviceId = null; ui.port = null; });
      }
    },
  });
}

/* ----- device dialog ----- */
function modelOptions(sel) {
  const byVendor = {};
  for (const m of allModels()) (byVendor[m.custom ? 'My models' : m.vendor] ||= []).push(m);
  return '<option value="">Custom (no model)</option>' + Object.entries(byVendor).map(([v, ms]) =>
    `<optgroup label="${esc(v)}">${ms.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.custom && m.vendor !== 'Custom' ? `${m.vendor} ${m.model}` : m.model)} — ${m.height}U, ${m.ports.length} ports</option>`).join('')}</optgroup>`).join('');
}

function openDeviceDialog(d, defaults = {}) {
  const t0 = defaults.type || 'server';
  const v = d ? { ...d } : {
    name: '', type: t0, rackId: null, u: null, height: TYPES[t0].height, portCount: TYPES[t0].ports,
    portPrefix: '', model: '', serial: '', ip: '', notes: '', color: TYPES[t0].color, face: 'dark', templateId: null, ...defaults,
  };
  let colorTouched = !!d && devColor(d).toLowerCase() !== typeOf(d).color.toLowerCase();
  let autoName = d ? null : v.name; // name we filled in ourselves (safe to replace when the model changes)
  const typeOpts = Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === v.type ? 'selected' : ''}>${t.label}</option>`).join('');
  const curShelf = v.shelfId && shelf(v.shelfId);
  const rackOpts = '<option value="">Not in a rack</option>'
    + `<optgroup label="Racks">${db.racks.map((r) => `<option value="${r.id}" ${!curShelf && r.id === v.rackId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</optgroup>`
    + ((db.shelves || []).length ? `<optgroup label="Shelves">${db.shelves.map((x) => `<option value="shelf:${x.id}" ${curShelf && x.id === v.shelfId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : '');
  const posLabel = (sh) => (sh ? `Shelf level (1 = bottom, max ${sh.levels})` : 'Position (lowest U)');
  const faceOpts = Object.entries(FACES).map(([k, l]) => `<option value="${k}" ${k === (v.face || 'dark') ? 'selected' : ''}>${l}</option>`).join('');
  const curModel = findModel(v.templateId);
  const mountOpts = Object.entries(MOUNTS).map(([k, l]) => `<option value="${k}" ${k === mountOf(v) ? 'selected' : ''}>${l}</option>`).join('');
  const sideNow = d ? portsSideSummary(d) : 'front';
  const sideOpts = (cur) => [['front', 'Front of the device'], ['rear', 'Rear of the device'], ...(cur === 'mixed' ? [['mixed', 'Mixed (set per port)']] : [])]
    .map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${l}</option>`).join('');

  openDialog(d ? `Edit ${d.name}` : 'Add device', `<div class="grid2">
      <label class="span2">Device model<select name="templateId">${modelOptions(v.templateId)}</select></label>
      <div class="span2 model-note muted" id="modelNote">${esc(curModel?.notes || 'Pick a real-world model to get its exact ports, speeds and size, or build your own below.')}</div>
      <label class="span2">Name<input name="name" required autofocus value="${esc(v.name)}" placeholder="e.g. Core Switch"></label>
      <label class="span2">IP address / hostname<input name="ip" value="${esc(v.ip)}" placeholder="e.g. 192.168.1.10 or nas.home.lan" spellcheck="false" autocomplete="off"></label>
      <label>Type<select name="type">${typeOpts}</select></label>
      <label>Color / faceplate<span class="pair"><input type="color" name="color" value="${esc(devColor(v))}"><select name="face">${faceOpts}</select></span></label>
      <label>Location<select name="rackId">${rackOpts}</select></label>
      <label>Height (U)<input type="number" name="height" min="1" max="60" value="${v.height}"></label>
      <label><span id="posLabel">${posLabel(curShelf)}</span><input type="number" name="u" min="1" value="${curShelf ? v.shelfLevel || 1 : v.u ?? ''}" placeholder="${curShelf ? '' : 'blank = 0U / side-mounted'}" ${v.rackId || curShelf ? '' : 'disabled'}></label>
      <label>Number of ports<input type="number" name="portCount" min="0" max="512" value="${v.portCount}"></label>
      <label title="Half-depth gear (e.g. a patch panel in front, a small switch behind) can share a U with gear on the other face">Mounting<select name="mount">${mountOpts}</select></label>
      <label title="Which face of the device its ports are on. Change single ports under Port hardware.">Ports are on the<select name="portSide">${sideOpts(sideNow)}</select></label>
      <label class="span2">Port name prefix<input name="portPrefix" value="${esc(v.portPrefix)}" placeholder="e.g. eth, Gi1/0/, Outlet  — used for ports without their own name"></label>
      <label>Model / part no.<input name="model" value="${esc(v.model)}"></label>
      <label>Serial<input name="serial" value="${esc(v.serial)}"></label>
      <label class="span2">Notes<textarea name="notes" rows="3">${esc(v.notes)}</textarea></label>
    </div>`, {
    submitLabel: d ? 'Save' : 'Add device',
    extraFooter: curModel?.custom ? '<button type="button" class="danger" data-dlg="delete-model">Delete model from library</button>' : '',
    onChange(e, f) {
      const n = e.target.name;
      if (n === 'color' && e.type === 'input') colorTouched = true;
      if (n === 'name' && e.type === 'input') autoName = null;
      if (n === 'templateId' && e.type === 'change') {
        const m = findModel(f.templateId.value);
        $('#modelNote').textContent = m ? m.notes || '' : 'Custom device — set ports and size yourself.';
        if (!m) return;
        f.type.value = m.type;
        f.height.value = m.height;
        f.portCount.value = m.ports.length;
        f.face.value = m.face || 'dark';
        f.model.value = m.custom ? m.model : `${m.vendor} ${m.model}`;
        if (!colorTouched) f.color.value = m.color || TYPES[m.type].color;
        if (!f.name.value.trim() || f.name.value === autoName) { f.name.value = m.short || m.model; autoName = f.name.value; }
        f.portSide.innerHTML = sideOpts(portsSideSummary({ portCount: m.ports.length, ports: m.ports }));
        const r = rack(f.rackId.value);
        if (r && f.u.value !== '' && !fits(r, +f.u.value, m.height, d?.id, f.mount.value)) f.u.value = firstFree(r, m.height, d?.id, f.mount.value) ?? '';
      }
      if (n === 'mount' && e.type === 'change') {
        const r = rack(f.rackId.value);
        const h = parseInt(f.height.value, 10) || 1;
        if (r && f.u.value !== '' && !fits(r, +f.u.value, h, d?.id, f.mount.value)) f.u.value = firstFree(r, h, d?.id, f.mount.value) ?? '';
      }
      if (n === 'type' && e.type === 'change') {
        const t = TYPES[f.type.value];
        if (!colorTouched) f.color.value = t.color;
        if (!d && !f.templateId.value) { f.height.value = t.height; f.portCount.value = t.ports; }
      }
      if (n === 'rackId' && e.type === 'change') {
        const r = rack(f.rackId.value);
        const sh = f.rackId.value.startsWith('shelf:') ? shelf(f.rackId.value.slice(6)) : null;
        $('#posLabel').textContent = posLabel(sh);
        f.u.placeholder = sh ? '' : 'blank = 0U / side-mounted';
        f.u.disabled = !r && !sh;
        f.u.value = sh ? 1 : r ? (firstFree(r, parseInt(f.height.value, 10) || 1, d?.id, f.mount.value) ?? '') : '';
      }
    },
    async onClick(e, f) {
      if (e.target.closest('[data-dlg]')?.dataset.dlg !== 'delete-model') return;
      const m = curModel;
      if (!await ask('Devices already using it keep their ports.', { title: `Remove “${m.model}” from your model library?`, confirmText: 'Remove model', danger: true })) return;
      dlg.close();
      mutate(() => {
        db.library = db.library.filter((x) => x.id !== m.id);
        db.devices.forEach((x) => { if (x.templateId === m.id) x.templateId = null; });
      });
    },
    async onSubmit(f) {
      const name = f.name.value.trim();
      const type = f.type.value;
      const height = parseInt(f.height.value, 10);
      if (!name) return 'Name is required.';
      if (!(height >= 1)) return 'Height must be at least 1U.';
      const sh = f.rackId.value.startsWith('shelf:') ? shelf(f.rackId.value.slice(6)) : null;
      const level = sh ? Math.min(sh.levels, Math.max(1, parseInt(f.u.value, 10) || 1)) : null;
      const r = rack(f.rackId.value);
      const u = r && f.u.value !== '' ? parseInt(f.u.value, 10) : null;
      const mount = f.mount.value;
      if (r && u != null && !fits(r, u, height, d?.id, mount)) {
        const halfOk = mount === 'full' && ['front', 'rear'].find((m) => fits(r, u, height, d?.id, m));
        return `${r.name}: U${u}${height > 1 ? `–U${u + height - 1}` : ''} is occupied${mount === 'full' ? '' : ` on the ${mount}`} or outside the rack (U1–U${r.units}).`
          + (halfOk ? ` The ${halfOk} is free there: set Mounting to “${MOUNTS[halfOk]}”.` : '');
      }
      const ipDup = ipDupes(f.ip.value, d?.id);
      if (ipDup.length && !await ask(`${f.ip.value.trim()} is already set on ${ipDup.map((x) => x.name).join(', ')}.`, { title: 'Duplicate IP address', confirmText: 'Save anyway' })) {
        return 'Not saved: that IP is already in use.';
      }
      const portCount = Math.min(512, Math.max(0, parseInt(f.portCount.value, 10) || 0));
      const model = findModel(f.templateId.value);
      const modelChanged = (model?.id || null) !== (d?.templateId || null);
      let lost = [];
      if (d) {
        lost = db.cables.filter((c) => [c.a, c.b].some((ep) => ep.d === d.id && (ep.p > portCount || (ep.s === 'rear' && type !== 'patch-panel'
          && !((model && modelChanged ? model.ports : d.ports)?.[ep.p - 1]?.through)))));
        const msg = [modelChanged && model ? `Apply the ${model.model} port layout to this device (existing cables stay on the same port numbers).` : '',
          lost.length ? `${lost.length} cable(s) on ports that will no longer exist will be disconnected.` : ''].filter(Boolean).join('\n');
        if (msg && !await ask(msg, { title: 'Save these changes?', confirmText: 'Save', danger: lost.length > 0 })) return 'Not saved.';
      }
      mutate(() => {
        const target = d || { id: uid('d'), portLabels: {}, ports: null, portRows: null };
        Object.assign(target, {
          name, type, color: f.color.value, face: f.face.value, rackId: r ? r.id : null, u, height, portCount,
          portPrefix: f.portPrefix.value, model: f.model.value.trim(), serial: f.serial.value.trim(),
          ip: f.ip.value.trim(), notes: f.notes.value.trim(), templateId: model?.id || null, mount,
        });
        if (model && modelChanged) {
          target.ports = clone(model.ports);
          target.portRows = clone(model.rows || []);
          if (portCount !== model.ports.length) ensurePorts(target);
        } else if (target.ports) {
          ensurePorts(target);
        }
        const side = f.portSide.value;
        if (side !== 'mixed' && portCount && portsSideSummary(target) !== side) {
          ensurePorts(target).forEach((x) => { if (side === 'rear') x.side = 'rear'; else delete x.side; });
        }
        for (const k of Object.keys(target.portLabels)) if (+k > portCount) delete target.portLabels[k];
        if (!d) db.devices.push(target);
        if (sh) {
          if (target.shelfId !== sh.id || target.shelfLevel !== level || !d) placeOnShelf(target, sh.id, level, defaults.shelfIndex ?? Infinity);
        } else unshelve(target);
        if (lost.length) db.cables = db.cables.filter((c) => !lost.includes(c));
        if (r) ui.rackId = r.id;
        if (sh?.rackId && rack(sh.rackId)) ui.rackId = sh.rackId;
        ui.deviceId = target.id; ui.port = null; ui.tab = 'rack';
      });
    },
  });
}

async function saveAsModel(d) {
  const name = await askText('Save as a reusable model', d.model || d.name, { text: 'Model name:', confirmText: 'Save model' });
  if (!name?.trim()) return;
  mutate(() => {
    const ports = clone(ensurePorts(d));
    db.library ||= [];
    const m = {
      id: uid('m'), vendor: 'Custom', model: name.trim(), short: d.name, type: d.type, height: d.height,
      face: d.face || 'dark', color: d.color, rows: clone(d.portRows || []), notes: d.notes || '',
      ports: ports.map((p, i) => ({ ...p, name: p.name || portName({ ...d, ports: null }, i + 1) })),
    };
    db.library.push(m);
    d.templateId = m.id;
  });
}

/* A full save: everything in db, with the custom models under "library". Built-in models that devices use are
 * written under "usedBuiltinModels" too, so the file documents those devices' hardware even outside Racky
 * (Racky itself ignores that section on import; its built-ins come from the app). */
function exportData() {
  const used = new Set(db.devices.map((d) => d.templateId).filter(Boolean));
  return {
    app: 'racky', appVersion: APP_VERSION, exportedAt: new Date().toISOString(),
    ...clone(db),
    library: clone(db.library || []),
    usedBuiltinModels: LIBRARY.filter((m) => used.has(m.id)).map(compactModel),
  };
}
/* when a save is imported: models from the file win, models you have that the file lacks are kept */
function mergeLibraries(fromFile, current) {
  const ids = new Set(fromFile.map((m) => m.id));
  const kept = (current || []).filter((m) => !ids.has(m.id));
  return { library: [...fromFile, ...kept], kept: kept.length };
}

/* ----- custom model library: import / export JSON ----- */
/* Accepted file shapes: one model object, an array of models, { "models": [...] }, or a full Racky export ({ library: [...] }).
 * A model:
 *   { "vendor": "Synology", "model": "DS920+", "short": "NAS", "type": "storage", "height": 1, "face": "dark",
 *     "color": "#8e4ec6", "notes": "...",
 *     "ports": [ { "count": 4, "name": "LAN {n}", "kind": "rj45", "speed": "1G", "rows": 1 },
 *                { "name": "eSATA", "kind": "other" } ] }
 * Each "ports" entry is one port, or "count" ports in a row ({n} in the name = port number, from "start" or 1).
 * Entries become separate groups on the faceplate unless you give each a "group" number yourself. */
const KIND_ALIASES = { rj45: 'rj45', ethernet: 'rj45', copper: 'rj45', lan: 'rj45', sfp: 'sfp', 'sfp+': 'sfp', sfp28: 'sfp', qsfp: 'sfp', 'qsfp+': 'sfp', qsfp28: 'sfp', fiber: 'sfp', coax: 'coax', console: 'console', serial: 'console', usb: 'usb', 'usb-c': 'usb', hdmi: 'hdmi', power: 'power', other: 'other' };
const TYPE_ALIASES = { pc: 'desktop', tower: 'desktop', computer: 'desktop', nas: 'storage', gateway: 'router', ap: 'other', 'access-point': 'other', patchpanel: 'patch-panel', panel: 'patch-panel' };
const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function modelsFromJson(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.models)) return data.models;
  if (data && Array.isArray(data.library)) return data.library;
  if (data && typeof data === 'object' && (data.model || data.name) && Array.isArray(data.ports)) return [data];
  return null;
}
/* turn one model from a file into a library entry; returns { model } or { error } */
function parseModel(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'not an object' };
  const model = String(raw.model || raw.name || '').trim();
  if (!model) return { error: 'missing "model" (its name)' };
  const vendor = String(raw.vendor || 'Custom').trim();
  const typeKey = String(raw.type || 'other').toLowerCase();
  const type = TYPES[typeKey] ? typeKey : TYPE_ALIASES[typeKey.replace(/\s+/g, '')] || null;
  if (!type) return { error: `unknown type "${raw.type}" (use one of: ${Object.keys(TYPES).join(', ')})` };
  const height = raw.height == null ? 1 : parseInt(raw.height, 10);
  if (!(height >= 1 && height <= 60)) return { error: '"height" must be 1–60 (rack units)' };
  if (raw.ports != null && !Array.isArray(raw.ports)) return { error: '"ports" must be a list' };
  const entries = raw.ports || [];
  const explicitGroups = entries.some((e) => e && e.group != null);
  const ports = [];
  const rows = Array.isArray(raw.rows) ? raw.rows.map((r) => Math.max(1, +r || 1)) : [];
  for (const [i, e] of entries.entries()) {
    if (!e || typeof e !== 'object') return { error: `ports[${i}] is not an object` };
    const count = e.count == null ? 1 : parseInt(e.count, 10);
    if (!(count >= 1 && count <= 512)) return { error: `ports[${i}].count must be 1–512` };
    const kind = KIND_ALIASES[String(e.kind || 'rj45').toLowerCase()];
    if (!kind) return { error: `ports[${i}].kind "${e.kind}" unknown (use rj45, sfp, coax, console, usb, hdmi, power or other)` };
    const group = explicitGroups ? Math.max(0, (parseInt(e.group, 10) || 0)) : i;
    if (e.rows && !Array.isArray(raw.rows)) rows[group] = Math.max(1, +e.rows || 1);
    const start = Number.isFinite(parseInt(e.start, 10)) ? parseInt(e.start, 10) : ports.length + 1;
    for (let k = 0; k < count; k++) {
      const n = start + k;
      const base = String(e.name || '');
      const name = base.includes('{n}') ? base.replaceAll('{n}', n) : base && count > 1 ? `${base} ${n}` : base || `Port ${ports.length + 1}`;
      ports.push(cleanPort({ name, kind, speed: e.speed, poe: e.poe, role: e.role, side: String(e.side || '').toLowerCase(), through: e.through === true || e.keystone === true, group }));
    }
  }
  if (ports.length > 512) return { error: 'more than 512 ports' };
  if (!explicitGroups && entries.length === 1) ports.forEach((x) => { x.group = 0; });
  const groupCount = Math.max(0, ...ports.map((x) => x.group)) + 1;
  for (let g = 0; g < groupCount; g++) rows[g] ||= 1;
  const color = /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : '';
  let id = String(raw.id || '').trim() || `custom-${slug(`${vendor}-${model}`)}`;
  if (LIBRARY.some((m) => m.id === id)) id = `custom-${id}`;
  return { model: {
    id, vendor, model, short: String(raw.short || model), type, height, face: FACES[raw.face] ? raw.face : 'dark',
    rows: rows.slice(0, groupCount), notes: String(raw.notes || ''), color, ports,
  } };
}
/* import a JSON text of models into the library; returns a human summary */
function importModels(text, sourceName = 'pasted JSON') {
  let data;
  try { data = JSON.parse(text); } catch (e) { return { ok: false, msg: `Not valid JSON: ${e.message}` }; }
  const list = modelsFromJson(data);
  if (!list) return { ok: false, msg: 'No models found. Expected a model object, a list of models, or { "models": [...] }.' };
  const good = [], bad = [];
  list.forEach((raw, i) => {
    const r = parseModel(raw);
    if (r.error) bad.push(`#${i + 1}${raw?.model || raw?.name ? ` “${raw.model || raw.name}”` : ''}: ${r.error}`);
    else good.push(r.model);
  });
  let added = 0, updated = 0;
  if (good.length) {
    mutate(() => {
      db.library ||= [];
      for (const m of good) {
        const i = db.library.findIndex((x) => x.id === m.id);
        if (i >= 0) { db.library[i] = m; updated++; } else { db.library.push(m); added++; }
      }
    });
  }
  const parts = [];
  if (added) parts.push(`${added} model${added > 1 ? 's' : ''} added`);
  if (updated) parts.push(`${updated} updated (same id)`);
  if (bad.length) parts.push(`${bad.length} skipped`);
  return { ok: good.length > 0, msg: `From ${sourceName}: ${parts.join(', ') || 'nothing imported'}.`, bad, names: good.map((m) => m.model) };
}
/* compact form for export: consecutive identical ports collapse back into { count, name: "… {n}" } */
function compactModel(m) {
  const ports = [];
  for (const p of m.ports) {
    const last = ports.at(-1);
    const num = (p.name.match(/(\d+)(?!.*\d)/) || [])[1];
    const tpl = num ? p.name.replace(/(\d+)(?!.*\d)/, '{n}') : null;
    const same = last && tpl && last.name === tpl && last.kind === p.kind && (last.speed || '') === (p.speed || '') && (last.poe || '') === (p.poe || '')
      && (last.role || '') === (p.role || '') && (last.side || '') === (p.side || '') && !!last.through === !!p.through && last.group === p.group && +num === last.start + last.count;
    if (same) { last.count++; continue; }
    const e = { name: tpl || p.name, kind: p.kind };
    if (p.speed) e.speed = p.speed;
    if (p.poe) e.poe = p.poe;
    if (p.role) e.role = p.role;
    if (p.side) e.side = p.side;
    if (p.through) e.through = true;
    e.group = p.group;
    if (tpl) { e.start = +num; e.count = 1; }
    ports.push(e);
  }
  ports.forEach((e) => {
    if (e.count !== 1) return;
    e.name = e.name.replace('{n}', String(e.start));
    delete e.count; delete e.start;
  });
  return { id: m.id, vendor: m.vendor, model: m.model, short: m.short, type: m.type, height: m.height, face: m.face,
    ...(m.color ? { color: m.color } : {}), rows: m.rows, notes: m.notes, ports };
}
const MODEL_TEMPLATE = {
  models: [
    {
      vendor: 'Synology', model: 'DS920+', short: 'NAS', type: 'storage', height: 1, face: 'dark',
      notes: '4-bay NAS. 2× 1G LAN. (Example — edit or delete.)',
      ports: [{ count: 2, name: 'LAN {n}', kind: 'rj45', speed: '1G' }, { name: 'eSATA', kind: 'other' }],
    },
    {
      vendor: 'Ubiquiti', model: 'USW Lite 8 PoE', short: 'Switch 8', type: 'switch', height: 1, face: 'silver',
      notes: '8× 1G, ports 1–4 PoE+. (Example — edit or delete.)',
      ports: [
        { count: 4, name: 'Port {n}', kind: 'rj45', speed: '1G', poe: 'PoE+' },
        { count: 4, start: 5, name: 'Port {n}', kind: 'rj45', speed: '1G' },
      ],
    },
  ],
};
const MODEL_HELP = `Each model: "model" (name, required), "vendor", "short" (default device name), "type", "height" (U), "face" ("dark" or "silver"), "color", "notes", and "ports".
Each entry in "ports" is one port, or "count" ports in a row. {n} in "name" becomes the port number. Ports also take "kind" (rj45, sfp, coax, console, usb, power, other), "speed", "poe" and "role".
Each entry gets its own block on the faceplate, unless you give the entries "group" numbers yourself.
A model with the same "id" (or the same vendor + model) as one you have replaces it.`;

function openModelsDialog(flash = null) {
  const mine = db.library || [];
  const list = mine.length
    ? `<ul class="model-list">${mine.map((m) => `<li><span class="swatch" style="background:${esc(m.color || TYPES[m.type]?.color || '#888')}"></span>
        <span><b>${esc(m.vendor !== 'Custom' ? `${m.vendor} ${m.model}` : m.model)}</b><small class="muted"> · ${esc(TYPES[m.type]?.label || m.type)} · ${m.height}U · ${m.ports.length} ports</small></span>
        <button type="button" class="small danger" data-dlg="del-model" data-id="${esc(m.id)}">Delete</button></li>`).join('')}</ul>`
    : '<p class="muted">No custom models yet. Import some below, or use <b>Save as model</b> on any device.</p>';
  openDialog('Device models', `
    ${flash ? `<div class="flash ${flash.ok ? 'ok' : 'bad'}">${esc(flash.msg)}${flash.bad?.length ? `<ul>${flash.bad.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    <p class="muted">${LIBRARY.length} built-in models, plus your ${mine.length} custom model${mine.length === 1 ? '' : 's'}. They appear under <b>Device model</b> when you add a device.</p>
    <h4 class="dlg-h">Your custom models</h4>
    ${list}
    <h4 class="dlg-h">Import models</h4>
    <div class="row-btns">
      <button type="button" data-dlg="pick-model-file">Choose JSON file…</button>
      <button type="button" data-dlg="template">Download template</button>
      ${mine.length ? '<button type="button" data-dlg="export-models">Export my models</button>' : ''}
    </div>
    <label class="paste">…or paste JSON here<textarea name="json" rows="7" spellcheck="false" placeholder='{ "models": [ { "vendor": "Acme", "model": "Box 9000", "type": "server", "height": 2, "ports": [ { "count": 4, "name": "eth{n}", "kind": "rj45", "speed": "10G", "start": 0 } ] } ] }'></textarea></label>
    <details class="fmt"><summary>JSON format</summary><pre>${esc(MODEL_HELP)}\n\n${esc(JSON.stringify(MODEL_TEMPLATE.models[1], null, 2))}</pre></details>
  `, {
    submitLabel: 'Import pasted JSON',
    onSubmit(f) {
      const txt = f.json.value.trim();
      if (!txt) return 'Paste some JSON first, or choose a file.';
      const r = importModels(txt);
      setTimeout(() => openModelsDialog(r));
    },
    async onClick(e) {
      const b = e.target.closest('[data-dlg]');
      if (!b) return;
      const a = b.dataset.dlg;
      if (a === 'pick-model-file') $('#modelFile').click();
      if (a === 'template') download('racky-models-template.json', JSON.stringify(MODEL_TEMPLATE, null, 2), 'application/json');
      if (a === 'export-models') download(`racky-models-${today()}.json`, JSON.stringify({ models: (db.library || []).map(compactModel) }, null, 2), 'application/json');
      if (a === 'del-model') {
        const m = db.library.find((x) => x.id === b.dataset.id);
        if (!m || !await ask('Devices already using it keep their ports.', { title: `Delete “${m.model}” from your models?`, confirmText: 'Delete model', danger: true })) return;
        mutate(() => {
          db.library = db.library.filter((x) => x.id !== m.id);
          db.devices.forEach((x) => { if (x.templateId === m.id) x.templateId = null; });
        });
        openModelsDialog({ ok: true, msg: `Deleted “${m.model}”.` });
      }
    },
  });
}

/* ----- cable dialog ----- */
function deviceOptions(sel) {
  let h = '<option value="">Choose device…</option>';
  const groups = [
    ...db.racks.map((r) => ({ label: r.name, items: db.devices.filter((d) => d.rackId === r.id) })),
    { label: 'Not in a rack', items: db.devices.filter((d) => !d.rackId || !rack(d.rackId)) },
  ];
  for (const g of groups) {
    const items = g.items.filter((d) => d.portCount > 0).sort((a, b) => (b.u ?? -1) - (a.u ?? -1) || a.name.localeCompare(b.name));
    if (!items.length) continue;
    h += `<optgroup label="${esc(g.label)}">${items.map((d) => `<option value="${d.id}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}${d.u != null ? ` (U${d.u})` : ''}</option>`).join('')}</optgroup>`;
  }
  return h;
}
function portOptions(devId, side, cableId, selP) {
  const d = dev(devId);
  if (!d) return '<option value="">—</option>';
  const busy = (p) => { const c = cableAt(d.id, p, side); return c && c.id !== cableId ? c : null; };
  let pick = selP && selP <= d.portCount && !busy(selP) ? selP : null;
  let out = '';
  for (let p = 1; p <= d.portCount; p++) {
    if (side === 'rear' && !portThrough(d, p)) continue;
    const b = busy(p);
    if (!b && pick == null) pick = p;
    const label = d.portLabels?.[p];
    const spec = portSpec(d, p);
    out += `<option value="${p}" ${b ? 'disabled' : ''}>${esc(portName(d, p))}${spec ? ` · ${esc(spec)}` : ''}${label ? ` “${esc(label)}”` : ''}${b ? ` — in use → ${esc(epText(otherEnd(b, { d: d.id, p, s: side }), false))}` : ''}</option>`;
  }
  if (pick == null) return '<option value="">No free ports</option>' + out;
  return out.replace(`<option value="${pick}" `, `<option value="${pick}" selected `);
}
function epPicker(k, legend, ep, cableId) {
  const d = ep && dev(ep.d);
  const side = hasRear(d) ? ep.s || 'front' : 'front';
  return `<fieldset class="ep"><legend>${legend}</legend>
    <label>Device<select name="${k}_d" required>${deviceOptions(ep?.d)}</select></label>
    <label ${hasRear(d) ? '' : 'hidden'}>Side<select name="${k}_s"><option value="front" ${side === 'front' ? 'selected' : ''}>Front</option><option value="rear" ${side === 'rear' ? 'selected' : ''}>Rear</option></select></label>
    <label>Port<select name="${k}_p" required>${portOptions(ep?.d, side, cableId, ep?.p)}</select></label>
  </fieldset>`;
}

function openCableDialog(c, fromEp = null) {
  const v = c ? clone(c) : { label: nextCableLabel(), type: 'Cat6', color: '#3b82f6', length: '', notes: '', a: fromEp, b: null };
  const types = CABLE_TYPES.includes(v.type) || !v.type ? CABLE_TYPES : [v.type, ...CABLE_TYPES];
  let typeTouched = false;
  // Pick a sensible cable type from the connectors on each end (only for new cables, until the user picks one).
  const suggestCableType = (f) => {
    if (typeTouched) return;
    const kinds = ['a', 'b'].map((k) => { const d = dev(f[`${k}_d`].value); const p = +f[`${k}_p`].value; return d && p ? portKind(d, p) : null; });
    let t = null;
    if (kinds.includes('coax')) t = 'Coax';
    else if (kinds.includes('console')) t = 'Console';
    else if (kinds.includes('sfp')) t = kinds.every((x) => x === 'sfp') ? 'DAC' : 'Cat6a'; // SFP+ ↔ RJ45 implies a 10GBASE-T module
    else if (kinds.includes('power')) t = 'Power';
    else if (kinds.includes('usb')) t = 'USB';
    else if (kinds.includes('hdmi')) t = 'HDMI';
    else if (kinds[0] && kinds[1]) t = 'Cat6';
    if (t) f.type.value = t;
  };
  const swatches = CABLE_COLORS.map(([n, h]) => `<button type="button" title="${n}" data-swatch="${h}" style="--sw:${h}" class="${h === v.color ? 'active' : ''}"></button>`).join('');
  openDialog(c ? `Edit cable ${c.label}` : 'Connect cable', `
    ${epPicker('a', 'End A', v.a, c?.id)}
    ${epPicker('b', 'End B', v.b, c?.id)}
    <div class="grid2">
      <label>Label<input name="label" value="${esc(v.label)}" ${fromEp || c ? 'autofocus' : ''}></label>
      <label>Type<select name="type">${types.map((t) => `<option value="${esc(t)}" ${t === v.type ? 'selected' : ''}>${esc(t)}${CABLE_SPEEDS[t] ? ` · ${CABLE_SPEEDS[t]}` : ''}</option>`).join('')}</select></label>
      <div class="span2 field">Color<div class="swatches">${swatches}<input type="color" name="color" value="${esc(v.color)}" title="Custom color"></div></div>
      <label>Length<input name="length" value="${esc(v.length)}" placeholder="e.g. 1m, 3ft"></label>
      <label>Notes<input name="notes" value="${esc(v.notes)}"></label>
    </div>`, {
    submitLabel: c ? 'Save' : 'Connect',
    onClick(e, f) {
      const sw = e.target.closest('[data-swatch]');
      if (!sw) return;
      f.color.value = sw.dataset.swatch;
      $$('[data-swatch]', f).forEach((b) => b.classList.toggle('active', b === sw));
    },
    onChange(e, f) {
      const n = e.target.name;
      if (n === 'color') $$('[data-swatch]', f).forEach((b) => b.classList.toggle('active', b.dataset.swatch === f.color.value));
      const m = /^([ab])_([dsp])$/.exec(n);
      if (m && e.type === 'change') {
        const k = m[1];
        if (m[2] !== 'p') {
          const d = dev(f[`${k}_d`].value);
          f[`${k}_s`].closest('label').hidden = !hasRear(d);
          const s = hasRear(d) ? f[`${k}_s`].value : 'front';
          f[`${k}_p`].innerHTML = portOptions(d?.id, s, c?.id, null);
        }
        if (!c) suggestCableType(f);
      }
      if (n === 'type') typeTouched = true;
    },
    onSubmit(f) {
      const ep = (k) => {
        const d = dev(f[`${k}_d`].value);
        const p = parseInt(f[`${k}_p`].value, 10);
        return d && p ? { d: d.id, p, s: portThrough(d, p) ? f[`${k}_s`].value : 'front' } : null;
      };
      const A = ep('a');
      const B = ep('b');
      if (!A || !B) return 'Choose a device and a free port for both ends.';
      if (sameEp(A, B)) return 'Both ends point at the same port.';
      for (const e of [A, B]) {
        const occ = cableAt(e.d, e.p, e.s);
        if (occ && occ.id !== c?.id) return `${epText(e)} is already connected.`;
      }
      mutate(() => {
        const t = c ? db.cables.find((x) => x.id === c.id) : { id: uid('c') };
        Object.assign(t, {
          a: A, b: B, label: f.label.value.trim(), type: f.type.value, color: f.color.value,
          length: f.length.value.trim(), notes: f.notes.value.trim(),
        });
        if (!c) db.cables.push(t);
      });
    },
  });
  if (!c) suggestCableType($('form', dlg));
}

/* ---------------- actions ---------------- */
function selectDevice(id, port = null) {
  const d = dev(id);
  if (!d) return;
  if (d.rackId && rack(d.rackId)) ui.rackId = d.rackId;
  ui.deviceId = id;
  ui.port = port;
  ui.tab = 'rack';
  render();
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n');
const today = () => new Date().toISOString().slice(0, 10);

const actions = {
  'new-rack': () => openRackDialog(null),
  'edit-rack': () => rack(ui.rackId) && openRackDialog(rack(ui.rackId)),
  // full depth when the U is free on both faces, otherwise half depth on the face that was clicked
  'add-at': (el) => {
    const u = +el.dataset.u, face = el.dataset.face || 'front';
    openDeviceDialog(null, { rackId: ui.rackId, u, mount: fits(rack(ui.rackId), u, 1, null, 'full') ? 'full' : face });
  },
  'add-device': () => {
    const r = rack(ui.rackId);
    openDeviceDialog(null, { rackId: r?.id ?? null, u: r ? firstFree(r, 1) : null });
  },
  'rack-face': (el) => { ui.face = el.dataset.face; render(); },
  'new-shelf': () => openShelfDialog(null),
  'edit-shelf': (el) => shelf(el.dataset.id) && openShelfDialog(shelf(el.dataset.id)),
  'add-shelf-at': (el) => openDeviceDialog(null, {
    type: 'desktop', height: TYPES.desktop.height, portCount: TYPES.desktop.ports, color: TYPES.desktop.color,
    shelfId: el.dataset.shelf, shelfLevel: +el.dataset.level,
  }),
  'add-off': () => openDeviceDialog(null, { type: 'wall-jack', rackId: null, u: null, height: 1, portCount: 2, color: TYPES['wall-jack'].color }),
  'select-device': (el) => {
    if (ui.deviceId === el.dataset.id && ui.tab === 'rack') { ui.deviceId = null; ui.port = null; render(); return; }
    selectDevice(el.dataset.id);
  },
  'sort-devices-ip': () => { ui.devSort = ui.devSort === 'ip' ? 'location' : 'ip'; render(); },
  'close-detail': () => { ui.deviceId = null; ui.port = null; render(); },
  'edit-device': (el) => openDeviceDialog(dev(el.dataset.id)),
  'dup-device': (el) => {
    const d = dev(el.dataset.id);
    const r = rack(d.rackId);
    mutate(() => {
      const copy = { ...clone(d), id: uid('d'), name: `${d.name} (copy)`, u: r && d.u != null ? firstFree(r, d.height, null, mountOf(d)) : null };
      db.devices.push(copy);
      if (onShelf(copy)) placeOnShelf(copy, copy.shelfId, copy.shelfLevel);
      ui.deviceId = copy.id; ui.port = null;
    });
  },
  'delete-device': async (el) => {
    const d = dev(el.dataset.id);
    if (!d) return;
    const n = cablesOf(d.id).length;
    if (!await ask(n ? `${n} connected cable(s) will be removed too. You can Undo with Ctrl/Cmd+Z.` : 'You can Undo with Ctrl/Cmd+Z.',
      { title: `Delete “${d.name}”?`, confirmText: 'Delete', danger: true })) return;
    if (!dev(d.id)) return;
    mutate(() => {
      db.cables = db.cables.filter((c) => c.a.d !== d.id && c.b.d !== d.id);
      unshelve(d);
      db.devices = db.devices.filter((x) => x.id !== d.id);
    });
  },
  'save-model': (el) => saveAsModel(dev(el.dataset.id)),
  'select-port': (el) => { const p = +el.dataset.p; ui.port = ui.port === p ? null : p; render(); },
  goto: (el) => selectDevice(el.dataset.d, +el.dataset.p),
  connect: (el) => openCableDialog(null, { d: el.dataset.d, p: +el.dataset.p, s: el.dataset.s }),
  'add-cable': () => openCableDialog(null, null),
  'edit-cable': (el) => openCableDialog(db.cables.find((c) => c.id === el.dataset.id)),
  disconnect: (el) => mutate(() => { db.cables = db.cables.filter((c) => c.id !== el.dataset.id); }),
  'delete-cable': (el) => mutate(() => { db.cables = db.cables.filter((c) => c.id !== el.dataset.id); }),
  undo, redo,
  export: () => download(`racky-${today()}.json`, JSON.stringify(exportData(), null, 2), 'application/json'),
  import: () => $('#importFile').click(),
  models: () => openModelsDialog(),
  'export-cables-csv': () => download(`racky-cables-${today()}.csv`, toCsv([
    ['label', 'a_device', 'a_port', 'a_side', 'b_device', 'b_port', 'b_side', 'type', 'color', 'length', 'notes'],
    ...db.cables.map((c) => {
      const A = dev(c.a.d); const B = dev(c.b.d);
      return [c.label, A?.name, A && portName(A, c.a.p), c.a.s, B?.name, B && portName(B, c.b.p), c.b.s, c.type, colorName(c.color), c.length, c.notes];
    }),
  ]), 'text/csv'),
  'export-devices-csv': () => download(`racky-devices-${today()}.csv`, toCsv([
    ['name', 'ip', 'type', 'rack', 'position', 'height_u', 'ports', 'ports_used', 'model', 'serial', 'notes'],
    ...db.devices.map((d) => [d.name, d.ip, typeOf(d).label, rack(d.rackId)?.name || '', uRange(d), d.height, d.portCount, usedPorts(d), d.model, d.serial, d.notes]),
  ]), 'text/csv'),
};

/* ---------------- events ---------------- */
/* ----- hover a used port: tooltip with what it connects to + highlight the far end ----- */
const portTip = document.createElement('div');
portTip.className = 'port-tip';
document.body.appendChild(portTip);
let hoverPort = null;
function clearPortHover() {
  if (!hoverPort) return;
  document.querySelectorAll('.hl-peer, .hl-self').forEach((x) => x.classList.remove('hl-peer', 'hl-self'));
  if (hoverPort.titleEl) hoverPort.titleEl.setAttribute('title', hoverPort.title);
  portTip.classList.remove('show');
  hoverPort = null;
}
function showPortHover(el) {
  const d = dev(el.dataset.pd);
  const p = Number(el.dataset.pp);
  if (!d) return;
  const sides = portThrough(d, p) ? ['front', 'rear'] : ['front'];
  const links = sides.map((s) => ({ s, c: cableAt(d.id, p, s) })).filter((x) => x.c);
  if (!links.length) return;
  // the device block's own title would pop up over ours; park it while hovering
  const titleEl = el.closest('[title]');
  hoverPort = { el, titleEl, title: titleEl?.getAttribute('title') };
  titleEl?.removeAttribute('title');

  const label = d.portLabels?.[p];
  const rows = links.map(({ s, c }) => {
    const o = otherEnd(c, { d: d.id, p, s });
    const od = dev(o.d);
    const where = od && od.rackId !== ui.rackId ? (od.rackId && rack(od.rackId) ? ` <em>(rack ${esc(rack(od.rackId).name)})</em>` : ' <em>(not in a rack)</em>') : '';
    // light up the far end wherever it is drawn: faceplate dot, port tile, or the device's chip
    const sel = `[data-pd="${o.d}"][data-pp="${o.p}"]`;
    const hits = document.querySelectorAll(sel);
    if (hits.length) hits.forEach((x) => x.classList.add('hl-peer'));
    else document.querySelectorAll(`.dev[data-id="${o.d}"], .chip[data-id="${o.d}"], .sitem[data-id="${o.d}"]`).forEach((x) => x.classList.add('hl-peer'));
    return `<div class="pt-row"><span class="swatch" style="background:${esc(c.color)}"></span>
      ${portThrough(d, p) ? `<span class="muted">${s === 'front' ? 'Front' : 'Rear'} →</span> ` : '→ '}<b>${esc(epText(o))}</b>${where}
      <div class="muted">${esc(cableDesc(c))}</div></div>`;
  }).join('');
  el.classList.add('hl-self');
  portTip.innerHTML = `<div class="pt-h">${esc(d.name)} · ${esc(portName(d, p))}${label ? ` “${esc(label)}”` : ''}</div>${rows}`;
  portTip.classList.add('show');
  const r = el.getBoundingClientRect();
  const tw = portTip.offsetWidth, th = portTip.offsetHeight;
  let x, y;
  const rackEl = el.closest('.rack');
  if (rackEl) {
    // beside the rack, so it never covers the far end it is highlighting
    x = rackEl.getBoundingClientRect().right + 10;
    y = r.top + r.height / 2 - th / 2;
  } else {
    x = r.left + r.width / 2 - tw / 2;
    y = r.top - th - 8;
    if (y < 4) y = r.bottom + 8;
  }
  y = Math.max(4, Math.min(y, window.innerHeight - th - 4));
  x = Math.max(4, Math.min(x, window.innerWidth - tw - 4));
  portTip.style.left = `${x}px`;
  portTip.style.top = `${y}px`;
}
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest?.('[data-hp]');
  if (el === hoverPort?.el) return;
  clearPortHover();
  if (el) showPortHover(el);
});
document.addEventListener('scroll', clearPortHover, true);
document.addEventListener('dragstart', clearPortHover);

document.addEventListener('click', (e) => {
  if (dlg.contains(e.target)) return;
  const tab = e.target.closest('[data-tab]');
  if (tab) { ui.tab = tab.dataset.tab; render(); return; }
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el);
});

document.addEventListener('change', (e) => {
  if (dlg.contains(e.target)) return;
  if (e.target.id === 'rackSelect') { ui.rackId = e.target.value; ui.deviceId = null; ui.port = null; render(); return; }
  if (e.target.id === 'modelFile') {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then((txt) => openModelsDialog(importModels(txt, `“${file.name}”`)));
    return;
  }
  if (e.target.id === 'importFile') {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then(async (txt) => {
      let raw = null, data;
      try { raw = JSON.parse(txt); data = Array.isArray(raw?.racks) ? normalize(raw) : null; } catch { data = null; }
      if (!data && raw && modelsFromJson(raw)) { openModelsDialog(importModels(txt, `“${file.name}”`)); return; }
      if (!data) { await tell('That file is not a valid Racky export or models file.', { title: 'Can’t import' }); return; }
      const merged = mergeLibraries(data.library, db.library);
      const n = data.library.length;
      if (!await ask(`${data.racks.length} rack(s), ${data.shelves.length} shelf/shelves, ${data.devices.length} device(s) and ${data.cables.length} cable(s) from “${file.name}”.\n\n`
        + `Custom device models: ${n} from the file${merged.kept ? `, plus ${merged.kept} of yours that the file doesn't have (kept)` : ''}.`,
        { title: 'Replace all current data?', confirmText: 'Replace', danger: true })) return;
      mutate(() => { db = { ...data, library: merged.library }; ui.deviceId = null; ui.port = null; ui.rackId = data.racks[0]?.id ?? null; });
    });
    return;
  }
  const field = e.target.dataset.portField;
  if (field) {
    const d = dev(ui.deviceId);
    const p = ui.port;
    if (!d || !p) return;
    let val = e.target.value.trim();
    if (field === 'group') val = Math.max(0, (parseInt(val, 10) || 1) - 1);
    mutate(() => {
      const def = ensurePorts(d)[p - 1];
      if (field === 'through') {
        if (val === 'yes') def.through = true;
        else { delete def.through; db.cables = db.cables.filter((c) => !sameEp(c.a, { d: d.id, p, s: 'rear' }) && !sameEp(c.b, { d: d.id, p, s: 'rear' })); }
      } else if ((val === '' && (field === 'poe' || field === 'role')) || (field === 'side' && val !== 'rear')) delete def[field];
      else def[field] = val;
    });
    return;
  }
  const ipId = e.target.dataset.devIp;
  if (ipId) {
    const d = dev(ipId);
    const val = e.target.value.trim();
    if (!d || (d.ip || '') === val) return;
    mutate(() => { d.ip = val; });
    return;
  }
  const pl = e.target.dataset.portLabel;
  if (pl) {
    const d = dev(ui.deviceId);
    const val = e.target.value.trim();
    if (!d || (d.portLabels?.[pl] || '') === val) return;
    mutate(() => {
      d.portLabels = d.portLabels || {};
      if (val) d.portLabels[pl] = val; else delete d.portLabels[pl];
    });
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'devFilter') { ui.devFilter = e.target.value; $('#devBody').innerHTML = devRows(); }
  if (e.target.id === 'cableFilter') { ui.cableFilter = e.target.value; $('#cableBody').innerHTML = cableRows(); }
});

document.addEventListener('keydown', (e) => {
  if (dlg.open || swalOpen()) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (e.key === 'Enter' && (e.target.dataset?.portLabel || e.target.dataset?.devIp)) { e.target.blur(); return; }
  if (typing) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? redo : undo)(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === 'Escape' && ui.deviceId) { ui.deviceId = null; ui.port = null; render(); }
  if ((e.key === 'Backspace' || e.key === 'Delete') && ui.deviceId && dev(ui.deviceId) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    actions['delete-device']({ dataset: { id: ui.deviceId } });
  }
});

document.addEventListener('toggle', (e) => {
  if (e.target.classList?.contains('port-spec')) ui.specOpen = e.target.open;
}, true);

/* ----- drag & drop ----- */
let drag = null; // { id, grabRow }
document.addEventListener('dragstart', (e) => {
  const el = e.target.closest?.('[data-drag]');
  if (!el) return;
  const d = dev(el.dataset.drag);
  let grabRow = 0;
  if (el.classList.contains('dev') && d.height > 1) {
    const rect = el.getBoundingClientRect();
    grabRow = Math.min(d.height - 1, Math.max(0, Math.floor((e.clientY - rect.top) / (rect.height / d.height))));
  }
  drag = { id: d.id, grabRow };
  e.dataTransfer.setData('text/plain', d.id);
  e.dataTransfer.effectAllowed = 'move';
  requestAnimationFrame(() => el.classList.add('dragging'));
});
/* where a device dragged over one face of the rack would land. A full-depth device stays full depth;
 * a half-depth one moves to the face it is dropped on. */
function dropPos(slots, e) {
  const r = rack(slots.dataset.rack);
  const d = dev(drag.id);
  const mount = mountOf(d) === 'full' ? 'full' : slots.dataset.face || 'front';
  const rect = slots.getBoundingClientRect();
  const idx = Math.floor((e.clientY - rect.top) / (rect.height / r.units));
  const top = r.units - idx + drag.grabRow;
  const u = Math.max(1, Math.min(top - d.height + 1, r.units - d.height + 1));
  return { r, u, h: d.height, mount, ok: fits(r, u, d.height, d.id, mount) };
}
function hideGhost(except) { $$('.rack-slots .ghost').forEach((g) => { if (g !== except) g.className = 'ghost'; }); }
function clearDrag() {
  drag = null;
  hideGhost();
  $$('.dragging').forEach((x) => x.classList.remove('dragging'));
  $$('.zone.over').forEach((x) => x.classList.remove('over'));
  clearShelfMark();
}
/* where on a shelf level the dragged device would land: index among the other items, by mouse x */
function shelfDropIndex(bay, e) {
  const items = [...bay.querySelectorAll('.sitem')].filter((x) => x.dataset.id !== drag.id);
  const i = items.findIndex((x) => { const r = x.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
  return { items, index: i < 0 ? items.length : i };
}
function clearShelfMark() {
  $$('.shelf-bay.over').forEach((x) => x.classList.remove('over'));
  $$('.ins-before, .ins-after').forEach((x) => x.classList.remove('ins-before', 'ins-after'));
}
document.addEventListener('dragover', (e) => {
  if (!drag) return;
  const slots = e.target.closest?.('.rack-slots');
  const zone = e.target.closest?.('.zone');
  const bay = e.target.closest?.('.shelf-bay');
  $$('.zone.over').forEach((z) => z !== zone && z.classList.remove('over'));
  clearShelfMark();
  if (bay) {
    e.preventDefault();
    hideGhost();
    bay.classList.add('over');
    const { items, index } = shelfDropIndex(bay, e);
    if (items[index]) items[index].classList.add('ins-before');
    else if (items.length) items.at(-1).classList.add('ins-after');
    e.dataTransfer.dropEffect = 'move';
  } else if (slots) {
    e.preventDefault();
    const pos = dropPos(slots, e);
    const g = $('.ghost', slots);
    hideGhost(g);
    g.style.gridRow = `${pos.r.units - pos.u - pos.h + 2} / span ${pos.h}`;
    g.className = `ghost ${pos.ok ? 'ok' : 'bad'}`;
    e.dataTransfer.dropEffect = pos.ok ? 'move' : 'none';
  } else {
    hideGhost();
    if (zone) { e.preventDefault(); zone.classList.add('over'); }
  }
});
document.addEventListener('drop', (e) => {
  if (!drag) return;
  const slots = e.target.closest?.('.rack-slots');
  const zone = e.target.closest?.('.zone');
  const bay = e.target.closest?.('.shelf-bay');
  const id = drag.id;
  if (bay) {
    e.preventDefault();
    const { index } = shelfDropIndex(bay, e);
    clearDrag();
    mutate(() => placeOnShelf(dev(id), bay.dataset.shelf, +bay.dataset.level, index));
  } else if (slots) {
    e.preventDefault();
    const pos = dropPos(slots, e);
    clearDrag();
    const d = dev(id);
    if (pos.ok && (d.rackId !== pos.r.id || d.u !== pos.u || d.shelfId || mountOf(d) !== pos.mount)) {
      mutate(() => { unshelve(d); d.rackId = pos.r.id; d.u = pos.u; d.mount = pos.mount; });
    }
  } else if (zone) {
    e.preventDefault();
    clearDrag();
    const d = dev(id);
    const rackId = zone.dataset.zone === 'side' ? zone.dataset.rack : null;
    if (d.rackId !== rackId || d.u != null || d.shelfId) mutate(() => { unshelve(d); d.rackId = rackId; d.u = null; });
  }
  clearDrag();
});
document.addEventListener('dragend', clearDrag);

/* ---------------- sample data ---------------- */
function sampleData() {
  const R = 'r_demo';
  const D = (id, name, type, u, height, portCount, extra = {}) => ({
    id, name, type, rackId: R, u, height, portCount, portPrefix: '', portLabels: {},
    model: '', serial: '', ip: '', notes: '', color: TYPES[type].color, ...extra,
  });
  const ep = (d, p, s = 'front') => ({ d, p, s });
  const C = (n, a, b, color, type = 'Cat6', length = '', notes = '') => ({ id: `c_demo${n}`, label: `C-${String(n).padStart(3, '0')}`, a, b, color, type, length, notes });
  return {
    version: 1,
    racks: [{ id: R, name: 'Home Lab', units: 24, location: 'Basement', notes: 'Example rack — edit or delete it from Settings.' }],
    devices: [
      D('d_pp1', 'Patch Panel A', 'patch-panel', 24, 1, 24, { model: 'Cat6 24-port keystone', portLabels: { 1: 'Office desk', 2: 'Office TV', 3: 'Living room', 4: 'AP Hallway' } }),
      D('d_cm1', 'Cable manager', 'cable-mgmt', 23, 1, 0),
      D('d_sw1', 'Core Switch', 'switch', 22, 1, 24, { model: '24-port PoE+', portPrefix: 'Gi', ip: '10.0.0.2' }),
      D('d_fw1', 'Firewall', 'firewall', 20, 1, 4, { model: 'Mini firewall appliance', portPrefix: 'eth', ip: '10.0.0.1', portLabels: { 1: 'WAN' } }),
      D('d_bl1', 'Blank', 'blank', 19, 1, 0),
      D('d_srv1', 'Hypervisor 1', 'server', 16, 2, 4, { portPrefix: 'eno', ip: '10.0.0.10' }),
      D('d_nas', 'NAS', 'storage', 13, 2, 2, { portPrefix: 'eth', ip: '10.0.0.20' }),
      D('d_ups', 'UPS', 'ups', 1, 2, 6, { model: '1500VA', portPrefix: 'Outlet ' }),
      D('d_pdu', 'PDU', 'pdu', null, 1, 8, { portPrefix: 'Outlet ' }),
      { ...D('d_wall', 'Office wall plate', 'wall-jack', null, 1, 2, { portLabels: { 1: 'Desk', 2: 'TV' } }), rackId: null },
      { ...D('d_ap', 'Hallway AP', 'other', null, 1, 1, { portPrefix: 'eth', model: 'Ceiling Wi-Fi AP' }), rackId: null },
    ],
    cables: [
      C(1, ep('d_wall', 1), ep('d_pp1', 1, 'rear'), '#e5e7eb', 'Cat6', '18m', 'In-wall run'),
      C(2, ep('d_pp1', 1, 'front'), ep('d_sw1', 1), '#3b82f6', 'Cat6', '0.5m'),
      C(3, ep('d_ap', 1), ep('d_pp1', 4, 'rear'), '#e5e7eb', 'Cat6', '12m', 'In-ceiling run'),
      C(4, ep('d_pp1', 4, 'front'), ep('d_sw1', 4), '#eab308', 'Cat6', '0.5m', 'PoE'),
      C(5, ep('d_sw1', 24), ep('d_fw1', 2), '#ef4444', 'Cat6', '1m', 'Uplink'),
      C(6, ep('d_srv1', 1), ep('d_sw1', 10), '#22c55e', 'Cat6a', '1m'),
      C(7, ep('d_srv1', 2), ep('d_sw1', 11), '#22c55e', 'Cat6a', '1m'),
      C(8, ep('d_nas', 1), ep('d_sw1', 12), '#a855f7', 'Cat6', '1m'),
    ],
  };
}

load();
