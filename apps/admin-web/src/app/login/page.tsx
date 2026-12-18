'use client';

import { Barlow_Condensed } from 'next/font/google';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { LoginScreen } from '@trust-drive/web-kit/login-screen';

// The pass title uses the narrow lettering of road and number-plate signs.
const sign = Barlow_Condensed({ subsets: ['latin'], weight: ['600', '700'], display: 'swap' });

const C = { yard: '#0E3B22', brand: '#17832C', pass: '#F7F9F7', ink: '#0F1F16', tag: '#F2C230' };

/** The time, ticking, in India time. Only in the browser, so the page never shows a wrong time. */
function ValidToday() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const time = now?.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' });
  return (
    <div className="flex justify-end px-6 pb-5 pt-4" style={{ color: C.yard }}>
      <p className={`${sign.className} text-2xl font-semibold tabular-nums leading-tight`}>{time ?? '\u00a0'}</p>
    </div>
  );
}

/** Staff sign-in, drawn as a staff pass on a lanyard. The form inside is the shared one, unchanged. */
export default function LoginPage() {
  const partners = process.env.NEXT_PUBLIC_PARTNERS_URL;
  return (
    <div className="relative pb-20">
      {/* The yard, behind everything up to the window's edges: the photo, faint, and painted bay lines along the ground. */}
      <div aria-hidden className="fixed inset-0 z-0" style={{ backgroundColor: C.yard }}>
        <Image src="/images/login/hero.jpg" alt="" fill priority sizes="100vw" className="object-cover opacity-25 mix-blend-luminosity" />
        <div className="absolute inset-0" style={{ background: `radial-gradient(ellipse at 50% 35%, transparent 0%, ${C.yard} 72%)` }} />
        <div
          className="absolute inset-x-0 bottom-0 h-32 opacity-30"
          style={{ backgroundImage: 'repeating-linear-gradient(115deg, transparent 0 90px, rgba(255,255,255,0.9) 90px 96px)', maskImage: 'linear-gradient(to bottom, transparent, black 70%)', WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 70%)' }}
        />
      </div>

      <div className="relative z-10 mx-auto flex max-w-md flex-col items-center">
        {/* Lanyard */}
        <svg aria-hidden viewBox="0 0 120 90" className="-mt-4 h-20 w-28 sm:h-24 sm:w-32" preserveAspectRatio="none">
          <path d="M8 0 L56 84" stroke={C.brand} strokeWidth="9" strokeLinecap="round" />
          <path d="M112 0 L64 84" stroke="#12692a" strokeWidth="9" strokeLinecap="round" />
          <rect x="50" y="74" width="20" height="16" rx="3" fill="#c9d1cc" />
        </svg>

        <div className="staff-pass w-full rounded-[28px] shadow-[0_40px_80px_-30px_rgba(0,0,0,0.7)]" style={{ backgroundColor: C.pass }}>
          {/* Header band, with the slot the clip goes through */}
          <div className="relative rounded-t-[28px] border-b-4 px-6 pb-5 pt-7" style={{ backgroundColor: C.yard, borderColor: C.brand }}>
            <span aria-hidden className="absolute left-1/2 top-3 h-2.5 w-16 -translate-x-1/2 rounded-full bg-black/40 ring-1 ring-white/10" />
            <div className="flex items-center justify-between gap-4">
              <Image src="/images/login/logo-light.png" alt="Trust Drive" width={550} height={171} priority className="h-11 w-auto" />
              <span className={`${sign.className} rounded-md px-2.5 py-0.5 text-lg font-bold`} style={{ backgroundColor: C.tag, color: C.ink }}>
                Staff
              </span>
            </div>
            <p className={`${sign.className} mt-4 text-4xl font-bold leading-none text-white`}>Staff pass</p>
          </div>

          {/* The shared sign-in form */}
          <div className="px-4 pb-2 pt-5 sm:px-6" style={{ color: C.ink }}>
            <div className="w-full">
              <LoginScreen home="/" />
            </div>
          </div>

          {/* Perforation, then the "valid today" stub */}
          <div aria-hidden className="relative mx-6 mt-4 border-t-2 border-dashed" style={{ borderColor: '#d5ddd7' }}>
            <span className="absolute -left-9 -top-3 h-6 w-6 rounded-full" style={{ backgroundColor: C.yard }} />
            <span className="absolute -right-9 -top-3 h-6 w-6 rounded-full" style={{ backgroundColor: C.yard }} />
          </div>
          <ValidToday />
        </div>

        <p className="mt-8 max-w-sm text-center text-sm text-white/75">
          For inspectors and staff.{' '}
          {partners ? (
            <>
              Dealers sign in on{' '}
              <a href={partners} className="font-semibold text-white underline decoration-white/40 underline-offset-4 hover:decoration-white focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                Trust Partners
              </a>
              .
            </>
          ) : (
            'Dealers sign in on Trust Partners.'
          )}
        </p>
      </div>

      {/* One moment of motion: the pass drops in on its lanyard and settles. Nothing moves for people who ask for less motion. */}
      <style>{`
        @keyframes pass-drop {
          0% { transform: translateY(-40px) rotate(-4deg); opacity: 0; }
          55% { transform: translateY(6px) rotate(2deg); opacity: 1; }
          75% { transform: translateY(-2px) rotate(-1deg); }
          100% { transform: translateY(0) rotate(0); }
        }
        .staff-pass { transform-origin: 50% -60px; animation: pass-drop 900ms cubic-bezier(.2,.8,.2,1) both; }
        @media (prefers-reduced-motion: reduce) { .staff-pass { animation: none; } }
      `}</style>
    </div>
  );
}
