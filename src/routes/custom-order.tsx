import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { PhotoModel } from "@/components/photo-model";
import { StlUpload } from "@/components/stl-upload";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import { getPhotoModelsEnabled, listMyPrintRequests } from "@/lib/print-requests.functions";

export const Route = createFileRoute("/custom-order")({
  head: () => ({ meta: [
    { title: "Make Your Own — TokoPrints" },
    { name: "description", content: "Send your own STL design, or turn photos of a person or object into a model we can make for you." },
    { property: "og:title", content: "Make Your Own — TokoPrints" },
    { property: "og:description", content: "Your design file or your photos, made into something real." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: CustomOrderPage,
});

function CustomOrderPage() {
  const { user, loading } = useAuth();
  const queryClient = useQueryClient();
  const photoModels = useQuery({ queryKey: ["photo-models-enabled"], queryFn: () => getPhotoModelsEnabled(), staleTime: 300000 });
  const mine = useQuery({ queryKey: ["my-print-requests"], queryFn: () => listMyPrintRequests(), enabled: Boolean(user), staleTime: 30000 });
  const [tab, setTab] = useState("file");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const finish = () => { setDone(true); setRequestId(null); void queryClient.invalidateQueries({ queryKey: ["my-print-requests"] }); window.scrollTo({ top: 0 }); };
  return <div className="container-page py-10 sm:py-14"><div className="max-w-3xl">
    <p className="text-sm font-semibold uppercase text-sale">Made for you</p>
    <h1 className="mt-2 font-display text-3xl font-semibold sm:text-4xl">Make your own</h1>
    <p className="mt-3 max-w-xl text-base text-muted-foreground">Send us a finished STL design, or photograph a person or object from every side and we’ll turn it into a model. Only have a rough idea? <Link to="/your-idea" className="font-semibold text-primary hover:underline">Tell us about it</Link>.</p>
    {done ? <section className="mt-10 border-t border-border py-8" role="status">
      <CheckCircle2 className="h-10 w-10 text-primary" /><h2 className="mt-4 font-display text-2xl font-semibold">We have your request</h2>
      <p className="mt-2 text-muted-foreground">We’ll check the model and contact you with a price. Nothing has been charged.</p>
      <Button variant="outline" className="mt-6" onClick={() => setDone(false)}>Make another</Button>
    </section> : loading ? <p role="status" className="mt-8 text-sm text-muted-foreground">Loading…</p>
      : !user ? <section className="mt-8 rounded-lg border border-border bg-card p-6"><p className="text-sm">Sign in first, so your files and photos stay private to your account.</p><Button asChild size="lg" className="mt-4"><Link to="/login" search={{ redirect: "/custom-order" }}>Sign in to start</Link></Button></section>
      : <Tabs value={tab} onValueChange={setTab} className="mt-8">
        <TabsList><TabsTrigger value="file">I have an STL file</TabsTrigger><TabsTrigger value="photos">Start from photos</TabsTrigger></TabsList>
        <TabsContent value="file" className="mt-6"><StlUpload email={user.email ?? ""} onDone={finish} /></TabsContent>
        <TabsContent value="photos" className="mt-6">{photoModels.data?.enabled ? <PhotoModel email={user.email ?? ""} requestId={requestId} onRequest={setRequestId} onDone={finish} />
          : <p className="py-6 text-sm text-muted-foreground">{photoModels.isPending ? "Loading…" : "Making models from photos is not available right now. You can still send an STL file or tell us about your idea."}</p>}</TabsContent>
      </Tabs>}
    {user && mine.data && mine.data.length > 0 && <section className="mt-12 border-t border-border pt-6"><h2 className="font-display text-xl font-semibold">Your requests</h2>
      <ul className="mt-3 divide-y divide-border">{mine.data.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
        <span>{row.kind === "stl" ? "STL file" : row.subject === "person" ? "Model of a person" : "Model of an object"} · {new Date(row.created_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })} · <span className="text-muted-foreground">{statusText(row.state, row.review_status)}</span></span>
        {row.kind === "photos" && <Button size="sm" variant="outline" onClick={() => { setDone(false); setTab("photos"); setRequestId(row.id); }}>Open</Button>}
      </li>)}</ul></section>}
  </div></div>;
}

function statusText(state: string, review: string) {
  if (state === "generating") return "Being built";
  if (state === "ready") return "Ready to check";
  if (state === "failed") return "Could not be built";
  return review === "contacted" ? "We’ve contacted you" : review === "declined" ? "Cannot be made" : "Sent, waiting for a price";
}
