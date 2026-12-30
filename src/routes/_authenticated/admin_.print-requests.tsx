import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, ChevronLeft, ChevronRight, Download, Mail, Phone, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AdminNav } from "@/components/admin-nav";
import { ModelViewer } from "@/components/model-viewer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ensureAdmin } from "@/lib/admin-guard";
import { isWatertight, meshBounds, meshVolume, parseStl, writeStl } from "@/lib/mesh";
import { printedSize, sizeProblem } from "@/lib/print-requests";
import { adminDeletePrintRequest, adminSetPrintRequestStatus, printRequestsOptions, type adminListPrintRequests } from "@/lib/print-requests.functions";

export const Route = createFileRoute("/_authenticated/admin_/print-requests")({
  ssr: false, beforeLoad: () => ensureAdmin(),
  loader: ({ context }) => context.queryClient.ensureQueryData(printRequestsOptions(0)),
  head: () => ({ meta: [
    { title: "Custom models — TokoPrints Admin" }, { name: "description", content: "Review customer design files and photo models." },
    { name: "robots", content: "noindex" }, { property: "og:title", content: "Custom models — TokoPrints Admin" },
    { property: "og:description", content: "Private TokoPrints custom model requests." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }), component: AdminPrintRequests,
});

type Row = Awaited<ReturnType<typeof adminListPrintRequests>>["rows"][number];
type Status = "new" | "contacted" | "declined";
const STATUS: Record<string, string> = { new: "New", contacted: "Contacted", declined: "Declined" };

function AdminPrintRequests() {
  const [page, setPage] = useState(0);
  const query = useQuery(printRequestsOptions(page));
  return <div><AdminNav /><div className="container-page py-8">
    <div className="flex items-center justify-between gap-4"><h1 className="font-display text-3xl font-semibold">Custom models</h1><Button variant="outline" size="icon" aria-label="Refresh requests" onClick={() => void query.refetch()} disabled={query.isFetching}><RefreshCw className={query.isFetching ? "animate-spin" : ""} /></Button></div>
    {query.isPending ? <Skeleton className="mt-8 h-64" /> : query.isError ? <div role="alert" className="mt-8 text-destructive">Could not load requests. <Button variant="outline" onClick={() => void query.refetch()}>Try again</Button></div> : <>
      <p className="mt-2 text-sm text-muted-foreground">{query.data.total} requests</p>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">{query.data.rows.map(row => <RequestCard key={row.id} row={row} />)}</div>
      {query.data.total > 20 && <div className="mt-8 flex items-center justify-center gap-4"><Button size="icon" variant="outline" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(value => value - 1)}><ChevronLeft /></Button><span className="text-sm">Page {page + 1}</span><Button size="icon" variant="outline" aria-label="Next page" disabled={(page + 1) * 20 >= query.data.total} onClick={() => setPage(value => value + 1)}><ChevronRight /></Button></div>}
    </>}
  </div></div>;
}

function RequestCard({ row }: { row: Row }) {
  const queryClient = useQueryClient();
  const statusFn = useServerFn(adminSetPrintRequestStatus), deleteFn = useServerFn(adminDeletePrintRequest);
  const [busy, setBusy] = useState(false);
  const [mesh, setMesh] = useState<Float32Array | null>(null);
  const scale = row.print_scale ?? 1;
  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try { await work(); toast.success(message); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Something went wrong"); }
    finally { setBusy(false); }
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-print-requests"] });
  const mark = (status: Status) => run(async () => { await statusFn({ data: { id: row.id, status } }); await refresh(); }, `Marked as ${STATUS[status]?.toLowerCase()}`);
  const load = async () => {
    if (mesh) return mesh;
    if (!row.modelUrl) throw new Error("The file is missing");
    const response = await fetch(row.modelUrl);
    if (!response.ok) throw new Error("The link has expired. Refresh the page.");
    const parsed = parseStl(await response.arrayBuffer());
    setMesh(parsed);
    return parsed;
  };
  // Always saved at the customer's chosen size in millimetres, so the slicer needs no scaling.
  const download = () => run(async () => {
    const parsed = await load(), height = Math.round(meshBounds(parsed).size[2] * scale);
    const url = URL.createObjectURL(new Blob([writeStl(parsed, scale)], { type: "model/stl" })), link = document.createElement("a");
    link.href = url;
    link.download = `tokoprints-${row.id.slice(0, 8)}-${height}mm.stl`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, "Saved at the requested size");

  // Measured from the actual file, not from what the customer's browser reported.
  const facts = mesh ? (() => { const size = meshBounds(mesh).size; return { size: printedSize(size, scale), problem: sizeProblem(size, scale), closed: isWatertight(mesh), volume: meshVolume(mesh) * scale ** 3 / 1000, triangles: mesh.length / 9 }; })() : null;
  return <article className="overflow-hidden rounded-lg border border-border bg-card">
    {mesh ? <div className="p-3"><ModelViewer mesh={mesh} label={`Model from ${row.full_name}`} /></div> : <div className="flex h-48 items-center justify-center bg-muted"><Button variant="outline" disabled={busy || !row.modelUrl} onClick={() => void run(load, "Model opened")}>{row.modelUrl ? "Show model" : "File missing"}</Button></div>}
    <div className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-2"><h2 className="break-words font-display text-xl font-semibold">{row.full_name}</h2><span className="rounded-md bg-muted px-2 py-1 text-xs font-semibold">{STATUS[row.review_status] ?? row.review_status}</span></div>
      <p className="text-sm">{row.kind === "stl" ? "Uploaded STL" : row.subject === "person" ? "AI model of a person" : "AI model of an object"} · {(facts?.size ?? row.model_size?.map(value => value * scale) ?? []).map(value => value.toFixed(1)).join(" × ")} mm</p>
      {facts && <p className="text-sm text-muted-foreground">{facts.volume.toFixed(1)} cm³ solid{facts.closed ? "" : " (rough: mesh is not closed)"} · {facts.triangles.toLocaleString("en-IN")} triangles · {facts.closed === null ? "too detailed to check for gaps" : facts.closed ? "closed mesh" : "has gaps, repair in the slicer"}</p>}
      {facts?.problem && <p role="alert" className="text-sm text-destructive">{facts.problem}</p>}
      <div className="space-y-2 text-sm"><a className="flex items-center gap-2 text-primary hover:underline" href={`tel:${(row.phone ?? "").replace(/[^\d+]/g, "")}`}><Phone className="h-4 w-4 shrink-0" />{row.phone}</a><a className="flex items-start gap-2 break-all text-primary hover:underline" href={`mailto:${row.email}`}><Mail className="mt-0.5 h-4 w-4 shrink-0" />{row.email}</a></div>
      {row.description && <p className="whitespace-pre-wrap break-words text-sm">{row.description}</p>}
      {row.photoUrls.length > 0 && <div className="flex gap-2 overflow-x-auto">{row.photoUrls.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Customer photo ${index + 1}`} loading="lazy" className="h-24 w-20 shrink-0 rounded-md bg-muted object-contain" /></a>)}</div>}
      <p className="text-xs text-muted-foreground">Received {row.submitted_at && new Date(row.submitted_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !row.modelUrl} onClick={() => void download()}><Download />Download STL</Button>
        {row.review_status === "new" ? <><Button variant="outline" disabled={busy} onClick={() => void mark("contacted")}><Check />Mark contacted</Button><Button variant="outline" disabled={busy} onClick={() => void mark("declined")}><X />Decline</Button></> : <Button variant="outline" disabled={busy} onClick={() => void mark("new")}>Mark as new</Button>}
        <Button variant="ghost" size="icon" aria-label="Delete request and files" disabled={busy} onClick={() => { if (window.confirm("Delete this request with its photos and model? This cannot be undone.")) void run(async () => { await deleteFn({ data: { id: row.id } }); await refresh(); }, "Request deleted"); }}><Trash2 /></Button>
      </div>
    </div>
  </article>;
}
