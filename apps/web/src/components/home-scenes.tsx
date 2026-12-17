/** Drawn backgrounds for the two halves of the home page. Decorative: swap for real photos when there are some. */

function Wheel({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 196)`}>
      <circle r="45" fill="#0b1210" />
      <circle r="29" fill="#cfd8d4" />
      {[0, 72, 144, 216, 288].map((a) => (
        <path key={a} d="M-5 -6 L-9 -27 H9 L5 -6Z" fill="#6d7a75" transform={`rotate(${a})`} />
      ))}
      <circle r="7" fill="#24302c" />
    </g>
  );
}

function Hatchback() {
  return (
    <>
      <path d="M26 186C22 150 38 134 72 128L158 114C192 74 222 54 272 50H392C440 52 474 78 500 114C548 118 570 132 574 156L577 188C577 197 571 202 562 202H42C32 202 27 196 26 186Z" fill="#f4f7f5" />
      <path d="M26 176H576L577 188C577 197 571 202 562 202H42C32 202 27 196 26 186Z" fill="#26332e" />
      <path d="M186 114C212 82 236 68 272 66H306V114Z" fill="#16302a" />
      <path d="M320 66H390C422 68 446 86 466 114H320Z" fill="#16302a" />
      <path d="M222 110L262 70H280L240 110ZM352 110L390 70H402L366 110Z" fill="#fff" opacity=".13" />
      <path d="M180 124V166Q182 176 196 176M313 66V176M72 136C200 124 420 122 566 138" fill="none" stroke="#9fb0a8" strokeWidth="2.5" />
      <path d="M270 134H296M420 134H446" stroke="#7d8e86" strokeWidth="6" strokeLinecap="round" />
      <path d="M36 146C46 136 62 134 84 134L74 152H36Z" fill="#ffe9a8" />
      <path d="M554 128C568 134 573 144 574 158H556Z" fill="#d8402f" />
      <path d="M176 112L160 98Q176 92 188 104Z" fill="#dfe6e2" />
    </>
  );
}

function Sedan() {
  return (
    <>
      <path d="M22 186C18 154 34 138 68 132L166 118C206 78 232 62 280 58H352C398 60 430 84 464 116L548 124C570 128 578 144 579 164V188C578 197 572 202 562 202H40C30 202 23 196 22 186Z" fill="#1f9d3a" />
      <path d="M22 178H579V188C578 197 572 202 562 202H40C30 202 23 196 22 186Z" fill="#083d16" />
      <path d="M194 118C222 88 244 76 280 74H304V118Z" fill="#12211b" />
      <path d="M318 74H350C384 76 408 94 432 118H318Z" fill="#12211b" />
      <path d="M230 114L268 78H284L248 114ZM340 114L372 82L382 88L358 114Z" fill="#fff" opacity=".15" />
      <path d="M190 128V166Q192 178 206 178M311 74V178M68 142C200 128 430 126 572 144" fill="none" stroke="#0f6624" strokeWidth="2.5" />
      <path d="M268 138H294M400 138H426" stroke="#0f6624" strokeWidth="6" strokeLinecap="round" />
      <path d="M32 150C42 141 58 139 80 138L70 156H32Z" fill="#fff3c4" />
      <path d="M558 130C572 134 577 146 578 160H560Z" fill="#b92c20" />
      <path d="M184 116L168 102Q184 96 196 108Z" fill="#17842f" />
    </>
  );
}

const svgProps = { viewBox: '0 0 960 690', preserveAspectRatio: 'xMaxYMax slice', className: 'absolute inset-0 h-full w-full', 'aria-hidden': true } as const;

/** Evening in the city: a light hatchback waiting for its new owner. */
export function BuyScene() {
  return (
    <svg {...svgProps}>
      <defs>
        <linearGradient id="buy-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#062b14" />
          <stop offset=".75" stopColor="#14713a" />
          <stop offset="1" stopColor="#5fae6b" />
        </linearGradient>
      </defs>
      <rect width="960" height="690" fill="url(#buy-sky)" />
      <path d="M0 560V420H70V370H150V440H210V330H300V410H360V360H430V300H520V400H590V340H660V270H750V380H810V320H890V390H960V560Z" fill="#0a4420" />
      <g fill="#ffe08a" opacity=".65">
        {[[235, 360], [262, 360], [235, 392], [456, 330], [484, 362], [456, 394], [686, 302], [714, 302], [686, 336], [714, 370], [838, 352], [862, 384], [94, 400], [620, 372]].map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="12" height="16" rx="2" />
        ))}
      </g>
      <path d="M0 560V505Q60 470 120 500Q190 460 260 502Q340 468 420 504Q500 466 590 502Q680 462 770 500Q860 468 960 500V560Z" fill="#06331a" />
      <rect y="552" width="960" height="138" fill="#14211b" />
      <path d="M0 558H960" stroke="#35513f" strokeWidth="6" />
      <path d="M0 666H960" stroke="#e7efe9" strokeWidth="5" strokeDasharray="70 46" opacity=".45" />
      <ellipse cx="640" cy="634" rx="300" ry="13" fill="#000" opacity=".45" />
      <g transform="translate(340 392)">
        <Hatchback />
        <Wheel x={136} />
        <Wheel x={468} />
      </g>
    </svg>
  );
}

/** Golden hour on an open road: a green sedan ready to be sold. */
export function SellScene() {
  return (
    <svg {...svgProps}>
      <defs>
        <linearGradient id="sell-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a1f12" />
          <stop offset=".55" stopColor="#a84a1c" />
          <stop offset="1" stopColor="#f2a541" />
        </linearGradient>
      </defs>
      <rect width="960" height="690" fill="url(#sell-sky)" />
      <circle cx="770" cy="350" r="86" fill="#ffd98a" />
      <path d="M0 560V440L130 360L250 430L400 330L560 440L690 370L820 440L960 360V560Z" fill="#7a3416" />
      <path d="M0 560V490Q160 430 330 486T660 480T960 470V560Z" fill="#4c2410" />
      <g fill="none" stroke="#2b160b" strokeLinecap="round">
        <path d="M900 560Q888 420 908 270" strokeWidth="14" />
        <path d="M908 270Q850 230 800 268M908 270Q860 262 830 322M908 270Q930 200 880 180M908 270Q960 220 1000 250M908 270Q950 280 966 340" strokeWidth="13" />
      </g>
      <rect y="552" width="960" height="138" fill="#2a1a12" />
      <path d="M0 558H960" stroke="#8d5a34" strokeWidth="6" />
      <path d="M0 666H960" stroke="#fff3dd" strokeWidth="5" strokeDasharray="70 46" opacity=".45" />
      <ellipse cx="610" cy="634" rx="300" ry="13" fill="#000" opacity=".45" />
      <g transform="translate(310 392)">
        <Sedan />
        <Wheel x={134} />
        <Wheel x={468} />
      </g>
    </svg>
  );
}
