import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import '../components/components.css';

export interface ButtonLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  variant: 'primary' | 'secondary' | 'ghost';
  size?: 'md' | 'lg';
  /** In-app route (client-side navigation). */
  to?: string;
  /** Plain URL, such as a download. */
  href?: string;
  children: ReactNode;
}

/** A link that looks like the kit's Button (the kit has no link variant). */
export function ButtonLink({ variant, size = 'md', to, href, className, children, ...rest }: ButtonLinkProps) {
  const props = {
    ...rest,
    className: ['mn-button', className].filter(Boolean).join(' '),
    'data-variant': variant,
    'data-size': size,
  };
  return to !== undefined ? (
    <Link {...props} to={to}>
      {children}
    </Link>
  ) : (
    <a {...props} href={href}>
      {children}
    </a>
  );
}
