import { describe, expect, it } from "vitest";
import { glbToMesh, isWatertight, meshBounds, meshVolume, parseStl, writeStl } from "./mesh";

const FACES = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
const corners = (x: number, y: number, z: number) => [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
const box = (x: number, y: number, z: number) => new Float32Array(FACES.flatMap(index => corners(x, y, z)[index]!));

function glb(node: object, extra: object = {}) {
  const points = new Float32Array(corners(1, 2, 0.5).flat()), indices = new Uint16Array(FACES);
  const bin = new Uint8Array(points.byteLength + indices.byteLength);
  bin.set(new Uint8Array(points.buffer)); bin.set(new Uint8Array(indices.buffer), points.byteLength);
  let json = JSON.stringify({
    scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, ...node }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3" }, { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" }],
    bufferViews: [{ byteLength: points.byteLength }, { byteOffset: points.byteLength, byteLength: indices.byteLength }], ...extra,
  });
  json = json.padEnd(Math.ceil(json.length / 4) * 4);
  const out = new Uint8Array(12 + 8 + json.length + 8 + bin.length), view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, json.length, 0x4e4f534a].forEach((value, i) => view.setUint32(i * 4, value, true));
  out.set(new TextEncoder().encode(json), 20);
  view.setUint32(20 + json.length, bin.length, true); view.setUint32(24 + json.length, 0x004e4942, true);
  out.set(bin, 28 + json.length);
  return out;
}
/** Signed volume is positive only when faces point outwards. */
const signed = (mesh: Float32Array) => { let sum = 0; for (let i = 0; i < mesh.length; i += 9) { const p = [...mesh.subarray(i, i + 9)] as number[]; sum += p[0]! * (p[4]! * p[8]! - p[5]! * p[7]!) - p[1]! * (p[3]! * p[8]! - p[5]! * p[6]!) + p[2]! * (p[3]! * p[7]! - p[4]! * p[6]!); } return sum / 6; };

describe("STL files", () => {
  it("round-trips a binary file and applies the print scale", () => {
    const mesh = parseStl(writeStl(box(10, 20, 30), 2));
    expect(meshBounds(mesh).size).toEqual([20, 40, 60]);
    expect(meshVolume(mesh)).toBeCloseTo(48000, 0);
  });
  it("reads a binary file whose header starts with 'solid'", () => {
    const bytes = writeStl(box(1, 1, 1));
    bytes.set(new TextEncoder().encode("solid exported"));
    expect(parseStl(bytes).length).toBe(108);
  });
  it("reads a text file with exponents", () => {
    const text = "solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1e1 0 0\nvertex 0 -2.5E+0 0\nendloop\nendfacet\nendsolid a";
    expect([...parseStl(new TextEncoder().encode(text))]).toEqual([0, 0, 0, 10, 0, 0, 0, -2.5, 0]);
  });
  it.each([["empty", new Uint8Array(0)], ["picture", new Uint8Array(200).fill(137)], ["cut short", writeStl(box(1, 1, 1)).slice(0, 300)], ["header only", new TextEncoder().encode("solid nothing")]])("rejects a file that is %s", (_, bytes) => expect(() => parseStl(bytes)).toThrow(/STL/));
  it("rejects coordinates that are not numbers", () => {
    const bytes = writeStl(box(1, 1, 1));
    new DataView(bytes.buffer).setFloat32(96, NaN, true);
    expect(() => parseStl(bytes)).toThrow(/damaged/);
  });
});

describe("gap check", () => {
  it("accepts a closed box", () => expect(isWatertight(box(10, 20, 30))).toBe(true));
  it("finds a missing triangle", () => expect(isWatertight(box(10, 20, 30).slice(9))).toBe(false));
  it("declines to guess for very detailed files", () => expect(isWatertight(new Float32Array(250_001 * 9))).toBeNull());
});

describe("generated GLB models", () => {
  it("stands upright on the bed at the requested height", () => {
    const mesh = glbToMesh(glb({}), 100), { min, max, size } = meshBounds(mesh);
    // glTF height is Y (2 of 1 x 2 x 0.5), so width 50, depth 25, height 100.
    expect(size.map(value => Math.round(value))).toEqual([50, 25, 100]);
    expect(min[2]).toBeCloseTo(0); expect(min[0] + max[0]).toBeCloseTo(0);
    expect(signed(mesh)).toBeGreaterThan(0); expect(isWatertight(mesh)).toBe(true);
  });
  it("applies node rotation", () => {
    const mesh = glbToMesh(glb({ rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }), 100);
    expect(meshBounds(mesh).size.map(value => Math.round(value))).toEqual([200, 50, 100]);
  });
  it("keeps faces pointing outwards when a node is mirrored", () => expect(signed(glbToMesh(glb({ scale: [-1, 1, 1] }), 100))).toBeGreaterThan(0));
  it("refuses compressed geometry instead of producing a broken model", () => expect(() => glbToMesh(glb({}, { extensionsRequired: ["KHR_draco_mesh_compression"] }), 100)).toThrow(/draco/));
});
