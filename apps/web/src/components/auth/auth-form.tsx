'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authApi } from '@/lib/api';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    authApi.me().then(() => {
      if (active) router.replace('/dashboard');
    }).catch(() => {});
    return () => { active = false; };
  }, [router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (mode === 'register') {
      if (!name.trim()) return setError('Enter your full name.');
      if (password.length < 8) return setError('Use a password of at least 8 characters.');
      if (password !== confirmPassword) return setError('Passwords do not match.');
    }
    setLoading(true);
    try {
      if (mode === 'register') await authApi.register({ name: name.trim(), email: email.trim(), password });
      else await authApi.login({ email: email.trim(), password });
      router.replace('/dashboard');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  const registering = mode === 'register';
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 text-slate-50">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-7 shadow-2xl sm:p-9">
        <Link href="/" className="text-sm font-bold uppercase tracking-[0.22em] text-cyan-300">DocLens AI</Link>
        <h1 className="mt-7 text-3xl font-semibold">{registering ? 'Create your account' : 'Welcome back'}</h1>
        <p className="mt-2 text-slate-400">{registering ? 'Start your secure workspace.' : 'Sign in to your document workspace.'}</p>
        <form onSubmit={submit} className="mt-8 space-y-5">
          {registering && <label className="block text-sm">Full name<input required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-cyan-400" /></label>}
          <label className="block text-sm">Email address<input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-cyan-400" /></label>
          <label className="block text-sm">Password<input required type="password" minLength={registering ? 8 : undefined} autoComplete={registering ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-cyan-400" /></label>
          {registering && <label className="block text-sm">Confirm password<input required type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-cyan-400" /></label>}
          {error && <p role="alert" className="rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
          <button disabled={loading} className="w-full rounded-lg bg-cyan-400 px-4 py-3 font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-60">{loading ? 'Please wait…' : registering ? 'Create account' : 'Sign in'}</button>
        </form>
        <p className="mt-7 text-center text-sm text-slate-400">{registering ? 'Already have an account?' : 'New to DocLens AI?'} <Link className="font-medium text-cyan-300 hover:underline" href={registering ? '/login' : '/register'}>{registering ? 'Sign in' : 'Create an account'}</Link></p>
      </div>
    </main>
  );
}
