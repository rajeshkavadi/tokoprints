import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { FileUp, TriangleAlert } from "lucide-react";
import { ModelViewer } from "@/components/model-viewer";
import { PrintRequestForm } from "@/components/print-request-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { isWatertight, meshBounds, parseStl, type Size } from "@/lib/mesh";
import { PRINT_BUCKET, printedSize, sizeProblem, STL_LIMIT, UNITS, type Unit } from "@/lib/print-requests";
import { startPrintRequest } from "@/lib/print-requests.functions";

type Model = { file: File; mesh: Float32Array; size: Size; watertight: boolean | null };

export function StlUpload({ email, onDone }: { email: string; onDone: () => void }) {
  const startFn = useServerFn(startPrintRequest);
  const input = useRef<HTMLInputElement>(null);
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const [model, setModel] = useState<Model | null>(null);
  const [unit, setUnit] = useState<Unit>("mm");
  const [percent, setPercent] = useState("100");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  const choose = async (file?: File) => {
    if (!file) return;
    setError("");
    if (!/\.stl$/i.test(file.name)) { setError("Choose a file that ends in .stl"); return; }
    if (file.size > STL_LIMIT) { setError("Choose a file smaller than 25 MB. Most design apps can export with less detail."); return; }
    setReading(true);
    try {
      const mesh = parseStl(await file.arrayBuffer());
      setModel({ file, mesh, size: meshBounds(mesh).size, watertight: isWatertight(mesh) });
      setPercent("100");
    } catch (err) { setModel(null); setError(err instanceof Error ? err.message : "This file could not be read"); }
    finally { setReading(false); if (input.current) input.current.value = ""; }
  };

  // The file is sent only with the request, and only once if sending has to be retried.
  const getRequestId = async () => {
    if (!model) throw new Error("Choose a file first");
    if (uploaded.current?.file === model.file) return uploaded.current.id;
    const { id, uploads } = await startFn({ data: { kind: "stl" } });
    const target = uploads[0]!;
    const { error: failed } = await supabase.storage.from(PRINT_BUCKET).uploadToSignedUrl(target.path, target.token, model.file, { contentType: "model/stl" });
    if (failed) throw new Error("Your file could not be uploaded. Check your connection and try again.");
    uploaded.current = { file: model.file, id };
    return id;
  };

  const scale = UNITS[unit] * (Number(percent) / 100);
  const problem = model ? scale > 0 && Number.isFinite(scale) ? sizeProblem(model.size, scale) : "Enter a size above 0%" : null;
  return <div className="space-y-6">
    <input ref={input} type="file" accept=".stl,model/stl" className="sr-only" aria-label="Choose an STL file" tabIndex={-1} onChange={event => void choose(event.target.files?.[0])} />
    <div className="flex min-h-36 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-input bg-muted/30 p-5 text-center" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void choose(event.dataTransfer.files[0]); }}>
      {model ? <p className="max-w-full truncate text-sm font-semibold">{model.file.name}</p> : <FileUp className="h-8 w-8 text-muted-foreground" />}
      <Button type="button" variant="outline" disabled={reading} onClick={() => input.current?.click()}><FileUp />{reading ? "Reading your file…" : model ? "Choose another file" : "Choose STL file"}</Button>
      <p className="text-xs text-muted-foreground">STL · Up to 25 MB · Drop a file here</p>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {model && <>
      <ModelViewer mesh={model.mesh} label={`Preview of ${model.file.name}`} />
      <div className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2"><Label htmlFor="stl-unit">Unit used in your design</Label>
          <select id="stl-unit" value={unit} onChange={event => setUnit(event.target.value as Unit)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <option value="mm">Millimetres (most common)</option><option value="cm">Centimetres</option><option value="inch">Inches</option>
          </select></div>
        <div className="space-y-2"><Label htmlFor="stl-percent">Size (% of your design)</Label><Input id="stl-percent" type="number" inputMode="decimal" min={1} max={10000} value={percent} onChange={event => setPercent(event.target.value)} /></div>
      </div>
      <p className="text-sm" aria-live="polite">Finished size: <strong>{printedSize(model.size, scale || 0).map(value => value.toFixed(1)).join(" × ")} mm</strong> <span className="text-muted-foreground">(width × depth × height). STL files do not store a unit, so please check this.</span></p>
      {model.watertight === false && <p className="flex gap-2 rounded-lg bg-muted p-3 text-sm"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />This design has gaps or overlapping surfaces. You can still send it; we will tell you if it needs fixing.</p>}
      <PrintRequestForm getRequestId={getRequestId} size={model.size} scale={scale} watertight={model.watertight} problem={problem} email={email} onDone={onDone} />
    </>}
  </div>;
}
