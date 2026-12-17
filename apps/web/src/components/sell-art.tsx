import type { ReactNode } from 'react';

/** Small drawings for the Sell pages. Decorative: every one sits beside its name. */
const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const BODIES: Record<string, { body: string; glass: string; wheels: [number, number] }> = {
  hatchback: { body: 'M6 40V31q1-6 12-8l12-2Q42 9 54 8h27q10 1 18 14l8 3q5 2 5 8v7Z', glass: 'M36 21Q46 12 55 12h8v9ZM67 12h13q8 1 13 9H67Z', wheels: [29, 92] },
  sedan: { body: 'M3 40V33q1-6 13-8l15-2Q43 12 55 11h16q11 1 22 12l17 2q7 2 7 8v7Z', glass: 'M38 23Q47 15 56 15h6v8ZM66 15h5q8 1 16 8H66Z', wheels: [28, 93] },
  suv: { body: 'M5 39V26q1-4 8-5l19-2L45 6h53q8 1 11 13l3 5v15Z', glass: 'M39 19l9-9h12v9ZM64 10h14v9H64ZM82 10h14q5 1 7 9H82Z', wheels: [30, 91] },
  muv: { body: 'M4 39V29q1-5 8-7l12-3L42 6h58q9 1 11 14l2 6v13Z', glass: 'M31 19l14-9h13v9ZM62 10h15v9H62ZM81 10h18q5 1 7 9H81Z', wheels: [28, 92] },
  van: { body: 'M7 39V25q1-4 6-7L25 5h80q6 0 7 6v28Z', glass: 'M19 19l9-10h14v10ZM46 9h18v10H46ZM68 9h20v10H68ZM92 9h14v10H92Z', wheels: [28, 92] },
  pickup: { body: 'M4 39V27q1-4 8-5l14-2L38 7h27q4 1 6 13h43v19Z', glass: 'M33 20l8-9h10v9ZM54 11h9q3 1 4 9H54Z', wheels: [27, 93] },
  coupe: { body: 'M3 40v-6q1-6 14-9l16-3Q47 13 60 12q18 0 36 12l15 2q6 2 6 8v6Z', glass: 'M42 22Q51 16 60 16h3v6ZM67 16q10 1 18 6H67Z', wheels: [28, 93] },
  convertible: { body: 'M3 40v-6q1-6 14-9l18-2h62l14 3q6 2 6 8v6Z', glass: 'M42 22l12-10 3 1-7 9Z', wheels: [28, 93] },
};

export function CarDrawing({ body, className }: { body: string | null; className?: string }) {
  const b = BODIES[body ?? ''] ?? BODIES.hatchback!;
  return (
    <svg viewBox="0 0 120 52" className={className} aria-hidden>
      <path d={b.body} className="fill-sell-100 stroke-sell-600" strokeWidth="1.5" strokeLinejoin="round" />
      <path d={b.glass} className="fill-white stroke-sell-600" strokeWidth="1.1" strokeLinejoin="round" />
      {b.wheels.map((x) => (
        <g key={x}>
          <circle cx={x} cy="40" r="9.5" className="fill-sell-600" />
          <circle cx={x} cy="40" r="4.5" className="fill-sell-100" />
        </g>
      ))}
    </svg>
  );
}

const FUEL_TINT: Record<string, string> = { petrol: 'fill-sell-400', diesel: 'fill-amber-400', cng: 'fill-emerald-600', electric: 'fill-sky-600', hybrid: 'fill-lime-600' };

export function FuelDrawing({ fuel }: { fuel: string }) {
  return (
    <svg viewBox="0 0 48 40" className="h-11 w-14 text-sell-900" aria-hidden>
      <rect x="9" y="4" width="20" height="31" rx="3" className={FUEL_TINT[fuel]} />
      <g {...line}>
        <rect x="9" y="4" width="20" height="31" rx="3" />
        <path d="M6 35h26M29 18h4q3 0 3 3v7q0 3 3 3t3-3V15l-6-6" />
        <rect x="13" y="8" width="12" height="7" rx="1" fill="#fff" />
      </g>
      {fuel === 'electric' ? (
        <path d="M20 18l-5 8h4l-1 6 5-8h-4Z" fill="#fff" />
      ) : (
        <text x="19" y="29" textAnchor="middle" fontSize="10" fontWeight="700" fill="#fff">
          {fuel[0]!.toUpperCase()}
        </text>
      )}
    </svg>
  );
}

export function GearDrawing({ kind }: { kind: string }) {
  return (
    <svg viewBox="0 0 48 44" className="h-12 w-14 text-sell-900" aria-hidden>
      <path d="M11 20h26l5 19q0 2-2 2H8q-2 0-2-2Z" {...line} />
      <path d={kind === 'manual' ? 'M15 26v10M24 26v10M33 26v10M15 31h18' : 'M18 25v12M28 26h5M28 31h5M28 36h5'} {...line} strokeWidth={3} />
      <path d="M24 31V12" {...line} strokeWidth={2.5} />
      <circle cx="24" cy="7" r="5" className="fill-sell-400" />
    </svg>
  );
}

// India Gate, Vidhana Soudha, Gateway of India, Shaniwar Wada, Charminar and a temple gopuram.
const CITY: Record<string, string> = {
  'delhi-ncr': 'M10 32V12h20v20M8 12h24M11 9h18M13 6h14M16 32V20q4-6 8 0v12M7 32h26',
  bengaluru: 'M6 32V19h28v13M4 32h32M14 19v-4h12v4M15 15q5-9 10 0M20 8V5M10 19v13M16 19v13M24 19v13M30 19v13',
  mumbai: 'M7 32V14h26v18M5 14h30M15 32V21q5-7 10 0v11M9 14V9h4v5M27 14V9h4v5M16 14q4-6 8 0M5 32h30',
  pune: 'M6 32V15h5v-4h5v4h8v-4h5v4h5v17M16 32v-8q4-6 8 0v8M4 32h32M8 20h3M29 20h3',
  hyderabad: 'M9 32V10M13 32V10M27 32V10M31 32V10M8 10h6M26 10h6M9 10q2-6 4 0M27 10q2-6 4 0M13 17h14M16 32v-7q4-6 8 0v7M6 32h28',
  chennai: 'M8 32l4-20h16l4 20M6 32h28M11 17h18M10 22h20M9 27h22M13 12q7-9 14 0M17 32v-4h6v4M20 7V4',
};
const ANY_CITY = 'M6 32V16h9v16M15 32V8h10v24M25 32V19h9v13M4 32h32M18 13h4M18 18h4M18 23h4M9 21h3M9 26h3M28 24h3';

export function CityDrawing({ slug }: { slug: string }): ReactNode {
  return (
    <svg viewBox="0 0 40 36" className="h-12 w-12" {...line} aria-hidden>
      <path d={CITY[slug] ?? ANY_CITY} />
    </svg>
  );
}

/** Fine curved lines behind the question card. */
export function Contours() {
  return (
    <svg viewBox="0 0 800 800" preserveAspectRatio="xMaxYMin slice" className="pointer-events-none absolute inset-y-0 right-0 h-full w-1/2 opacity-20" fill="none" stroke="#c79bea" aria-hidden>
      {Array.from({ length: 22 }, (_, i) => (
        <path key={i} d={`M${60 + i * 16} -20C${150 + i * 14} ${260 - i * 5} ${760 - i * 6} ${240 + i * 5} ${720 - i * 12} ${500 + i * 6}S${300 - i * 10} ${700 + i * 8} ${40 - i * 10} ${840 + i * 4}`} />
      ))}
    </svg>
  );
}
