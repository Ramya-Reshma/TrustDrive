"use client";

import type { CityView, ListingCard } from "@trust-drive/contracts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { CarCard } from "@/components/car-card";
import { SaveSearchButton } from "@/components/saved-searches";
import { MAKES } from "@/lib/makes";
import { Alert, Select, Spinner } from "@trust-drive/web-kit/ui";
import { api, errorMessage } from "@trust-drive/web-kit/api";

const BUDGETS = [
  { label: "Any budget", value: "" },
  { label: "Under ₹5 lakh", value: "50000000" },
  { label: "Under ₹8 lakh", value: "80000000" },
  { label: "Under ₹12 lakh", value: "120000000" },
  { label: "Under ₹20 lakh", value: "200000000" },
];

export default function BuyPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Buy />
    </Suspense>
  );
}

function Buy() {
  // A saved search opens the page with its filters in the URL.
  const params = useSearchParams();
  const [filters, setFilters] = useState({
    city: params.get("city") ?? "",
    make: params.get("make") ?? "",
    fuel: params.get("fuel") ?? "",
    transmission: params.get("transmission") ?? "",
    price_max: params.get("price_max") ?? "",
    listed_by: params.get("listed_by") === "trustdrive" ? "trustdrive" : "",
    sort: "newest",
  });
  const [cars, setCars] = useState<ListingCard[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [cities, setCities] = useState<CityView[]>([]);
  // A make typed on the home page may not be in our list: still show it as the chosen filter.
  const makes =
    !filters.make || MAKES.includes(filters.make)
      ? MAKES
      : [...MAKES, filters.make];

  useEffect(() => {
    // Without the list the page still works for all cities.
    api<{ data: CityView[] }>("/public/cities")
      .then((r) => setCities(r.data))
      .catch(() => setCities([]));
  }, []);

  useEffect(() => {
    const q = new URLSearchParams({ limit: "50" });
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
    setCars(null);
    api<{ data: ListingCard[]; total: number }>(`/cars?${q}`)
      .then((r) => {
        setCars(r.data);
        setTotal(r.total);
        setError(null);
      })
      .catch((err) => {
        setError(errorMessage(err));
        setCars([]);
      });
  }, [filters]);

  const set =
    (k: keyof typeof filters) => (e: React.ChangeEvent<HTMLSelectElement>) =>
      setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Buy a certified used car</h1>
        <p className="text-sm text-muted">
          Every car is inspected by our team and sold with a full report.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
        <Select aria-label="City" value={filters.city} onChange={set("city")}>
          <option value="">All cities</option>
          {cities.map((c) => (
            <option key={c.id} value={c.slug}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Make" value={filters.make} onChange={set("make")}>
          <option value="">All makes</option>
          {makes.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Budget"
          value={filters.price_max}
          onChange={set("price_max")}
        >
          {BUDGETS.map((b) => (
            <option key={b.value} value={b.value}>
              {b.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Fuel" value={filters.fuel} onChange={set("fuel")}>
          <option value="">Any fuel</option>
          <option value="petrol">Petrol</option>
          <option value="diesel">Diesel</option>
          <option value="cng">CNG</option>
          <option value="electric">Electric</option>
        </Select>
        <Select
          aria-label="Transmission"
          value={filters.transmission}
          onChange={set("transmission")}
        >
          <option value="">Any gearbox</option>
          <option value="manual">Manual</option>
          <option value="automatic">Automatic</option>
        </Select>
        <Select aria-label="Sort" value={filters.sort} onChange={set("sort")}>
          <option value="newest">Newest first</option>
          <option value="price_asc">Price: low to high</option>
          <option value="price_desc">Price: high to low</option>
          <option value="km_asc">Lowest km</option>
          <option value="year_desc">Newest model year</option>
        </Select>
      </div>

      <button
        type="button"
        onClick={() =>
          setFilters((f) => ({
            ...f,
            listed_by: f.listed_by ? "" : "trustdrive",
          }))
        }
        aria-pressed={!!filters.listed_by}
        className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${filters.listed_by ? "border-ink bg-ink text-white" : "border-line bg-surface"}`}
      >
        {filters.listed_by ? "✓ " : ""}Listed by TrustDrive only
      </button>

      <SaveSearchButton filters={filters} />

      {error && <Alert>{error}</Alert>}
      {cars === null ? (
        <Spinner />
      ) : cars.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-surface p-6 text-center">
          <p className="font-medium">No cars match these filters yet</p>
          <p className="mt-1 text-sm text-muted">
            We add newly certified cars every week.
          </p>
          <Link
            href="/sell"
            className="mt-4 inline-block text-sm font-semibold text-brand-600"
          >
            Have a car to sell? Start here →
          </Link>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted">
            {total} car{total === 1 ? "" : "s"}
          </p>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cars.map((c) => (
              <li key={c.id}>
                <CarCard car={c} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
