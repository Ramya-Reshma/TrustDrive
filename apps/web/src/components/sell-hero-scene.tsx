/**
 * Background of the Sell page: a person in a Trust Drive polo in a vehicle yard.
 * Decorative. Where the photo came from is in public/brand/sell-yard-credits.txt. Motion is in globals.css (`sell-live-*`).
 */
const DUST = Array.from({ length: 16 }, (_, i) => ({
  left: `${(i * 37) % 100}%`,
  top: `${56 + ((i * 23) % 38)}%`,
  size: 2 + (i % 4),
  duration: `${11 + ((i * 5) % 9)}s`,
  delay: `${-((i * 7) % 19)}s`,
}));

export function SellHeroScene() {
  return (
    <div className="absolute inset-0 overflow-hidden bg-[#e6d7b8]" aria-hidden>
      {/* Below lg the form covers the lower part, so the picture is larger there and the form does not cut across the face. */}
      <img
        src="/brand/sell-yard-1900.webp"
        srcSet="/brand/sell-yard-1900.webp 1900w, /brand/sell-yard-3800.webp 3800w"
        sizes="(min-width: 1024px) max(100vw, 1900px), 1260px"
        alt=""
        fetchPriority="high"
        className="sell-live-camera absolute inset-x-0 top-0 h-[140%] w-full max-w-none object-cover object-left-bottom lg:h-full lg:max-xl:object-[10%_100%]"
      />
      <div className="sell-live-sun absolute -left-1/4 top-[38%] h-1/2 w-full" />
      {DUST.map((d, i) => (
        <span key={i} className="sell-live-dust absolute rounded-full bg-[#fff1c9]" style={{ left: d.left, top: d.top, width: d.size, height: d.size, animationDuration: d.duration, animationDelay: d.delay }} />
      ))}
    </div>
  );
}
