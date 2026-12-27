# Nodule

A quiet place for project ideas. This repository is currently at **phase 4**: authentication, project management, and a freeform canvas for text, thought notes, images, and files with local draft recovery.

## Local setup

1. Create a Supabase project.
2. In its **SQL Editor**, run [`supabase/migrations/202612270001_initial_schema.sql`](supabase/migrations/202612270001_initial_schema.sql), then [`supabase/migrations/202612270002_canvas.sql`](supabase/migrations/202612270002_canvas.sql). The first migration creates the tables, RLS policies, and private file bucket. The second keeps project recency in sync with item edits and copies text/notes when duplicating a project. If you already applied phase 1, run **only the second migration** now.
3. In **Authentication → Providers → Email**, enable email authentication. Keep email confirmation on for real use. Ensure both password sign-in and email OTP/magic link are available.
4. In **Authentication → URL Configuration**, set the Site URL to `http://localhost:5173` and add `http://localhost:5173/**` to Redirect URLs. Add your deployed URL and its `/**` pattern later.
5. Copy `.env.example` to `.env`. From the Supabase **Connect** dialog, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Use only the publishable/anon key in the browser. Never put a service role or secret key in `.env` or frontend code.
6. Run `npm install` and `npm run dev`. Open `http://localhost:5173`.

If you deploy with a static host, configure it to serve `index.html` for `/app`, `/auth`, and `/reset-password` so email links and refreshes work.

### Email limits during development

Supabase's built-in email sender currently allows **2 auth emails per hour across the whole project**. Signup confirmation, magic links, and password reset all use that allowance. Requests to the same address also have a **60-second minimum interval**. If a magic-link request says `email rate limit exceeded`, sign in with your password for now and retry later. To send more auth emails, configure [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp) in Supabase Authentication settings, then adjust the email limit under **Authentication → Rate Limits**. See [Supabase's current limits](https://supabase.com/docs/guides/auth/rate-limits).

## Phase 1 test

1. Create an account with email and password, confirm the email, then sign in. Refresh `/app`: the session should persist. Sign out: `/app` should redirect to sign in.
2. Sign in with a magic link. From the sign-in page, request a password reset, open the emailed link, set a new password, and sign in with it.
3. Create and confirm **two separate test accounts**. In PowerShell, set `NODULE_TEST_A_EMAIL`, `NODULE_TEST_A_PASSWORD`, `NODULE_TEST_B_EMAIL`, and `NODULE_TEST_B_PASSWORD` to their credentials, then run `npm run test:rls`.

```powershell
$env:NODULE_TEST_A_EMAIL = 'first@example.com'
$env:NODULE_TEST_A_PASSWORD = 'first-account-password'
$env:NODULE_TEST_B_EMAIL = 'second@example.com'
$env:NODULE_TEST_B_PASSWORD = 'second-account-password'
npm run test:rls
```

After both migrations are applied, the isolation test creates a project, item, and file as account A. It verifies that account B cannot read, change, or duplicate A's project or item, create a signed URL, download the file, or upload into A's folder. It also verifies that A can duplicate its own text item. It removes the file and soft deletes the test projects when done. They remain in account A's Trash for later inspection.

No service role key is needed for the test; it uses the same publishable key and user sessions as the app.

## Phase 2 test

No new Supabase setup is needed if the phase 1 migration is already applied. Sign in and:

1. Make two projects. Rename one from its title or the `···` menu. Refresh the page; both titles should persist and the last selected project should reopen.
2. Pin and unpin a project. Check that pinned projects appear above recent projects and each group is sorted by last edit. Search for a title, then collapse and reopen the sidebar.
3. Duplicate a project. Move the original to Trash and restore it. Confirm that both the copy and restored original remain. Once the phase 3 migration is applied, duplication also copies saved text boxes and thought notes.
4. Sign in to a second account. It should have its own project list and must not show the first account's projects. The `npm run test:rls` script provides the API-level isolation check when two test accounts are available.

Projects in Trash stay there indefinitely. Trash is a soft delete; there is no automatic purge or permanent-delete action yet.

## Phase 3 test

Apply [`supabase/migrations/202612270002_canvas.sql`](supabase/migrations/202612270002_canvas.sql) in the Supabase SQL Editor, then restart or refresh Nodule.

1. Open a project. Double-click empty space to make a text box, or use **+ Text** and **+ Thought**. Paste plain text while the canvas is focused. Type into a thought note and format a text box with bold, italic, headings, lists, and both highlight styles.
2. Drag items by their top edge; resize at the lower-right corner. Shift-click to select multiple items, then move or duplicate them together. Use the selection bar for layer order and deletion. Try Undo and Redo.
3. Use space-drag or a trackpad to pan, Ctrl/⌘-scroll or pinch to zoom, and **Fit all**. Move items far apart, then fit them back into view.
4. Edit a note and refresh immediately. The local IndexedDB draft should reappear, then sync to Supabase. Wait for **Saved**, refresh again, and confirm the edit remains. In Supabase Table Editor, check that `items` contains only your changed item rows and that the project moves to the top of Recent after an item edit.
5. Open the same item in two tabs. Edit and save it in the first tab; then edit the stale copy in the second. The second tab should show a conflict and keep its local draft until you choose **Keep mine** or **Use latest**.

Local drafts are stored per user and project in IndexedDB. If cloud sync fails, Nodule keeps the draft and shows a retry message. Full offline project browsing, voice notes, and link cards arrive in later phases.

## Phase 4 test

No new SQL, key, or package is needed. The existing private `project-files` bucket and its RLS policies handle uploads under `{user_id}/{project_id}/`.

1. Paste a screenshot into a project, drag an image and a PDF onto the canvas, then use **+ Image / File** to pick another file. Each action should make a card. Add an image caption and wait for **Saved**.
2. Refresh. Images should show their thumbnails and retain captions; file cards should download. In Supabase Storage, check that originals and image thumbnails are under your user ID and project ID. Try a large image (over 2 MB): Nodule should compress it in the browser when that makes the file smaller.
3. In browser DevTools, block network access before adding a file. The card should remain locally. Reconnect and use **Retry uploads** if needed; the upload must become **Saved** without reselecting the file. If Storage rejects an upload, the card should show the reason and a **Retry** control.
4. Duplicate an uploaded image or file item, then duplicate the whole project. Move the original project to Trash. The copy's media should still display and download from its own project folder.
5. With two test accounts, run `npm run test:rls` again. It now also checks that account B cannot copy account A's private file into B's project. The live test needs both accounts' credentials set in your shell as described above.

Large images are processed in the browser and displayed from thumbnails. The original or compressed upload remains private; the canvas obtains short-lived signed URLs only for visible images and downloads.

## Canvas tools update

Before deploying this update, run [`supabase/migrations/202612270003_canvas_tools.sql`](supabase/migrations/202612270003_canvas_tools.sql) in your existing Supabase project's SQL Editor. It allows category boxes, pen strokes, and connection arrows in the `items` table. The existing RLS policies and private Storage rules still apply. No new environment variable or package is needed. Redeploy Vercel after the SQL succeeds.

To test the update:

1. Open and refresh a project with several items spread across the canvas. The saved work should open centered. Use the right-side slider and its buttons for precise zoom; **Fit all** should still work.
2. Add a **Category**, rename it, and paste a screenshot or text while the pointer is inside it. Drag the category: its contents should move with it. Collapse and expand it, then refresh; the title, size, position, and contents should persist. Deleting a category leaves its contents on the canvas.
3. Select **Pen**, choose a width, draw a line, then use **Eraser** on it. Undo and redo both actions. Refresh after drawing to confirm it saved.
4. Shift-click two cards and choose **Connect**. Move either card; the arrow should follow. Select and delete the arrow. Duplicate a project containing categories, strokes, and arrows; the copy should keep the right connections and category contents.
5. Verify two-account isolation with `npm run test:rls` using the test account credentials described above. The new types use the same RLS-protected `items` table, and the existing test also checks private file access.

If **Cloud sync needs attention** appears after deploying these tools, check that the canvas tools migration ran in the same Supabase project used by Vercel, then click **Retry**. The app keeps unsaved item drafts and pending file sources in this browser's IndexedDB; do not clear site data while resolving a save error. The updated app shows the Supabase error text, and image cards distinguish an upload still running from a file already uploaded whose card has not saved.

If an image's Storage request returns 200 but the project remains at **Saving**, deploy the latest canvas code and refresh the same browser tab. Earlier builds could save the item row without its `storage_path`; the latest code recovers the path from the local upload record and only finishes once the database confirms it. In Supabase Table Editor, the image's `items.storage_path` should then contain `{user_id}/{project_id}/{file_name}`.

## Deleted canvas item retention

Canvas items deleted with the selection toolbar or Delete key are soft-deleted first. Once the cleanup below is set up, their Postgres rows are permanently removed after **30 days**. Original files and thumbnails are removed from the private Storage bucket when no other item uses them. A failed Storage removal stays in a retry queue. **Projects moved to Trash remain there indefinitely** and are not included in this cleanup.

Set up the scheduled cleanup in the same Supabase project that Nodule uses:

1. Run [`supabase/migrations/202612270004_item_retention.sql`](supabase/migrations/202612270004_item_retention.sql) in the SQL Editor. This creates the retention query and a private Storage cleanup queue. It does not delete anything until the function is invoked.
2. In the SQL Editor, run `select encode(gen_random_bytes(32), 'hex');` and copy the 64-character result. In **Edge Functions → Secrets**, add `NODULE_CLEANUP_TOKEN` with that value. Do not add this token or a service-role key to Vercel or any `VITE_` variable.
3. Deploy [`supabase/functions/purge-canvas-items/index.ts`](supabase/functions/purge-canvas-items/index.ts) as the `purge-canvas-items` Edge Function. The Dashboard route needs no CLI:
   - In the same Supabase project, open **Edge Functions → Deploy a new function → Via Editor**. Choose a blank function or replace the starter template.
   - Name it exactly `purge-canvas-items`. Replace all starter code with the complete contents of `index.ts`, then click **Deploy function**.
   - Open the deployed function's **Details** tab and turn off **Verify JWT with legacy secret**. The function still checks the private `NODULE_CLEANUP_TOKEN` header before doing any cleanup. The Dashboard does not use the local [`supabase/config.toml`](supabase/config.toml) setting.
   - For a safe check, use the function's **Test** button with method `POST` and no cleanup-token header. A `401 Unauthorized` response from the function confirms the code is deployed and rejects callers without the token; it does not delete anything. A valid-token test runs the cleanup immediately, so use that only after checking for expired items.

   If using the Supabase CLI instead, run `supabase functions deploy purge-canvas-items --project-ref YOUR_PROJECT_REF` from this repository. Its `config.toml` sets `verify_jwt = false` for this function.
4. Open [`supabase/setup/schedule_item_retention.sql.example`](supabase/setup/schedule_item_retention.sql.example), replace its project URL and token placeholders, then run it in the SQL Editor. It stores the URL and limited-purpose token in Supabase Vault and schedules a daily invocation at **03:00 UTC**. Keep the filled-in copy out of Git. The job processes up to 1,000 expired rows and 100 file paths each day; any backlog continues on later runs.

To test safely, create a disposable project with an image, wait for **Saved**, and delete only that image card. Record its item ID and Storage path, then in the SQL Editor set **that test row** to be 31 days old: `update public.items set deleted_at = now() - interval '31 days' where id = 'TEST_ITEM_UUID' and deleted_at is not null;`. Invoke the function once from **Edge Functions → purge-canvas-items → Test** using `POST` and the `x-nodule-cleanup-token` header, or wait for the daily job. The response should report one purged item and its file paths; the test row and its original/thumbnail should disappear. An active image and any copy sharing the same file path must remain usable. Check the function logs if `failedFiles` is nonzero.
