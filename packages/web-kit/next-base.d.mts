import type { NextConfig } from 'next';
export function siteConfig(dir: string, own?: { env?: Record<string, string>; noStore?: string[]; redirects?: { source: string; destination: string; permanent: boolean }[] }): NextConfig;
