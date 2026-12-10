import type { ComponentProps } from 'react';

// Adapted from Vercel AI Elements Message. This lab inserts its editable blocks as children.
export function Message({ from, className, ...props }: ComponentProps<'article'> & { from: 'user' | 'assistant' }) {
  return <article data-slot="message" data-role={from} className={`message${className ? ` ${className}` : ''}`} {...props} />;
}

export function MessageContent(props: ComponentProps<'div'>) {
  return <div data-slot="message-content" className="message-content" {...props} />;
}
