"use client";

import type {
  ListingDetail,
  ReservationView,
  TestDriveView,
} from "@trust-drive/contracts";
import { COMMERCE_POLICY, formatINR, formatLakh } from "@trust-drive/domain";
import { CarAddons } from "@/components/addons";
import { indicativeEmi, ListedByBadge } from "@/components/car-card";
import {
  Benefits,
  Features,
  Icon,
  Overview,
  QualityReport,
  ReasonsToBuy,
  Section,
  SectionTabs,
  Specifications,
} from "@/components/car-sections";
import { EmiCalculator } from "@/components/emi-calculator";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  Select,
  Spinner,
} from "@trust-drive/web-kit/ui";
import { api, ApiRequestError, errorMessage } from "@trust-drive/web-kit/api";
import { useSession } from "@trust-drive/web-kit/session";

const IST = 330 * 60_000;
const istDate = (offsetDays: number) =>
  new Date(Date.now() + IST + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
const istTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

export default function CarPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const { me } = useSession();
  const [car, setCar] = useState<ListingDetail | null | undefined>(undefined);
  const [photo, setPhoto] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setCar((await api<{ data: ListingDetail }>(`/cars/${slug}`)).data);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) setCar(null);
      else setError(errorMessage(err));
    }
  }, [slug]);
  useEffect(() => {
    void load();
  }, [load]);

  const requireLogin = () => {
    if (!me) {
      router.push(`/login?next=/cars/${slug}`);
      return true;
    }
    return false;
  };

  async function toggleWishlist() {
    if (!car || requireLogin()) return;
    await api(`/listings/${car.id}/wishlist`, {
      method: car.in_wishlist ? "DELETE" : "PUT",
    }).catch(() => {});
    setCar({ ...car, in_wishlist: !car.in_wishlist });
  }

  async function reserve() {
    if (!car || requireLogin()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: ReservationView }>(
        `/listings/${car.id}/reservations`,
        { method: "POST", json: {}, idempotencyKey: crypto.randomUUID() },
      );
      router.push(`/reservations/${r.data.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (car === undefined) return error ? <Alert>{error}</Alert> : <Spinner />;
  if (car === null) {
    return (
      <Card className="mx-auto max-w-md space-y-2 text-center">
        <p className="font-semibold">This car is no longer available</p>
        <Link href="/buy" className="text-sm font-semibold text-brand-600">
          See other certified cars →
        </Link>
      </Card>
    );
  }

  const emi = indicativeEmi(car.price_paise);
  const name = [car.title, car.details?.variant_name].filter(Boolean).join(" ");
  const canBook = car.status === "published";
  const step = (by: number) =>
    setPhoto((photo + by + car.photos.length) % car.photos.length);
  const crumbs = [
    { label: "Home", href: "/" },
    {
      label: `Used cars in ${car.city}`,
      href: `/buy?city=${encodeURIComponent(car.city.toLowerCase().replace(/\s+/g, "-"))}`,
    },
    ...(car.make
      ? [
          {
            label: `${car.make} cars`,
            href: `/buy?make=${encodeURIComponent(car.make)}`,
          },
        ]
      : []),
  ];
  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "report", label: "Quality report" },
    { id: "benefits", label: "Benefits" },
    ...(car.details ? [{ id: "specs", label: "Specifications" }] : []),
    ...(car.features.length ? [{ id: "features", label: "Features" }] : []),
    { id: "emi", label: "EMI calculator" },
    ...(canBook ? [{ id: "test-drive", label: "Test drive" }] : []),
  ];

  return (
    <div className="space-y-4">
      <nav aria-label="Breadcrumb" className="overflow-x-auto text-sm">
        <ol className="flex items-center gap-2 whitespace-nowrap">
          {crumbs.map((c) => (
            <li key={c.href} className="flex items-center gap-2">
              <Link href={c.href} className="font-medium hover:text-brand-700">
                {c.label}
              </Link>
              <span aria-hidden className="text-muted">
                ›
              </span>
            </li>
          ))}
          <li aria-current="page" className="text-muted">
            {car.title}
          </li>
        </ol>
      </nav>

      {/* On a phone: photos, price, then the details. On a wide screen the price stays beside them. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0 space-y-3 lg:col-start-1">
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-line lg:aspect-[16/10]">
            {car.photos[photo] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={car.photos[photo]!.url}
                alt={`${name}, ${car.photos[photo]!.label ?? "photo"}`}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-muted">
                No photos
              </div>
            )}
            {car.status === "reserved" && (
              <span className="absolute right-3 top-3 rounded-full bg-ink px-3 py-1 text-sm font-semibold text-white">
                Reserved
              </span>
            )}
            {car.photos.length > 1 && (
              <>
                <button
                  onClick={() => step(-1)}
                  aria-label="Previous photo"
                  className="absolute left-0 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-r-xl bg-black/55 text-white hover:bg-black/75"
                >
                  <Icon d="M15 5l-7 7 7 7" />
                </button>
                <button
                  onClick={() => step(1)}
                  aria-label="Next photo"
                  className="absolute right-0 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-l-xl bg-black/55 text-white hover:bg-black/75"
                >
                  <Icon d="M9 5l7 7-7 7" />
                </button>
                <span className="absolute bottom-3 right-3 rounded-full bg-black/65 px-3 py-1 text-xs font-semibold text-white">
                  {photo + 1} of {car.photos.length}
                </span>
              </>
            )}
          </div>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {car.photos.map((p, i) => (
              <button
                key={p.url}
                onClick={() => setPhoto(i)}
                className={`h-20 w-28 shrink-0 overflow-hidden rounded-xl border-2 sm:h-28 sm:w-40 ${i === photo ? "border-brand-600" : "border-transparent"}`}
                aria-label={`Photo ${i + 1}: ${p.label ?? ""}`}
                aria-pressed={i === photo}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.url}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
              </button>
            ))}
          </div>
        </div>

        <aside className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <Card className="space-y-4 lg:sticky lg:top-18">
            <div className="flex items-start justify-between gap-3">
              <div>
                {car.channel === "verified" && (
                  <ListedByBadge className="mb-1" />
                )}
                <h1 className="text-xl font-bold leading-snug">{name}</h1>
                <p className="mt-1">
                  {[
                    car.km !== null
                      ? `${car.km.toLocaleString("en-IN")} km`
                      : null,
                    car.fuel,
                    car.transmission,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="shrink-0 text-center">
                <button
                  onClick={toggleWishlist}
                  className="grid h-11 w-11 place-items-center rounded-xl border border-line text-2xl leading-none text-brand-700 hover:bg-canvas"
                  aria-label={
                    car.in_wishlist ? "Remove from wishlist" : "Add to wishlist"
                  }
                  aria-pressed={car.in_wishlist}
                >
                  {car.in_wishlist ? "♥" : "♡"}
                </button>
                {car.wishlist_count > 0 && (
                  <p className="mt-1 text-xs text-muted">
                    {car.wishlist_count} saved
                  </p>
                )}
              </div>
            </div>
            <p className="flex items-center gap-2 text-sm text-muted">
              <Icon
                d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11ZM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"
                className="h-5 w-5 shrink-0"
              />
              {car.hub ? `${car.hub}, ${car.city}` : car.city}
            </p>
            {car.highlights.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {car.highlights.map((h) => (
                  <li
                    key={h}
                    className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700"
                  >
                    {h}
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t border-line pt-4">
              <p className="text-sm font-medium">Car price</p>
              <p className="text-3xl font-bold">
                {formatLakh(car.price_paise)}
              </p>
              <p className="text-sm text-muted">{formatINR(car.price_paise)}</p>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
              <div>
                <p className="text-lg font-semibold text-brand-700">
                  {formatINR(emi)}/month
                </p>
                <p className="text-xs text-muted">
                  20% down, 60 months, 10.5% a year
                </p>
              </div>
              <a
                href="#emi"
                className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-line px-3 text-sm font-semibold hover:bg-canvas"
              >
                Calculate EMI
              </a>
            </div>
            {error && <Alert>{error}</Alert>}
            {car.channel === "retail" && canBook && (
              <div className="grid grid-cols-2 gap-3">
                <Button
                  onClick={reserve}
                  disabled={busy}
                  className="min-h-14 flex-col"
                >
                  {busy ? "Booking…" : "Book now"}
                  <span className="text-xs font-normal">
                    {formatINR(COMMERCE_POLICY.reservationDepositPaise)}{" "}
                    refundable
                  </span>
                </Button>
                <a
                  href="#test-drive"
                  className="inline-flex min-h-14 items-center justify-center rounded-xl bg-ink px-3 text-sm font-semibold text-white hover:bg-black/80"
                >
                  Free test drive
                </a>
              </div>
            )}
            {car.channel === "retail" && !canBook && (
              <Alert kind="info">
                This car is reserved by another customer. It may come back if
                they cancel.
              </Alert>
            )}
            {car.channel !== "retail" && (
              <OwnerContact car={car} onNeedLogin={requireLogin} />
            )}
          </Card>
        </aside>

        <div className="min-w-0 space-y-8 lg:col-start-1">
          <ReasonsToBuy car={car} />
          <SectionTabs tabs={tabs} />
          <Overview car={car} />
          <QualityReport car={car}>
            <ReportCard car={car} />
          </QualityReport>
          <Benefits car={car} />
          {/* Add-ons (warranty, service packs) are sold with Trust Drive's own stock only. */}
          {canBook && car.channel === "retail" && (
            <CarAddons listingId={car.id} />
          )}
          {car.details && <Specifications car={car} d={car.details} />}
          <Features features={car.features} />
          <Section id="emi" title="EMI calculator">
            <EmiCalculator pricePaise={car.price_paise} />
          </Section>
          {canBook && (
            <div id="test-drive" className="scroll-mt-32">
              <TestDriveCard car={car} onNeedLogin={requireLogin} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Owner listings: inspected and listed by Trust Drive, sold by the owner. Buyers ask a question or book a test drive. */
function OwnerContact({
  car,
  onNeedLogin,
}: {
  car: ListingDetail;
  onNeedLogin: () => boolean;
}) {
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send() {
    if (onNeedLogin()) return;
    setError(null);
    try {
      await api(`/listings/${car.id}/enquiries`, {
        method: "POST",
        json: { message },
      });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <div className="space-y-2 rounded-xl bg-canvas p-3">
      {car.channel === "verified" ? (
        <p className="text-sm">
          <span className="font-semibold">Listed by TrustDrive.</span> We
          checked this car in person, agreed the price with its owner and handle
          the paperwork. Ask us anything or book a test drive.
        </p>
      ) : (
        <p className="text-sm">
          <span className="font-semibold">Sold by the owner.</span> Trust Drive
          inspected this car and handles the paperwork. You pay the owner
          directly when you buy.
        </p>
      )}
      {sent ? (
        <Alert kind="success">
          Thanks. We&apos;ll call you to answer and to set up a viewing with the
          owner.
        </Alert>
      ) : (
        <>
          <Input
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Ask about this car (e.g. service history, best price)"
            aria-label="Your question"
          />
          {error && <Alert>{error}</Alert>}
          <Button
            className="w-full"
            variant="secondary"
            disabled={message.trim().length < 5}
            onClick={send}
          >
            Ask a question
          </Button>
        </>
      )}
    </div>
  );
}

function ReportCard({ car }: { car: ListingDetail }) {
  const r = car.report;
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Inspection report</h2>
        <span className="rounded-full bg-brand-500 px-3 py-1 text-sm font-bold text-white">
          {r.overall_score.toFixed(1)}/10
        </span>
      </div>
      <p className="text-xs text-muted">
        {car.verified ? "Verified" : "Certified"} by Trust Drive on{" "}
        {new Date(r.inspected_at).toLocaleDateString("en-IN")} · report v
        {r.version}
      </p>
      <ul className="space-y-2">
        {r.sections.map((s) => (
          <li key={s.code} className="text-sm">
            <div className="flex justify-between">
              <span>{s.label}</span>
              <span className="font-medium">{s.score.toFixed(1)}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-canvas">
              <div
                className="h-1.5 rounded-full bg-brand-500"
                style={{ width: `${Math.min(100, s.score * 10)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
      {car.verified && <VerifiedChecks v={car.verified} />}
      {car.report_pdf_url && (
        <a
          href={car.report_pdf_url}
          download
          className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-brand-700 hover:bg-canvas"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" />
          </svg>
          Download the TrustDrive report (PDF)
        </a>
      )}
      {r.tyres.length > 0 && (
        <p className="text-sm">
          <span className="text-muted">Tyre tread: </span>
          {r.tyres
            .map((t) => `${t.position.toUpperCase()} ${t.tread_mm} mm`)
            .join(" · ")}
        </p>
      )}
      {!car.verified && (
        <p className="text-sm">
          <span className="text-muted">Body: </span>
          {r.damages.length === 0
            ? "No dents or scratches recorded"
            : r.damages
                .map(
                  (d) =>
                    `${d.panel.replace(/_/g, " ")} (${d.type}, level ${d.severity})`,
                )
                .join(", ")}
        </p>
      )}
    </Card>
  );
}

const TONE = {
  good: "bg-emerald-50 text-emerald-800",
  average: "bg-amber-50 text-amber-800",
  poor: "bg-red-50 text-red-800",
  unknown: "bg-canvas text-muted",
};

/** The 10 checks TrustDrive made on a verified listing, and the remarks the admin approved for buyers. */
function VerifiedChecks({ v }: { v: NonNullable<ListingDetail["verified"]> }) {
  return (
    <div className="space-y-2">
      {v.remarks && (
        <blockquote className="rounded-xl bg-canvas p-3 text-sm">
          <p className="mb-1 text-xs font-semibold text-muted">
            TrustDrive inspector’s remarks
          </p>
          {v.remarks}
        </blockquote>
      )}
      <ul className="divide-y divide-line rounded-xl border border-line">
        {v.checks.map((c) => (
          <li
            key={c.label}
            className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
          >
            <span className="min-w-0">{c.label}</span>
            <span
              className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[c.tone]}`}
            >
              {c.condition}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TestDriveCard({
  car,
  onNeedLogin,
}: {
  car: ListingDetail;
  onNeedLogin: () => boolean;
}) {
  const days = useMemo(
    () =>
      Array.from({ length: COMMERCE_POLICY.testDrive.maxDaysAhead }, (_, i) =>
        istDate(i + 1),
      ),
    [],
  );
  const [date, setDate] = useState(days[0]!);
  const [slots, setSlots] = useState<
    { start: string; end: string; available: boolean }[] | null
  >(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [booked, setBooked] = useState<TestDriveView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSlots(null);
    setChosen(null);
    api<{ data: { start: string; end: string; available: boolean }[] }>(
      `/listings/${car.id}/test-drive-slots?date=${date}`,
    )
      .then((r) => setSlots(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, [car.id, date]);

  async function book() {
    if (!chosen || onNeedLogin()) return;
    setError(null);
    try {
      setBooked(
        (
          await api<{ data: TestDriveView }>(
            `/listings/${car.id}/test-drives`,
            { method: "POST", json: { slot_start: chosen } },
          )
        ).data,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (booked) {
    return (
      <Card>
        <Alert kind="success">
          Test drive requested for{" "}
          {new Date(booked.slot_start).toLocaleDateString("en-IN", {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone: "Asia/Kolkata",
          })}{" "}
          at {istTime(booked.slot_start)}
          {booked.hub ? `, ${booked.hub}` : ""}. We'll call to confirm.
        </Alert>
      </Card>
    );
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-semibold">Book a free test drive</h2>
      <Field label="Day">
        <Select value={date} onChange={(e) => setDate(e.target.value)}>
          {days.map((d) => (
            <option key={d} value={d}>
              {new Date(`${d}T12:00:00+05:30`).toLocaleDateString("en-IN", {
                weekday: "short",
                day: "numeric",
                month: "short",
              })}
            </option>
          ))}
        </Select>
      </Field>
      {slots === null ? (
        <Spinner />
      ) : (
        <div
          className="grid grid-cols-4 gap-2"
          role="radiogroup"
          aria-label="Time"
        >
          {slots.map((s) => (
            <button
              key={s.start}
              disabled={!s.available}
              onClick={() => setChosen(s.start)}
              role="radio"
              aria-checked={chosen === s.start}
              className={`min-h-11 rounded-xl border text-sm ${!s.available ? "border-line text-muted line-through opacity-50" : chosen === s.start ? "border-brand-500 bg-brand-50 font-semibold text-brand-700" : "border-line"}`}
            >
              {istTime(s.start)}
            </button>
          ))}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <Button
        variant="secondary"
        disabled={!chosen}
        onClick={book}
        className="w-full"
      >
        Request test drive
      </Button>
    </Card>
  );
}
