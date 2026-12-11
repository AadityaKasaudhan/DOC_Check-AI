import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocLens AI',
  description: 'Secure AI-powered document intelligence.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
