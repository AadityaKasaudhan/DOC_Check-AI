'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiClientError, authApi } from '@/lib/api';
import type { PublicUser } from '@/types/auth';

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    authApi.me().then(({ user: current }) => {
      if (active) { setUser(current); setLoading(false); }
    }).catch((caught) => {
      if (!active) return;
      if (caught instanceof ApiClientError && caught.status === 401) router.replace('/login');
      else { setError('Unable to load your profile. Please refresh and try again.'); setLoading(false); }
    });
    return () => { active = false; };
  }, [router]);

  async function logout() {
    setError('');
    try {
      await authApi.logout();
      setUser(null);
      router.replace('/login');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to log out.');
    }
  }

  if (loading) return <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-200">Loading your workspace…</main>;
  if (!user) return <main role="alert" className="flex min-h-screen items-center justify-center bg-slate-950 px-5 text-center text-red-200">{error}</main>;

  return (
    <main className="min-h-screen bg-slate-950 px-5 py-8 text-slate-50 sm:px-10">
      <div className="mx-auto max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-6">
          <span className="text-lg font-bold tracking-wide text-cyan-300">DocLens AI</span>
          <button onClick={logout} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-cyan-400">Log out</button>
        </header>
        <section className="py-10"><h1 className="text-3xl font-semibold">Welcome, {user.name}</h1><p className="mt-2 text-slate-400">Your secure document workspace is ready.</p></section>
        {error && <p role="alert" className="mb-5 text-red-300">{error}</p>}
        <div className="grid gap-6 md:grid-cols-2">
          <section className="rounded-xl border border-slate-800 bg-slate-900 p-6"><h2 className="text-xl font-semibold">Your profile</h2><p className="mt-5 text-sm text-slate-400">Name</p><p>{user.name}</p><p className="mt-4 text-sm text-slate-400">Email</p><p>{user.email}</p></section>
          <section className="rounded-xl border border-slate-800 bg-slate-900 p-6"><h2 className="text-xl font-semibold">Document library</h2><p className="mt-5 text-slate-400">Document uploads are coming in a future phase.</p></section>
          <section className="rounded-xl border border-slate-800 bg-slate-900 p-6 md:col-span-2"><h2 className="text-xl font-semibold">Ask your documents</h2><p className="mt-5 text-slate-400">Citation-driven chat is coming in a future phase.</p></section>
        </div>
      </div>
    </main>
  );
}
