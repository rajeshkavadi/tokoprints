# Custom order: STL upload and photo-to-model

This branch holds only the new files, at the paths the Lovable project uses. It is not a runnable
copy of the store: the rest of the code lives in Lovable (base commit `9e174f3`).

## Before applying
1. A working database: finish the move in `move/README.md` first, or wake Lovable Cloud (paused for lack of credits on 30 Dec 2026).
2. Meshy account on a plan with API access, and an API key. Without the key the STL tab works
   and the photo tab says it is unavailable.

## Message for Lovable
Replace `<SHA>` with the commit to apply. Add the key only through Lovable's secure secret form.

> Add these finished, tested files exactly as they are. Do not rewrite or restyle them. Fetch each from
> `https://raw.githubusercontent.com/rajeshkavadi/tokoprints/<SHA>/<path>`:
> `src/lib/mesh.ts`, `src/lib/mesh.test.ts`, `src/lib/photo.ts`, `src/lib/meshy.server.ts`,
> `src/lib/print-requests.ts`, `src/lib/print-requests.test.ts`, `src/lib/print-requests.server.ts`,
> `src/lib/print-requests.server.test.ts`, `src/lib/print-requests.functions.ts`,
> `src/components/model-viewer.tsx`, `src/components/guided-camera.tsx`, `src/components/photo-model.tsx`,
> `src/components/stl-upload.tsx`, `src/components/print-request-form.tsx`, `src/routes/custom-order.tsx`,
> `src/routes/_authenticated/admin_.print-requests.tsx`.
>
> Then:
> 1. Create a private storage bucket `print-files` with a 30 MB file size limit.
> 2. Apply `drizzle/migrations/0037_print_requests.sql` from the same commit as the next migration, and regenerate the
>    schema, snapshot and Supabase types.
> 3. Add packages `three` and `@types/three` (dev), version 0.188.
> 4. In `src/components/site-header.tsx`, next to each "Your idea" link, add "Make your own" to `/custom-order`.
> 5. In `src/components/admin-nav.tsx`, after "Customer ideas", add
>    `{ to: "/admin/print-requests", label: "Custom models", icon: Box, exact: false }`.
> 6. Request the secret `MESHY_API_KEY` through the secure form. Never print it or expose it to the browser.
> 7. Run the type check and the full test suite. Do not make a real Meshy call and do not publish.

## Acceptance checks before publishing
- STL: upload one file in millimetres and one in inches; the admin download opens in Bambu Studio at the stated size.
- Photos: one real object and one consenting adult. Check that front/left/right are not swapped, the model stands
  upright, and the height matches. **This has not been tested: no Meshy key was available.**
- As a second customer, opening the first customer's request must fail.
- Deleting a request removes its files from `print-files`.

## Known limits
- One colour. STL has no colour. Meshy also offers a multicolour 3MF step suited to the A1 Combo's AMS (10 more credits,
  plus texture).
- No online payment for custom work: the customer asks for a price and the store replies.
- Spending limits are in `src/lib/print-requests.ts`: 2 tries per request, 3 a day per customer, 15 a day in total.
  At 20 credits each that is at most 300 credits a day.
- Submitted files stay until the customer or an admin deletes them. There is no automatic expiry.
- A finished model must be opened within three days, because Meshy then deletes it.
