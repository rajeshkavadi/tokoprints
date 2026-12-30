// Pure mesh helpers shared by the browser and the server. A mesh is a flat
// Float32Array of triangle corners: 9 numbers per triangle.
export type Size = [number, number, number];

const EDGE_CHECK_LIMIT = 250_000;

export function parseStl(input: ArrayBuffer | Uint8Array): Float32Array {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= 84 ? view.getUint32(80, true) : 0;
  const expected = 84 + count * 50;
  // Many binary exporters also start the header with "solid", so length decides first.
  const looksText = String.fromCharCode(...bytes.subarray(0, 5)).toLowerCase() === "solid";
  const mesh = count > 0 && (expected === bytes.length || (!looksText && expected < bytes.length))
    ? readBinary(view, count) : looksText ? readAscii(bytes) : null;
  if (!mesh || mesh.length === 0) throw new Error("This is not a readable STL file. Export it again and retry.");
  for (let i = 0; i < mesh.length; i++) if (!Number.isFinite(mesh[i])) throw new Error("This STL file is damaged. Export it again and retry.");
  return mesh;
}

function readBinary(view: DataView, count: number) {
  const out = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) for (let k = 0; k < 9; k++) out[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
  return out;
}

function readAscii(bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes);
  const pattern = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  const values: number[] = [];
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) values.push(Number(m[1]), Number(m[2]), Number(m[3]));
  return values.length % 9 === 0 ? new Float32Array(values) : null;
}

export function writeStl(mesh: Float32Array, scale = 1): Uint8Array<ArrayBuffer> {
  const count = mesh.length / 9;
  const out = new Uint8Array(84 + count * 50);
  const view = new DataView(out.buffer);
  view.setUint32(80, count, true);
  for (let t = 0; t < count; t++) {
    const p = (k: number) => (mesh[t * 9 + k] ?? 0) * scale;
    const ux = p(3) - p(0), uy = p(4) - p(1), uz = p(5) - p(2), vx = p(6) - p(0), vy = p(7) - p(1), vz = p(8) - p(2);
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, length = Math.hypot(nx, ny, nz) || 1;
    const at = 84 + t * 50;
    [nx / length, ny / length, nz / length].forEach((value, k) => view.setFloat32(at + k * 4, value, true));
    for (let k = 0; k < 9; k++) view.setFloat32(at + 12 + k * 4, p(k), true);
  }
  return out;
}

export function meshBounds(mesh: Float32Array) {
  const min: Size = [Infinity, Infinity, Infinity], max: Size = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.length; i++) {
    const axis = (i % 3) as 0 | 1 | 2, value = mesh[i]!;
    if (value < min[axis]) min[axis] = value;
    if (value > max[axis]) max[axis] = value;
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as Size };
}

/** Enclosed volume in cubic file units. Only meaningful for a closed mesh. */
export function meshVolume(mesh: Float32Array) {
  let total = 0;
  for (let i = 0; i < mesh.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = mesh.subarray(i, i + 9) as unknown as number[] as [number, number, number, number, number, number, number, number, number];
    total += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(total) / 6;
}

/** True when every edge joins exactly two triangles; null when the mesh is too large to check cheaply. */
export function isWatertight(mesh: Float32Array): boolean | null {
  const triangles = mesh.length / 9;
  if (triangles > EDGE_CHECK_LIMIT) return null;
  const grid = Math.max(...meshBounds(mesh).size) * 1e-6 || 1;
  const ids = new Map<string, number>(), edges = new Map<number, number>(), stride = triangles * 3 + 1;
  const corner = (i: number) => {
    const key = `${Math.round(mesh[i]! / grid)},${Math.round(mesh[i + 1]! / grid)},${Math.round(mesh[i + 2]! / grid)}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  for (let i = 0; i < mesh.length; i += 9) {
    const a = corner(i), b = corner(i + 3), c = corner(i + 6);
    if (a === b || b === c || a === c) continue; // Zero-area sliver after welding.
    for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
      const key = Math.min(from, to) * stride + Math.max(from, to);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  for (const count of edges.values()) if (count !== 2) return false;
  return edges.size > 0;
}

type Gltf = {
  scene?: number; scenes?: { nodes?: number[] }[]; extensionsRequired?: string[];
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { primitives: { mode?: number; indices?: number; attributes: Record<string, number> }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
};
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Reads the geometry of a GLB as a printable mesh: Z up, standing on the bed,
 * centred, and exactly `height` tall. GLB is used instead of a provider STL
 * because its up axis is fixed by the format, so the printed height is reliable.
 */
export function glbToMesh(input: ArrayBuffer | Uint8Array, height: number): Float32Array {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB file");
  let json: Gltf | null = null, bin = -1;
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(at + 8, at + 8 + length))) as Gltf;
    else if (type === 0x004e4942 && bin < 0) bin = at + 8;
    at += 8 + length;
  }
  if (!json || bin < 0) throw new Error("GLB has no geometry");
  if (json.extensionsRequired?.length) throw new Error(`Unsupported GLB extension: ${json.extensionsRequired.join(", ")}`);
  const gltf = json, out: number[] = [];

  const read = (index: number, type: "VEC3" | "SCALAR") => {
    const accessor = gltf.accessors?.[index], buffer = gltf.bufferViews?.[accessor?.bufferView ?? -1];
    if (!accessor || !buffer || accessor.type !== type) throw new Error("GLB geometry is incomplete");
    const width = ({ 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>)[accessor.componentType];
    if (!width || (type === "VEC3" && accessor.componentType !== 5126)) throw new Error("Unsupported GLB geometry");
    const items = type === "VEC3" ? 3 : 1, stride = buffer.byteStride ?? width * items;
    const start = bin + (buffer.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const values = new Float64Array(accessor.count * items);
    for (let i = 0; i < accessor.count; i++) for (let k = 0; k < items; k++) {
      const at = start + i * stride + k * width;
      values[i * items + k] = accessor.componentType === 5126 ? view.getFloat32(at, true) : width === 4 ? view.getUint32(at, true) : width === 2 ? view.getUint16(at, true) : view.getUint8(at);
    }
    return values;
  };

  const visit = (index: number, parent: number[], depth: number) => {
    const node = gltf.nodes?.[index];
    if (!node || depth > 64) return;
    const m = multiply(parent, node.matrix ?? compose(node.translation, node.rotation, node.scale));
    const mirrored = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) < 0;
    for (const part of gltf.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
      if ((part.mode ?? 4) !== 4) continue;
      const points = read(part.attributes["POSITION"] ?? -1, "VEC3");
      const order = part.indices === undefined ? Float64Array.from({ length: points.length / 3 }, (_, i) => i) : read(part.indices, "SCALAR");
      for (let i = 0; i + 2 < order.length; i += 3) for (const k of mirrored ? [0, 2, 1] : [0, 1, 2]) {
        const at = order[i + k]! * 3, x = points[at]!, y = points[at + 1]!, z = points[at + 2]!;
        // Transform, then turn glTF's Y-up into the printer's Z-up.
        out.push(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, -(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!), m[1]! * x + m[5]! * y + m[9]! * z + m[13]!);
      }
    }
    for (const child of node.children ?? []) visit(child, m, depth + 1);
  };
  for (const root of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY, 0);

  const mesh = new Float32Array(out), { min, max, size } = meshBounds(mesh);
  if (!mesh.length || !(size[2] > 0) || !size.every(Number.isFinite)) throw new Error("GLB has no usable geometry");
  const scale = height / size[2], origin = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
  for (let i = 0; i < mesh.length; i++) mesh[i] = (mesh[i]! - origin[i % 3]!) * scale;
  return mesh;
}

function multiply(a: number[], b: number[]) {
  return Array.from({ length: 16 }, (_, i) => {
    const row = i % 4, column = i - row;
    return a[row]! * b[column]! + a[row + 4]! * b[column + 1]! + a[row + 8]! * b[column + 2]! + a[row + 12]! * b[column + 3]!;
  });
}

function compose([tx, ty, tz] = [0, 0, 0] as number[], [x, y, z, w] = [0, 0, 0, 1] as number[], [sx, sy, sz] = [1, 1, 1] as number[]) {
  const [X, Y, Z, W, a, b, c] = [x!, y!, z!, w!, sx!, sy!, sz!];
  return [
    (1 - 2 * (Y * Y + Z * Z)) * a, 2 * (X * Y + Z * W) * a, 2 * (X * Z - Y * W) * a, 0,
    2 * (X * Y - Z * W) * b, (1 - 2 * (X * X + Z * Z)) * b, 2 * (Y * Z + X * W) * b, 0,
    2 * (X * Z + Y * W) * c, 2 * (Y * Z - X * W) * c, (1 - 2 * (X * X + Y * Y)) * c, 0,
    tx!, ty!, tz!, 1,
  ];
}
