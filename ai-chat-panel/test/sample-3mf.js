'use strict';
const zlib = require('node:zlib');

// Builds a Bambu/Prusa-style 3MF: a ZIP64 archive whose build item points at component objects in a separate
// "3D/Objects/*.model" file (production extension), with transforms and an object colour.
function box(x0, y0, z0, x1, y1, z1) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return `<mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${t.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh>`;
}

function zip64(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  for (const [name, text] of entries) {
    const raw = Buffer.from(text, 'utf8'), comp = zlib.deflateRawSync(raw), nm = Buffer.from(name);
    const localExtra = Buffer.concat([u16(1), u16(16), u64(raw.length), u64(comp.length)]);
    const local = Buffer.concat([u32(0x04034b50), u16(45), u16(0), u16(8), u16(0), u16(0), u32(0), u32(0xffffffff), u32(0xffffffff), u16(nm.length), u16(localExtra.length), nm, localExtra]);
    const extra = Buffer.concat([u16(1), u16(24), u64(raw.length), u64(comp.length), u64(offset)]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(45), u16(45), u16(0), u16(8), u16(0), u16(0), u32(0), u32(0xffffffff), u32(0xffffffff), u16(nm.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0), u32(0xffffffff), nm, extra]));
    locals.push(local, comp);
    offset += local.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const z64End = Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(entries.length), u64(entries.length), u64(cd.length), u64(offset)]);
  const locator = Buffer.concat([u32(0x07064b50), u32(0), u64(offset + cd.length), u32(1)]);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(0xffff), u16(0xffff), u32(0xffffffff), u32(0xffffffff), u16(0)]);
  return Buffer.concat([...locals, cd, z64End, locator, eocd]);
}

function sample3mf() {
  const ns = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';
  const objects = `<?xml version="1.0"?><model unit="millimeter" ${ns}><resources>
    <basematerials id="1"><base name="Teal" displaycolor="#1F9D97FF"/></basematerials>
    <object id="1" name="Post" pid="1" pindex="0">${box(0, 0, 0, 10, 10, 30)}</object>
  </resources></model>`;
  const main = `<?xml version="1.0"?><model unit="millimeter" ${ns}><resources>
    <object id="2" name="Frame"><components>
      <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
      <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 40 0 0"/>
      <component p:path="/3D/Objects/object_1.model" objectid="1" transform="0 1 0 -1 0 0 0 0 1 50 0 30"/>
    </components></object>
  </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 5 5 0"/></build></model>`;
  return zip64([['3D/3dmodel.model', main], ['3D/Objects/object_1.model', objects], ['Metadata/thumbnail.png', 'x']]);
}

module.exports = { sample3mf, zip64 };
