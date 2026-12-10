import type { ComponentProps } from 'react';

// Adapted from the shadcn/ui Button primitive for the lab's three variants.
export function Button({ variant = 'primary', className, type = 'button', ...props }: ComponentProps<'button'> & { variant?: 'primary' | 'outline' | 'ghost' }) {
  return <button data-slot="button" type={type} className={`button button-${variant}${className ? ` ${className}` : ''}`} {...props} />;
}
