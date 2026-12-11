import Link from 'next/link';

export default function Home() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-16 text-slate-50">
      <div className="w-full max-w-3xl text-center">
        <p className="mb-5 text-sm font-semibold uppercase tracking-[0.28em] text-cyan-300">DocLens AI</p>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">Upload. Ask. Understand. Verify.</h1>
        <p className="mx-auto mt-7 max-w-xl text-lg leading-8 text-slate-300">
          Secure AI-powered document intelligence.
        </p>
        <div className="mt-9 flex flex-wrap justify-center gap-4">
          <Link href="/register" className="rounded-lg bg-cyan-400 px-6 py-3 font-semibold text-slate-950 hover:bg-cyan-300">Get started</Link>
          <Link href="/login" className="rounded-lg border border-slate-600 px-6 py-3 font-semibold hover:border-cyan-300">Sign in</Link>
        </div>
      </div>
    </main>
  );
}
