// Meshy multi-view photo-to-model client. Server-only: reads MESHY_API_KEY.
const ENDPOINT = "https://api.meshy.ai/openapi/v1/multi-image-to-3d";
const MODEL_LIMIT = 40 * 1024 * 1024;

export type MeshyResult =
  | { state: "running"; progress: number }
  | { state: "failed"; reason: string }
  | { state: "done"; glbUrl: string };

export const meshyReady = () => Boolean(process.env["MESHY_API_KEY"]);

const headers = () => ({ Authorization: `Bearer ${process.env["MESHY_API_KEY"]}`, "Content-Type": "application/json" });

/**
 * Starts one paid generation (20 credits, no texture). Never retried: after a
 * timeout the task may still exist and a second call would be charged again.
 */
export async function startMeshyTask(imageUrls: string[]): Promise<string> {
  const response = await fetch(ENDPOINT, {
    method: "POST", headers: headers(), signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      image_urls: imageUrls, ai_model: "latest", should_texture: false, enable_pbr: false, moderation: true,
      should_remesh: true, topology: "triangle", target_polycount: 150_000, target_formats: ["glb"],
    }),
  });
  if (!response.ok) {
    console.error("[meshy] create failed", response.status, (await response.text()).slice(0, 500));
    throw new Error(response.status === 400 || response.status === 422
      ? "These photos could not be used. Try clearer photos with one subject and a plain background."
      : "The model maker is unavailable right now. Please try again later.");
  }
  const body = await response.json() as { result?: unknown };
  if (typeof body.result !== "string" || !body.result) throw new Error("The model maker is unavailable right now. Please try again later.");
  return body.result;
}

export async function readMeshyTask(taskId: string): Promise<MeshyResult> {
  const response = await fetch(`${ENDPOINT}/${encodeURIComponent(taskId)}`, { headers: headers(), signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) return { state: "failed", reason: "This model is no longer available. Please try again." };
  // Anything else is temporary: throw so the request stays in progress.
  if (!response.ok) throw new Error(`Meshy status ${response.status}`);
  const task = await response.json() as { status?: string; progress?: number; model_urls?: { glb?: string }; task_error?: { message?: string } };
  if (task.status === "PENDING" || task.status === "IN_PROGRESS") return { state: "running", progress: Math.min(99, Math.max(0, Math.round(task.progress ?? 0))) };
  if (task.status === "SUCCEEDED" && task.model_urls?.glb) return { state: "done", glbUrl: task.model_urls.glb };
  console.error("[meshy] task ended", taskId, task.status, task.task_error?.message);
  return { state: "failed", reason: "We could not build a model from these photos. Try clearer photos with one subject and a plain background." };
}

export async function downloadMeshyModel(url: string): Promise<ArrayBuffer> {
  if (new URL(url).protocol !== "https:") throw new Error("Unexpected model address");
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Model download status ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MODEL_LIMIT) throw new Error("Model is too large");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MODEL_LIMIT) throw new Error("Model is too large");
  return bytes;
}
