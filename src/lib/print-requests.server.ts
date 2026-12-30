// Server-only storage, spending and generation steps for print requests.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { matchesImageSignature } from "./ideas";
import { glbToMesh, isWatertight, meshBounds, writeStl, type Size } from "./mesh";
import { downloadMeshyModel, readMeshyTask, startMeshyTask } from "./meshy.server";
import {
  DAILY_GENERATIONS_PER_CUSTOMER, DAILY_GENERATIONS_TOTAL, MAX_ATTEMPTS_PER_REQUEST, PHOTO_LIMIT, PRINT_BUCKET, STORED_HEIGHT_MM,
} from "./print-requests";

export type PrintRequestRow = Database["public"]["Tables"]["print_requests"]["Row"];
const DAY = 86_400_000;
const START_GRACE = 3 * 60_000;
const files = () => supabaseAdmin.storage.from(PRINT_BUCKET);

/** Signed links are issued against the internal address; rewrite them to the public one. */
export function publicFileUrl(signed: string) {
  const url = new URL(signed);
  return `${import.meta.env["VITE_SUPABASE_URL"]}${url.pathname}${url.search}`;
}

export async function signedFileUrl(path: string, seconds = 3600) {
  const { data } = await files().createSignedUrl(path, seconds);
  return data ? publicFileUrl(data.signedUrl) : null;
}

export async function ownedRequest(id: string, userId: string): Promise<PrintRequestRow> {
  const { data } = await supabaseAdmin.from("print_requests").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (!data) throw new Error("Request not found");
  return data;
}

/** Reads only the first bytes of a stored file, plus its full length. */
export async function readFileHead(path: string, bytes = 512) {
  const { data } = await files().createSignedUrl(path, 60);
  if (!data) return null;
  const response = await fetch(data.signedUrl, { headers: { Range: `bytes=0-${bytes - 1}` } });
  if (!response.ok || !response.body) return null;
  const length = Number(response.headers.get("content-range")?.split("/")[1] ?? response.headers.get("content-length") ?? 0);
  const reader = response.body.getReader(), head = new Uint8Array(bytes);
  let filled = 0;
  while (filled < bytes) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, bytes - filled);
    head.set(part, filled);
    filled += part.length;
  }
  await reader.cancel().catch(() => undefined);
  return { head: head.subarray(0, filled), length };
}

export async function deleteRequest(row: Pick<PrintRequestRow, "id" | "photo_paths" | "model_path" | "generation_started_at">) {
  const paths = [...row.photo_paths, ...(row.model_path ? [row.model_path] : [])];
  if (paths.length) {
    const { error } = await files().remove(paths);
    // Keep the row when files survive, so they can still be found and deleted.
    if (error) throw new Error("Could not delete the files. Please try again.");
  }
  // A paid generation from the last day must keep counting towards the spending
  // limits, so that row is emptied of personal data now and removed later.
  const counts = row.generation_started_at !== null && Date.now() - Date.parse(row.generation_started_at) < DAY;
  const table = supabaseAdmin.from("print_requests");
  const { error } = await (counts
    ? table.update({ state: "deleted", photo_paths: [], model_path: null, full_name: null, phone: null, email: null, description: "", error: null }).eq("id", row.id)
    : table.delete().eq("id", row.id));
  if (error) throw new Error("Could not delete this request. Please try again.");
}

async function generationsSince(since: string, userId?: string) {
  let query = supabaseAdmin.from("print_requests").select("attempts").gte("generation_started_at", since);
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query;
  if (error || !data) throw new Error("Could not start your model. Please try again.");
  return data.reduce((sum, row) => sum + row.attempts, 0);
}

export async function startGeneration(row: PrintRequestRow) {
  if (row.kind !== "photos" || (row.state !== "uploading" && row.state !== "failed")) throw new Error("This model has already been started");
  if (row.attempts >= MAX_ATTEMPTS_PER_REQUEST) throw new Error("This request has no tries left. Start again with new photos.");
  const urls: string[] = [];
  for (const path of row.photo_paths) {
    const file = await readFileHead(path, 16);
    if (!file || file.length > PHOTO_LIMIT || !matchesImageSignature(file.head, "image/jpeg")) throw new Error("A photo did not upload correctly. Please add it again.");
    const url = await signedFileUrl(path);
    if (!url) throw new Error("A photo did not upload correctly. Please add it again.");
    urls.push(url);
  }
  // Claim first: only one caller can move this exact state on, so a double click is charged once.
  const { data: claimed } = await supabaseAdmin.from("print_requests")
    .update({ state: "generating", attempts: row.attempts + 1, generation_started_at: new Date().toISOString(), consent_at: new Date().toISOString(), provider_task_id: null, error: null })
    .eq("id", row.id).eq("state", row.state).eq("attempts", row.attempts).select("id").maybeSingle();
  if (!claimed) throw new Error("This model has already been started");
  const release = (values: Partial<PrintRequestRow>) => supabaseAdmin.from("print_requests").update(values).eq("id", row.id).eq("state", "generating");
  try {
    // Counted after claiming, so parallel requests see each other and cannot slip past the limit.
    const since = new Date(Date.now() - DAY).toISOString();
    const [mine, everyone] = await Promise.all([generationsSince(since, row.user_id), generationsSince(since)]);
    if (mine > DAILY_GENERATIONS_PER_CUSTOMER) throw new Error(`You can make ${DAILY_GENERATIONS_PER_CUSTOMER} models a day. Please try again tomorrow.`);
    if (everyone > DAILY_GENERATIONS_TOTAL) throw new Error("We have reached today’s limit for new models. Please try again tomorrow.");
  } catch (error) {
    await release({ state: row.state, attempts: row.attempts, generation_started_at: row.generation_started_at });
    throw error;
  }
  try {
    const taskId = await startMeshyTask(urls);
    await release({ provider_task_id: taskId });
  } catch (error) {
    const reason = error instanceof Error && error.name === "Error" ? error.message : "The model maker is unavailable right now. Please try again later.";
    await release({ state: "failed", error: reason });
    throw new Error(reason);
  }
}

/** Moves an in-progress model forward. Safe to call repeatedly and from several pages at once. */
export async function syncGeneration(row: PrintRequestRow): Promise<{ row: PrintRequestRow; progress: number }> {
  if (row.state !== "generating") return { row, progress: row.state === "failed" ? 0 : 100 };
  const save = async (values: Partial<PrintRequestRow>) => {
    await supabaseAdmin.from("print_requests").update(values).eq("id", row.id).eq("state", "generating").eq("attempts", row.attempts);
    const { data } = await supabaseAdmin.from("print_requests").select("*").eq("id", row.id).maybeSingle();
    return { row: data ?? row, progress: 100 };
  };
  if (!row.provider_task_id) {
    const waiting = Date.now() - Date.parse(row.generation_started_at ?? row.created_at) < START_GRACE;
    return waiting ? { row, progress: 0 } : save({ state: "failed", error: "The model did not start. Please try again." });
  }
  let glb: ArrayBuffer;
  try {
    const result = await readMeshyTask(row.provider_task_id);
    if (result.state === "running") return { row, progress: result.progress };
    if (result.state === "failed") return save({ state: "failed", error: result.reason });
    glb = await downloadMeshyModel(result.glbUrl);
  } catch (error) {
    console.error("[print-requests] sync will retry", row.id, error);
    return { row, progress: 99 };
  }
  let stl: Uint8Array<ArrayBuffer>, size: Size, watertight: boolean | null;
  try {
    const mesh = glbToMesh(glb, STORED_HEIGHT_MM);
    size = meshBounds(mesh).size;
    watertight = isWatertight(mesh);
    stl = writeStl(mesh);
  } catch (error) {
    console.error("[print-requests] conversion failed", row.id, error);
    return save({ state: "failed", error: "The finished model could not be read. Please try again." });
  }
  const path = `${row.user_id}/${row.id}/model.stl`;
  const { error } = await files().upload(path, stl, { contentType: "model/stl", upsert: true });
  if (error) { console.error("[print-requests] model save will retry", row.id, error); return { row, progress: 99 }; }
  return save({ state: "ready", model_path: path, model_size: size, watertight, error: null });
}
