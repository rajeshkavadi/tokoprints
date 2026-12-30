import { useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Size } from "@/lib/mesh";
import { ideaSchema } from "@/lib/ideas";
import { submitPrintRequest } from "@/lib/print-requests.functions";

/** Contact details and final send, shared by uploaded files and models made from photos. */
export function PrintRequestForm({ getRequestId, size, scale, watertight, problem, email, onDone }: {
  getRequestId: () => Promise<string>; size: Size; scale: number; watertight: boolean | null; problem: string | null; email: string; onDone: () => void;
}) {
  const submitFn = useServerFn(submitPrintRequest);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || problem) return;
    const contact = ideaSchema.omit({ id: true }).safeParse(Object.fromEntries(new FormData(event.currentTarget).entries()));
    if (!contact.success) { setError(contact.error.issues[0]?.message ?? "Check your details"); return; }
    setSaving(true);
    setError("");
    try { await submitFn({ data: { ...contact.data, id: await getRequestId(), size, scale, watertight } }); onDone(); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not send your request. Please try again."); }
    finally { setSaving(false); }
  };
  return <form onSubmit={submit} className="space-y-6 border-t border-border pt-6">
    <h2 className="font-display text-xl font-semibold">Where should we reply?</h2>
    <div className="grid gap-6 sm:grid-cols-2">
      <div className="space-y-2"><Label htmlFor="print-name">Your name *</Label><Input id="print-name" name="full_name" required maxLength={100} autoComplete="name" /></div>
      <div className="space-y-2"><Label htmlFor="print-phone">Phone number *</Label><Input id="print-phone" name="phone" type="tel" required maxLength={20} autoComplete="tel" /></div>
      <div className="space-y-2 sm:col-span-2"><Label htmlFor="print-email">Email address *</Label><Input id="print-email" name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={email} /></div>
      <div className="space-y-2 sm:col-span-2"><Label htmlFor="print-notes">Colour, quantity and anything else</Label><Textarea id="print-notes" name="description" rows={3} maxLength={2000} placeholder="For example: 2 pieces in matte white, needed by the 15th" /></div>
    </div>
    <p className="text-xs text-muted-foreground">This is a request for a price, not an order. We check that it can be made well, then call or email you with the price before anything is charged.</p>
    {(problem || error) && <p role="alert" className="text-sm text-destructive">{problem || error}</p>}
    <Button type="submit" size="lg" disabled={saving || Boolean(problem)}><Send />{saving ? "Sending…" : "Ask for a price"}</Button>
  </form>;
}
