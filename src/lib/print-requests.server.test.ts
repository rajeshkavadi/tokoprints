import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const store = vi.hoisted(() => ({ rows: [] as Row[], removed: [] as string[], uploads: [] as string[] }));
const meshy = vi.hoisted(() => ({ startMeshyTask: vi.fn(), readMeshyTask: vi.fn(), downloadMeshyModel: vi.fn() }));
vi.mock("./meshy.server", () => meshy);
vi.mock("./mesh", async original => ({ ...await original<typeof import("./mesh")>(), glbToMesh: (bytes: ArrayBuffer) => { if (!bytes.byteLength) throw new Error("bad"); return new Float32Array([0, 0, 0, 50, 0, 0, 0, 30, 100]); } }));
vi.mock("@/integrations/supabase/client.server", () => {
  const from = () => {
    const tests: ((row: Row) => boolean)[] = [];
    let action: "select" | "delete" | Row = "select";
    const run = () => {
      const hits = store.rows.filter(row => tests.every(test => test(row)));
      if (action === "delete") store.rows = store.rows.filter(row => !hits.includes(row));
      else if (action !== "select") for (const row of hits) Object.assign(row, action);
      return hits.map(row => ({ ...row }));
    };
    const query = {
      select: () => query, update: (values: Row) => { action = values; return query; }, delete: () => { action = "delete"; return query; },
      eq: (key: string, value: unknown) => { tests.push(row => row[key] === value); return query; },
      gte: (key: string, value: string) => { tests.push(row => row[key] !== null && String(row[key]) >= value); return query; },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (done: (value: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
    };
    return query;
  };
  const storage = { from: () => ({
    createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://store.test/${path}?token=1` } }),
    remove: async (paths: string[]) => { store.removed.push(...paths); return { error: null }; },
    upload: async (path: string) => { store.uploads.push(path); return { error: null }; },
  }) };
  return { supabaseAdmin: { from, storage } };
});

import { deleteRequest, startGeneration, syncGeneration, type PrintRequestRow } from "./print-requests.server";

const add = (values: Row = {}) => {
  const row = { id: crypto.randomUUID(), user_id: "u1", kind: "photos", subject: "object", state: "uploading", photo_paths: ["u1/a/front.jpg", "u1/a/back.jpg"], model_path: null, attempts: 0, generation_started_at: null, provider_task_id: null, created_at: new Date().toISOString(), error: null, ...values };
  store.rows.push(row);
  return { ...row } as unknown as PrintRequestRow;
};
const saved = (row: PrintRequestRow) => store.rows.find(item => item["id"] === row.id)!;

beforeEach(() => {
  store.rows = []; store.removed = []; store.uploads = [];
  vi.resetAllMocks();
  meshy.startMeshyTask.mockResolvedValue("task-1");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([255, 216, 255, 0]), { headers: { "content-range": "bytes 0-15/4000" } })));
});

describe("paid generation", () => {
  it("starts once when the button is pressed twice", async () => {
    const row = add();
    const results = await Promise.allSettled([startGeneration(row), startGeneration(row)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(meshy.startMeshyTask).toHaveBeenCalledTimes(1);
    expect(saved(row)).toMatchObject({ state: "generating", attempts: 1, provider_task_id: "task-1" });
  });
  it("holds the daily customer limit when requests are sent in parallel", async () => {
    const rows = Array.from({ length: 6 }, () => add());
    await Promise.allSettled(rows.map(startGeneration));
    expect(meshy.startMeshyTask.mock.calls.length).toBeLessThanOrEqual(3);
  });
  it("allows three in a row, then stops without using a try", async () => {
    for (let i = 0; i < 3; i++) await startGeneration(add());
    const fourth = add();
    await expect(startGeneration(fourth)).rejects.toThrow(/3 models a day/);
    expect(saved(fourth)).toMatchObject({ state: "uploading", attempts: 0 });
    expect(meshy.startMeshyTask).toHaveBeenCalledTimes(3);
  });
  it("stops at the store-wide limit", async () => {
    for (let i = 0; i < 15; i++) add({ user_id: `other-${i}`, state: "ready", attempts: 1, generation_started_at: new Date().toISOString() });
    await expect(startGeneration(add())).rejects.toThrow(/today’s limit/);
    expect(meshy.startMeshyTask).not.toHaveBeenCalled();
  });
  it("cannot be reset by deleting earlier models", async () => {
    for (let i = 0; i < 3; i++) { const row = add(); await startGeneration(row); await deleteRequest({ ...row, ...saved(row) } as PrintRequestRow); }
    expect(store.removed).toHaveLength(6);
    expect(store.rows.every(row => row["state"] === "deleted" && (row["photo_paths"] as string[]).length === 0)).toBe(true);
    await expect(startGeneration(add())).rejects.toThrow(/3 models a day/);
  });
  it("does not pay for a file that is not a photo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>")));
    await expect(startGeneration(add())).rejects.toThrow(/photo/);
    expect(meshy.startMeshyTask).not.toHaveBeenCalled();
  });
  it("shows a safe message and allows one retry after a provider failure", async () => {
    meshy.startMeshyTask.mockRejectedValue(new DOMException("secret detail", "TimeoutError"));
    const row = add();
    await expect(startGeneration(row)).rejects.toThrow(/unavailable/);
    expect(saved(row)).toMatchObject({ state: "failed", attempts: 1 });
    await expect(startGeneration(add({ state: "failed", attempts: 2 }))).rejects.toThrow(/no tries left/);
  });
});

describe("checking progress", () => {
  const running = () => add({ state: "generating", attempts: 1, provider_task_id: "task-1", generation_started_at: new Date().toISOString() });
  it("stores a finished model", async () => {
    meshy.readMeshyTask.mockResolvedValue({ state: "done", glbUrl: "https://x/y.glb" });
    meshy.downloadMeshyModel.mockResolvedValue(new ArrayBuffer(8));
    const row = running(), result = await syncGeneration(row);
    expect(result.row).toMatchObject({ state: "ready", model_size: [50, 30, 100], model_path: `u1/${row.id}/model.stl` });
  });
  it("keeps waiting through a temporary outage", async () => {
    meshy.readMeshyTask.mockRejectedValue(new Error("Meshy status 503"));
    expect((await syncGeneration(running())).row.state).toBe("generating");
  });
  it("reports a failed task and an unreadable model", async () => {
    meshy.readMeshyTask.mockResolvedValueOnce({ state: "failed", reason: "Try clearer photos" }).mockResolvedValueOnce({ state: "done", glbUrl: "https://x/y.glb" });
    expect((await syncGeneration(running())).row).toMatchObject({ state: "failed", error: "Try clearer photos" });
    meshy.downloadMeshyModel.mockResolvedValue(new ArrayBuffer(0));
    expect((await syncGeneration(running())).row.state).toBe("failed");
  });
  it("releases a request whose start was interrupted", async () => {
    expect((await syncGeneration(add({ state: "generating", attempts: 1, generation_started_at: new Date(Date.now() - 240_000).toISOString() }))).row.state).toBe("failed");
  });
});
