import { createServerFn } from "@tanstack/react-start";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Size } from "./mesh";
import { looksLikeStl, PRINT_BUCKET, sizeProblem, startSchema, submitSchema } from "./print-requests";

const idSchema = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;

/** Lets the page hide photo-to-model until its key is configured. */
export const getPhotoModelsEnabled = createServerFn({ method: "GET" }).handler(async () => {
  const { meshyReady } = await import("./meshy.server");
  return { enabled: meshyReady() };
});

export const startPrintRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof startSchema>) => startSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { deleteRequest } = await import("./print-requests.server");
    const { meshyReady } = await import("./meshy.server");
    if (data.kind === "photos" && !meshyReady()) throw new Error("Making models from photos is not available yet");
    const dayAgo = new Date(Date.now() - DAY).toISOString();
    const { count, error: countError } = await supabaseAdmin.from("print_requests").select("id", { count: "exact", head: true }).eq("user_id", context.userId).gte("created_at", dayAgo);
    if (countError) throw new Error("Could not start. Please try again.");
    if ((count ?? 0) >= 10) throw new Error("You’ve started ten requests today. Please try again tomorrow.");
    // Clear this customer's abandoned uploads and emptied rows so private files do not pile up.
    const { data: stale } = await supabaseAdmin.from("print_requests").select("id, photo_paths, model_path, generation_started_at").eq("user_id", context.userId).in("state", ["uploading", "deleted"]).lt("created_at", dayAgo).limit(10);
    for (const row of stale ?? []) await deleteRequest(row).catch(error => console.error("[print-requests] cleanup failed", row.id, error));

    const id = crypto.randomUUID(), folder = `${context.userId}/${id}`;
    const names = data.kind === "stl" ? ["model"] : data.views;
    const paths = names.map(name => `${folder}/${name}.${data.kind === "stl" ? "stl" : "jpg"}`);
    const { error } = await supabaseAdmin.from("print_requests").insert({
      id, user_id: context.userId, kind: data.kind, subject: data.kind === "photos" ? data.subject : null,
      photo_paths: data.kind === "photos" ? paths : [], model_path: data.kind === "stl" ? paths[0]! : null,
    });
    if (error) throw new Error("Could not start. Please try again.");
    const uploads = await Promise.all(paths.map(async (path, index) => {
      const { data: signed } = await supabaseAdmin.storage.from(PRINT_BUCKET).createSignedUploadUrl(path, { upsert: true });
      if (!signed) throw new Error("Could not prepare the upload. Please try again.");
      return { name: names[index]!, path, token: signed.token };
    }));
    return { id, uploads };
  });

export const generatePrintModel = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; consent: true }) => idSchema.extend({ consent: z.literal(true) }).parse(input))
  .handler(async ({ data, context }) => {
    const { ownedRequest, startGeneration } = await import("./print-requests.server");
    await startGeneration(await ownedRequest(data.id, context.userId));
    return { ok: true };
  });

export const getPrintRequest = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => idSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { ownedRequest, signedFileUrl, syncGeneration } = await import("./print-requests.server");
    const { row, progress } = await syncGeneration(await ownedRequest(data.id, context.userId));
    return {
      id: row.id, subject: row.subject as "object" | "person" | null, state: row.state, progress, error: row.error, watertight: row.watertight,
      size: row.model_size as Size | null,
      modelUrl: row.model_path && (row.state === "ready" || row.state === "submitted") ? await signedFileUrl(row.model_path) : null,
    };
  });

export const printRequestOptions = (id: string) => queryOptions({
  queryKey: ["print-request", id],
  queryFn: () => getPrintRequest({ data: { id } }),
  // Only poll while a model is being made; background tabs stop on their own.
  refetchInterval: query => query.state.data?.state === "generating" ? 6000 : false,
  staleTime: 5000,
});

export const listMyPrintRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("print_requests").select("id, kind, subject, state, review_status, created_at").eq("user_id", context.userId).not("state", "in", "(uploading,deleted)").order("created_at", { ascending: false }).limit(20);
    if (error) throw new Error("Could not load your requests");
    return data;
  });

export const submitPrintRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof submitSchema>) => submitSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { ownedRequest, readFileHead } = await import("./print-requests.server");
    const { id, scale, size: reportedSize, watertight, ...contact } = data;
    const row = await ownedRequest(id, context.userId);
    if (row.state === "submitted") return { ok: true };
    const fromPhotos = row.kind === "photos";
    if (row.state !== (fromPhotos ? "ready" : "uploading") || !row.model_path) throw new Error("This model is not ready to send yet");
    const size = fromPhotos ? row.model_size as Size : reportedSize;
    const problem = sizeProblem(size, scale, row.subject as "object" | "person" | null);
    if (problem) throw new Error(problem);
    if (!fromPhotos) {
      const file = await readFileHead(row.model_path);
      if (!file || !looksLikeStl(file.head, file.length)) throw new Error("This file did not upload as a readable STL. Please try again.");
    }
    const { data: saved, error } = await supabaseAdmin.from("print_requests")
      .update({ ...contact, print_scale: scale, model_size: size, watertight: fromPhotos ? row.watertight : watertight, state: "submitted", submitted_at: new Date().toISOString() })
      .eq("id", row.id).eq("state", row.state).select("id").maybeSingle();
    if (error || !saved) throw new Error("Could not send your request. Please try again.");
    return { ok: true };
  });

export const deleteMyPrintRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => idSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { deleteRequest, ownedRequest } = await import("./print-requests.server");
    const row = await ownedRequest(data.id, context.userId);
    if (row.state === "deleted") return { ok: true };
    if (row.state === "generating") throw new Error("Wait for the model to finish, then delete it");
    if (row.state === "submitted" && row.review_status === "contacted") throw new Error("We are already working on this one. Contact us to cancel it and delete the files.");
    await deleteRequest(row);
    return { ok: true };
  });

type AdminContext = { userId: string; supabase: { rpc: (name: "has_role", args: { _user_id: string; _role: "admin" }) => PromiseLike<{ data: boolean | null; error: unknown }> } };
async function requireAdmin(context: AdminContext) {
  const { data, error } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (error || !data) throw new Error("Admin access required");
}

export const adminListPrintRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { page: number }) => z.object({ page: z.number().int().min(0).max(10000) }).parse(input))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { data: rows, error, count } = await context.supabase.from("print_requests")
      .select("id, kind, subject, full_name, phone, email, description, photo_paths, model_path, model_size, print_scale, watertight, review_status, submitted_at", { count: "exact" })
      .eq("state", "submitted").order("submitted_at", { ascending: false }).range(data.page * 20, data.page * 20 + 19);
    if (error) throw new Error("Could not load print requests");
    const { publicFileUrl } = await import("./print-requests.server");
    const paths = rows.flatMap(row => [...row.photo_paths, ...(row.model_path ? [row.model_path] : [])]);
    const { data: signed } = paths.length ? await context.supabase.storage.from(PRINT_BUCKET).createSignedUrls(paths, 3600) : { data: [] };
    const link = (path: string | null) => { const url = signed?.find(file => file.path === path)?.signedUrl; return url ? publicFileUrl(url) : null; };
    return { total: count ?? 0, rows: rows.map(({ photo_paths, model_path, ...row }) => ({ ...row, modelUrl: link(model_path), photoUrls: photo_paths.map(link).filter(url => url !== null) })) };
  });

export const printRequestsOptions = (page: number) => queryOptions({ queryKey: ["admin-print-requests", page], queryFn: () => adminListPrintRequests({ data: { page } }), staleTime: 60000 });

export const adminSetPrintRequestStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; status: "new" | "contacted" | "declined" }) => idSchema.extend({ status: z.enum(["new", "contacted", "declined"]) }).parse(input))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { error } = await context.supabase.from("print_requests").update({ review_status: data.status }).eq("id", data.id).select("id").single();
    if (error) throw new Error("Could not update request");
    return { ok: true };
  });

export const adminDeletePrintRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => idSchema.parse(input))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { data: row } = await context.supabase.from("print_requests").select("id, photo_paths, model_path, generation_started_at").eq("id", data.id).maybeSingle();
    if (!row) throw new Error("Request not found");
    const { deleteRequest } = await import("./print-requests.server");
    await deleteRequest(row);
    return { ok: true };
  });
