'use client';
import { useEffect, useState } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

declare global { interface Window { goodcompanyAuth?: SupabaseClient; } }
let client: SupabaseClient | undefined;
export default function AdminAuth() {
  const [status, setStatus] = useState('Checking administrator sign-in…');
  const [signedIn, setSignedIn] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) { setStatus('Administrator authentication requires the public Supabase project configuration.'); return; }
    client ??= window.goodcompanyAuth || createClient(url, key, { auth: { persistSession: true, storage: window.sessionStorage, autoRefreshToken: true } });
    window.goodcompanyAuth = client;
    let lastUserId: string | undefined;
    const apply = (userId: string | undefined) => {
      const value = Boolean(userId);
      if (lastUserId && lastUserId !== userId) window.dispatchEvent(new Event('goodcompany:admin-signed-out'));
      lastUserId = userId;
      setSignedIn(value); setStatus(value ? 'Signed in securely' : 'Sign in to your companion piece dashboard.');
      if (value) window.dispatchEvent(new Event('goodcompany:admin-ready'));
    };
    void client.auth.getSession().then(({ data }) => apply(data.session?.user.id));
    const { data } = client.auth.onAuthStateChange((event, session) => {
      apply(session?.user.id); if (event === 'SIGNED_OUT') window.dispatchEvent(new Event('goodcompany:admin-signed-out'));
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return <section aria-label="Administrator sign-in" className={`admin-auth${signedIn ? ' is-signed-in' : ''}`}>
    <p role="status">{status}</p>{!signedIn ? <form onSubmit={async event => {
      event.preventDefault(); if (!client || busy) return;
      const form = event.currentTarget; const values = new FormData(form); setBusy(true);
      try {
        const { error } = await client.auth.signInWithPassword({ email: String(values.get('email')), password: String(values.get('password')) });
        form.reset(); if (error) setStatus('Sign-in failed. Check your account credentials and try again.');
      } catch { setStatus('Sign-in temporarily unavailable.'); }
      finally { setBusy(false); }
    }}>
      <label>Email <input name="email" type="email" autoComplete="username" required /></label>{' '}
      <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>{' '}
      <button disabled={busy} type="submit">Sign in</button>
    </form> : <button onClick={() => { void client?.auth.signOut(); }}>Sign out</button>}
  </section>;
}