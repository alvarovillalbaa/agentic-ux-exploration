import type { ReactNode } from 'react';
import './style.css';

export const metadata = { title: 'Turn Lab', description: 'Try alternative ways to interact with an AI agent.' };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
