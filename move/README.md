# Moving the store's database to your own Supabase

The website stays on Lovable. Only the database, customer accounts and uploaded files move.

**Never put `export.backup`, the `storage` folder or `settings.env` on GitHub.** They hold customer data, password hashes
and keys. This folder's `.gitignore` blocks them, and this repository is public.

## The one step that cannot be undone
Lovable documents connecting your own Supabase for projects that have **no** built-in database. So the old database must be
removed before the new one can be connected, and removing it permanently deletes orders, accounts, files and backups.
Do not reach step 6 until steps 1-5 are finished.

Do not start again in a new Lovable project instead: on the Free plan `tokoprints.net` cannot be connected to it.

## 1. Before anything else
- [ ] In Lovable, connect the project to GitHub (it creates its own repository; choose private). This is your copy of the code.
- [ ] Create a free project at supabase.com. Pick a region close to your customers (Mumbai) and save the database password.
- [ ] Collect these again from their own dashboards, because Lovable does not show saved values:
      PayU merchant key and salt; Delhivery API token, mode, pickup location name and default weight.
- [ ] Install Node 20+ and the PostgreSQL 17 command-line tools (`pg_restore`, `psql`).
- [ ] Copy `settings.example` to `settings.env` and fill it in.

## 2. Practice export (from 1 January, 05:30 IST)
- [ ] Lovable > More > Database > Wake up. The store is live again from this moment and can take orders.
- [ ] More > Database > Manage > Settings > Export data. Save the file here as `export.backup`.
- [ ] More > Storage: download every bucket into `storage/<bucket name>/…`, keeping file and folder names exactly:
      `product-photos`, `idea-pictures`, `order-chat-photos`, `order-chat-videos`, and `print-files` if custom orders
      are installed.

## 3. Load the new database
```bash
node --env-file=settings.env move.mjs inspect export.backup
```
```bash
node --env-file=settings.env move.mjs restore export.backup
```
```bash
node --env-file=settings.env move.mjs verify export.backup
```
```bash
node --env-file=settings.env move.mjs files export.backup storage --upload
```
`restore` refuses a project that already has data, and applies everything or nothing. Do not use a plain `pg_restore`:
in rehearsal it left the server-only "mark order as paid" function open to any visitor.

## 4. Set up sign-in in Supabase
- [ ] Authentication > URL configuration: site URL `https://tokoprints.net`; also allow the Lovable preview address.
- [ ] Authentication > SMTP: add an email service. Supabase's own sender only reaches your team, two messages an hour, so
      password resets and new-account emails to customers fail without this.
- [ ] Google sign-in: follow `google-sign-in.md`.

## 5. Safety tests
- [ ] In a **throwaway** Lovable project, enable the database, remove it, then check that More > Supabase lets you connect
      your own. If it does not, stop: the store would need different hosting instead.
- [ ] Run the store's code against the new database outside Lovable. Check products and photos, email sign-in, one old order,
      the admin pages, and that one customer cannot see another's order.

## 6. Switch day
- [ ] Pick a quiet hour. Make a **new** export (one is allowed every 24 hours), then pause the old database at once so no
      order is lost in between. Download any new files.
- [ ] Create a fresh Supabase project (or reset the practice one) and repeat steps 3 and 4 with the new export.
- [ ] Keep two copies of the export and files in different places.
- [ ] Only now: Lovable > More > Database > Manage > Settings > Remove database.
- [ ] More > Supabase: connect the new project. Enter the PayU and Delhivery values through Lovable's secure form.
- [ ] Apply the Google sign-in change, publish, and place one cash-on-delivery test order. Then test one real PayU payment.

If step 6 fails after removal, the store stays offline until it is fixed, but the data is safe in Supabase and the exports.

## Afterwards
- Free plan: 500 MB database, 1 GB files, 50 MB per file, and a pause after a week without activity.
- Do not rely on automatic backups on the free plan. Export the database every week with `pg_dump`.
- Everyone has to sign in again once. Passwords stay the same.
- The custom-order feature (`docs/custom-order-handoff.md`) can be installed before or after the move, but not during it.
  If it is installed first, its table and files move with everything else, and `MESHY_API_KEY` must be entered again.

## What has been tested
A complete rehearsal between two simulated Supabase databases: rows, structure and permissions were identical afterwards,
the sign-up trigger and file rules survived, a failed restore left nothing behind, and file upload could be repeated safely
against a stand-in server. **Not tested:** your real export, a real Supabase project, or Lovable's remove-and-connect step.
