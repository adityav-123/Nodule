# Nodule

A quiet place for project ideas. This repository is currently at **phase 2**: Supabase authentication and access control, plus project management. The canvas arrives in phase 3.

## Local setup

1. Create a Supabase project.
2. In its **SQL Editor**, run [`supabase/migrations/202612270001_initial_schema.sql`](supabase/migrations/202612270001_initial_schema.sql). It creates `projects`, `items`, indexes, RLS policies, and the private `project-files` bucket. Use a fresh project or review existing policies first.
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

The isolation test creates a project, item, and file as account A. It verifies that account B cannot read or change the project or item, create a signed URL, download the file, or upload into A's folder. It removes the file and soft deletes the test project when done. The test project remains in account A's Trash for later inspection.

No service role key is needed for the test; it uses the same publishable key and user sessions as the app.

## Phase 2 test

No new Supabase setup is needed if the phase 1 migration is already applied. Sign in and:

1. Make two projects. Rename one from its title or the `···` menu. Refresh the page; both titles should persist and the last selected project should reopen.
2. Pin and unpin a project. Check that pinned projects appear above recent projects and each group is sorted by last edit. Search for a title, then collapse and reopen the sidebar.
3. Duplicate a project. Move the original to Trash and restore it. Confirm that both the copy and restored original remain. At this phase, projects have no canvas items yet, so duplication copies the project shell. Item duplication will be added with the canvas and uploads.
4. Sign in to a second account. It should have its own project list and must not show the first account's projects. The `npm run test:rls` script provides the API-level isolation check when two test accounts are available.
