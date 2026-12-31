# Google sign-in after the move

Lovable's managed Google sign-in only works with its own database, so the store needs its own Google credentials.

1. Google Cloud Console > APIs & Services > Credentials: create an OAuth client of type "Web application".
   - Authorised JavaScript origin: `https://tokoprints.net`
   - Authorised redirect URI: `https://<your-project>.supabase.co/auth/v1/callback`
2. Supabase > Authentication > Providers > Google: turn it on and paste the client ID and secret.
3. In `src/routes/login.tsx`, remove the `lovable` import and replace `googleSignIn` with:

```tsx
const googleSignIn = async () => {
  setError(null);
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin, queryParams: { prompt: "select_account" } },
  });
  if (error) setError(error.message);
};
```

Existing Google customers should keep their accounts, because Google identifies a person the same way for every app.
Check this with one real Google account in step 5.
