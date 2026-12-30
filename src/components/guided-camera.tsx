import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RefreshCw, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { preparePhoto } from "@/lib/photo";
import { VIEWS, type View } from "@/lib/print-requests";

const GUIDE: Record<"object" | "person", Record<View, string>> = {
  person: { front: "Face the camera, arms relaxed.", back: "Turn around so your back faces the camera.", left: "Turn so your left side faces the camera.", right: "Turn so your right side faces the camera." },
  object: { front: "Show the front, filling most of the frame.", back: "Turn the object around to show its back.", left: "Turn the object to show its left side.", right: "Turn the object to show its right side." },
};

function beep(frequency: number) {
  try {
    const audio = new AudioContext(), tone = audio.createOscillator(), volume = audio.createGain();
    tone.frequency.value = frequency;
    volume.gain.value = 0.08;
    tone.connect(volume).connect(audio.destination);
    tone.onended = () => void audio.close();
    tone.start();
    tone.stop(audio.currentTime + 0.12);
  } catch { /* The countdown is also shown on screen. */ }
}

/** Walks through each side with the live camera. The timer beeps so people can photograph their own back. */
export function GuidedCamera({ open, start, subject, onOpenChange, onPhoto }: {
  open: boolean; start: View; subject: "object" | "person"; onOpenChange: (open: boolean) => void; onPhoto: (view: View, file: File) => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [view, setView] = useState<View>(start);
  const [facing, setFacing] = useState<"user" | "environment">("environment");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => { if (open) { setView(start); setFacing(subject === "person" ? "user" : "environment"); setSeconds(null); } }, [open, start, subject]);
  useEffect(() => {
    if (!open) return;
    let stopped = false, active: MediaStream | null = null;
    setError("");
    const camera = navigator.mediaDevices?.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (!camera) { setError("This browser cannot open the camera here. Upload photos instead."); return; }
    camera.then(result => {
      if (stopped) { result.getTracks().forEach(track => track.stop()); return; }
      active = result;
      setStream(result);
    }).catch(() => { if (!stopped) setError("The camera could not be opened. Allow camera access in your browser, or upload photos instead."); });
    return () => { stopped = true; active?.getTracks().forEach(track => track.stop()); setStream(null); };
  }, [open, facing]);
  const attach = useCallback((element: HTMLVideoElement | null) => { video.current = element; if (element) element.srcObject = stream; }, [stream]);

  const take = useCallback(async () => {
    setSeconds(null);
    if (!video.current?.videoWidth) return;
    try {
      onPhoto(view, await preparePhoto(video.current));
      const next = VIEWS[VIEWS.indexOf(view) + 1];
      if (next) setView(next); else onOpenChange(false);
    } catch (err) { setError(err instanceof Error ? err.message : "The photo could not be taken"); }
  }, [onOpenChange, onPhoto, view]);
  useEffect(() => {
    if (seconds === null || !open) return;
    if (seconds === 0) { beep(1100); void take(); return; }
    beep(660);
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [open, seconds, take]);

  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-w-lg">
    <DialogHeader><DialogTitle><span className="capitalize">{view}</span> photo · {VIEWS.indexOf(view) + 1} of {VIEWS.length}</DialogTitle><DialogDescription>{GUIDE[subject][view]}</DialogDescription></DialogHeader>
    <div className="relative aspect-[3/4] max-h-[55vh] w-full overflow-hidden rounded-lg bg-black">
      {error ? <p role="alert" className="flex h-full items-center justify-center p-6 text-center text-sm text-white">{error}</p>
        : <video ref={attach} autoPlay playsInline muted className={`h-full w-full object-contain ${facing === "user" ? "-scale-x-100" : ""}`} />}
      {seconds !== null && seconds > 0 && <p aria-live="assertive" className="absolute inset-0 flex items-center justify-center text-8xl font-bold text-white drop-shadow-lg">{seconds}</p>}
    </div>
    <div className="flex flex-wrap justify-center gap-2">
      <Button type="button" disabled={!stream || seconds !== null} onClick={() => void take()}><Camera />Take photo</Button>
      <Button type="button" variant="outline" disabled={!stream && seconds === null} onClick={() => setSeconds(seconds === null ? 5 : null)}><Timer />{seconds === null ? "5-second timer" : "Stop timer"}</Button>
      <Button type="button" variant="outline" size="icon" aria-label="Switch camera" disabled={seconds !== null} onClick={() => setFacing(facing === "user" ? "environment" : "user")}><RefreshCw /></Button>
    </div>
  </DialogContent></Dialog>;
}
