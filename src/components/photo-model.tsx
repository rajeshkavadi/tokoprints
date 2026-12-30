import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Camera, ImagePlus, LoaderCircle, Sparkles, Trash2, X } from "lucide-react";
import { GuidedCamera } from "@/components/guided-camera";
import { ModelViewer } from "@/components/model-viewer";
import { PrintRequestForm } from "@/components/print-request-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { supabase } from "@/integrations/supabase/client";
import { parseStl } from "@/lib/mesh";
import { preparePhoto } from "@/lib/photo";
import { MAX_PRINT_MM, MIN_PERSON_MM, MIN_PRINT_MM, PRINT_BUCKET, printedSize, REQUIRED_VIEWS, sizeProblem, VIEWS, type View } from "@/lib/print-requests";
import { deleteMyPrintRequest, generatePrintModel, printRequestOptions, startPrintRequest } from "@/lib/print-requests.functions";

type Subject = "object" | "person";
type Photos = Partial<Record<View, { file: File; url: string }>>;

export function PhotoModel({ email, requestId, onRequest, onDone }: { email: string; requestId: string | null; onRequest: (id: string | null) => void; onDone: () => void }) {
  return requestId ? <ModelResult key={requestId} id={requestId} email={email} onRestart={() => onRequest(null)} onDone={onDone} /> : <PhotoCapture onStarted={onRequest} />;
}

function PhotoCapture({ onStarted }: { onStarted: (id: string) => void }) {
  const startFn = useServerFn(startPrintRequest), generateFn = useServerFn(generatePrintModel);
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null), target = useRef<View>("front"), latest = useRef<Photos>({});
  const [subject, setSubject] = useState<Subject>("object");
  const [photos, setPhotos] = useState<Photos>({});
  const [camera, setCamera] = useState<View | null>(null);
  const [consent, setConsent] = useState(false);
  const [step, setStep] = useState("");
  const [error, setError] = useState("");

  const setPhoto = useCallback((view: View, file: File | null) => {
    const old = latest.current[view];
    if (old) URL.revokeObjectURL(old.url);
    const next = { ...latest.current };
    if (file) next[view] = { file, url: URL.createObjectURL(file) }; else delete next[view];
    latest.current = next;
    setPhotos(next);
  }, []);
  useEffect(() => () => { for (const photo of Object.values(latest.current)) URL.revokeObjectURL(photo.url); }, []);
  const choose = async (view: View, file?: File) => {
    if (!file) return;
    setError("");
    try { setPhoto(view, await preparePhoto(file)); }
    catch (err) { setError(err instanceof Error ? err.message : "This picture could not be opened"); }
    finally { if (input.current) input.current.value = ""; }
  };

  const missing = REQUIRED_VIEWS.filter(view => !photos[view]);
  const create = async () => {
    if (step || missing.length || !consent) return;
    setError("");
    setStep("Uploading your photos…");
    try {
      const views = VIEWS.filter(view => photos[view]);
      const { id, uploads } = await startFn({ data: { kind: "photos", subject, views } });
      await Promise.all(uploads.map(async upload => {
        const { error: failed } = await supabase.storage.from(PRINT_BUCKET).uploadToSignedUrl(upload.path, upload.token, photos[upload.name as View]!.file, { contentType: "image/jpeg" });
        if (failed) throw new Error("A photo could not be uploaded. Check your connection and try again.");
      }));
      setStep("Starting your model…");
      await generateFn({ data: { id, consent: true } });
      void queryClient.invalidateQueries({ queryKey: ["my-print-requests"] });
      onStarted(id);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not start your model. Please try again."); }
    finally { setStep(""); }
  };

  return <div className="space-y-6">
    <fieldset className="space-y-3"><legend className="text-sm font-medium">What are we making?</legend>
      <div className="flex gap-2">{(["object", "person"] as const).map(value => <Button key={value} type="button" variant={subject === value ? "default" : "outline"} aria-pressed={subject === value} onClick={() => { setSubject(value); setConsent(false); }}>{value === "object" ? "An object" : "A person"}</Button>)}</div>
    </fieldset>
    <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
      <li>Use a plain background and even light, with nothing else in the picture.</li>
      <li>{subject === "person" ? "Keep the same pose, clothes and distance in every photo. Head and shoulders gives the clearest face." : "Keep the same distance in every photo. Shiny, clear or very thin things rarely come out well."}</li>
      <li>Front and back are needed. Adding both sides gives a noticeably better shape.</li>
    </ul>
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Choose a photo" tabIndex={-1} onChange={event => void choose(target.current, event.target.files?.[0])} />
    <Button type="button" variant="outline" onClick={() => setCamera(VIEWS.find(view => !photos[view]) ?? "front")}><Camera />Use the camera</Button>
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">{VIEWS.map(view => {
      const photo = photos[view];
      return <div key={view} className="space-y-2">
        <p className="text-sm font-medium"><span className="capitalize">{view}</span>{REQUIRED_VIEWS.includes(view) ? " *" : <span className="font-normal text-muted-foreground"> (optional)</span>}</p>
        <div className="relative aspect-[3/4] overflow-hidden rounded-lg border border-dashed border-input bg-muted/30" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void choose(view, event.dataTransfer.files[0]); }}>
          {photo ? <><img src={photo.url} alt={`${view} view`} className="h-full w-full object-contain" /><Button type="button" variant="secondary" size="icon" className="absolute right-1 top-1 h-8 w-8" aria-label={`Remove ${view} photo`} onClick={() => setPhoto(view, null)}><X /></Button></>
            : <button type="button" aria-label={`Upload ${view} photo`} className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { target.current = view; input.current?.click(); }}><ImagePlus className="h-6 w-6" />Upload</button>}
        </div>
      </div>;
    })}</div>
    <div className="flex items-start gap-3 rounded-lg bg-muted p-4">
      <Checkbox id="photo-consent" checked={consent} onCheckedChange={value => setConsent(value === true)} className="mt-0.5" />
      <Label htmlFor="photo-consent" className="text-sm font-normal leading-relaxed">{subject === "person" ? "This is me, or this person has agreed to this. If they are under 18, I am their parent or guardian. " : "I have the right to have this object copied. "}I agree that these photos are sent to Meshy, the outside AI service that builds the model, and seen by the TokoPrints team. I can delete them here afterwards.</Label>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="space-y-2">
      <Button type="button" size="lg" disabled={Boolean(step) || missing.length > 0 || !consent} onClick={() => void create()}>{step ? <LoaderCircle className="animate-spin" /> : <Sparkles />}{step || "Create my model"}</Button>
      {missing.length > 0 && <p className="text-xs text-muted-foreground">Still needed: {missing.join(" and ")} photo.</p>}
    </div>
    <GuidedCamera open={camera !== null} start={camera ?? "front"} subject={subject} onOpenChange={open => { if (!open) setCamera(null); }} onPhoto={setPhoto} />
  </div>;
}

function ModelResult({ id, email, onRestart, onDone }: { id: string; email: string; onRestart: () => void; onDone: () => void }) {
  const queryClient = useQueryClient();
  const deleteFn = useServerFn(deleteMyPrintRequest);
  const request = useQuery(printRequestOptions(id));
  const data = request.data;
  const model = useQuery({
    queryKey: ["print-request-model", id], enabled: Boolean(data?.modelUrl), staleTime: Infinity,
    queryFn: async () => { const response = await fetch(data!.modelUrl!); if (!response.ok) throw new Error("Model unavailable"); return parseStl(await response.arrayBuffer()); },
  });
  const [height, setHeight] = useState(120);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    if (!window.confirm("Delete this model and its photos? This cannot be undone.")) return;
    setDeleting(true);
    try { await deleteFn({ data: { id } }); await queryClient.invalidateQueries({ queryKey: ["my-print-requests"] }); onRestart(); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not delete this model"); setDeleting(false); }
  };

  if (request.isPending) return <p role="status" className="py-10 text-sm text-muted-foreground">Opening your model…</p>;
  if (!data) return <div role="alert" className="space-y-3 py-6 text-sm text-destructive"><p>Your model could not be opened.</p><Button variant="outline" onClick={() => void request.refetch()}>Try again</Button></div>;
  if (data.state === "generating") return <section role="status" className="space-y-4 rounded-lg border border-border bg-card p-6">
    <h2 className="flex items-center gap-2 font-display text-xl font-semibold"><LoaderCircle className="h-5 w-5 animate-spin" />Building your model</h2>
    <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${Math.max(4, data.progress)}%` }} /></div>
    <p className="text-sm text-muted-foreground">This usually takes a few minutes. You can leave and open it later from “Your requests”, but come back within two days or it will expire.</p>
  </section>;
  const actions = <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={onRestart}><ImagePlus />Try different photos</Button><Button type="button" variant="ghost" disabled={deleting} onClick={() => void remove()}><Trash2 />{deleting ? "Deleting…" : "Delete model and photos"}</Button></div>;
  if (data.state === "failed" || !data.size) return <section className="space-y-4 rounded-lg border border-border bg-card p-6"><h2 className="font-display text-xl font-semibold">We could not build this one</h2><p role="alert" className="text-sm">{data.error ?? "Please try again with different photos."}</p>{actions}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</section>;

  const scale = height / data.size[2], problem = sizeProblem(data.size, scale, data.subject);
  return <div className="space-y-6">
    {model.data ? <ModelViewer mesh={model.data} label="Preview of your model" /> : <p role="status" className="flex h-72 items-center justify-center rounded-lg bg-muted text-sm text-muted-foreground sm:h-96">{model.isError ? "The preview could not be loaded." : "Loading preview…"}</p>}
    <p className="text-sm text-muted-foreground">Turn it around and check it. AI fills in anything your photos did not show, and small details such as eyes, fingers and text may differ from real life. It is made in plain colour, not photo colours.</p>
    {data.state !== "submitted" && <div className="space-y-3"><Label id="height-label">Height: {height} mm ({(height / 10).toFixed(1)} cm)</Label>
      <Slider aria-labelledby="height-label" min={data.subject === "person" ? MIN_PERSON_MM : MIN_PRINT_MM} max={MAX_PRINT_MM} step={5} value={[height]} onValueChange={([value]) => setHeight(value ?? height)} />
      <p className="text-sm">Finished size: <strong>{printedSize(data.size, scale).map(value => value.toFixed(0)).join(" × ")} mm</strong> <span className="text-muted-foreground">(width × depth × height)</span></p></div>}
    {actions}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {data.state === "submitted" ? <p role="status" className="text-sm font-semibold">You have sent this model to us. We will call or email you with a price.</p>
      : <PrintRequestForm getRequestId={async () => id} size={data.size} scale={scale} watertight={data.watertight} problem={problem} email={email} onDone={onDone} />}
  </div>;
}
