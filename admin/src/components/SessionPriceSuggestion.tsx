import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLanguage } from '../lib/i18n';
import { useApi } from '../lib/session';
import {
  priceSuggestionLabel,
  suggestSessionPrice,
  type ArtistSessionPricing,
  type PriceSuggestion,
} from '../lib/session-pricing';

// One read per artist / project per page load; rates change rarely and a
// stale suggestion is harmless because the operator still sees the price.
const pricingCache = new Map<string, Promise<ArtistSessionPricing | null>>();
type ProjectRate = { rate: number | null; currency: string | null };
const projectRateCache = new Map<string, Promise<ProjectRate | null>>();

// Bumped when rates are saved here, so a form that is already open re-reads them.
let generation = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function useCacheGeneration() {
  return useSyncExternalStore(subscribe, () => generation);
}

export function clearSessionPricingCache(artistId?: string) {
  if (artistId) pricingCache.delete(artistId);
  else pricingCache.clear();
  projectRateCache.clear();
  generation += 1;
  listeners.forEach((listener) => listener());
}

// null means unread (pending or failed); `value` is what the read returned.
export function useArtistPricingRead(artistId: string | null | undefined, enabled: boolean) {
  const api = useApi();
  const version = useCacheGeneration();
  const [pricing, setPricing] = useState<{ artistId: string; version: number; value: ArtistSessionPricing } | null>(null);

  useEffect(() => {
    if (!enabled || !artistId) {
      setPricing(null);
      return undefined;
    }
    let cancelled = false;
    let request = pricingCache.get(artistId);
    if (!request) {
      // A failed read is not cached: the next visit asks again.
      const attempt = api.getArtistSessionPricing(artistId).catch(() => {
        // Only this attempt: a newer read may hold the key by now.
        if (pricingCache.get(artistId) === attempt) pricingCache.delete(artistId);
        return null;
      });
      request = attempt;
      pricingCache.set(artistId, request);
    }
    void request.then((value) => {
      if (!cancelled) setPricing(value && { artistId, version, value });
    });
    return () => { cancelled = true; };
  }, [api, artistId, enabled, version]);

  // Never another artist's rates, or rates from before the last save.
  return pricing && pricing.artistId === artistId && pricing.version === version ? pricing : null;
}

function useProjectHourlyRate(projectId: string | null | undefined, enabled: boolean) {
  const api = useApi();
  const version = useCacheGeneration();
  const [value, setValue] = useState<(ProjectRate & { projectId: string; version: number }) | null>(null);

  useEffect(() => {
    if (!enabled || !projectId) {
      setValue(null);
      return undefined;
    }
    let cancelled = false;
    let request = projectRateCache.get(projectId);
    if (!request) {
      const attempt: Promise<ProjectRate | null> = api.getProjectFinance(projectId)
        .then((finance) => ({
          rate: finance?.hourly_rate != null ? Number(finance.hourly_rate) : null,
          currency: finance?.currency ?? null,
        }))
        .catch(() => {
          if (projectRateCache.get(projectId) === attempt) projectRateCache.delete(projectId);
          return null;
        });
      request = attempt;
      projectRateCache.set(projectId, request);
    }
    void request.then((result) => {
      if (!cancelled) setValue(result && { ...result, projectId, version });
    });
    return () => { cancelled = true; };
  }, [api, projectId, enabled, version]);

  // null means unread (pending or failed), which is not the same as no rate.
  return value && value.projectId === projectId && value.version === version ? value : null;
}

/**
 * Price suggestion for one tattoo session. A project's own hourly rate is
 * passed in when the caller already has it, or read for `projectId`.
 */
export function useSessionPriceSuggestion({
  artistId,
  projectId,
  projectHourlyRate,
  projectCurrency,
  durationMinutes,
  enabled,
}: {
  artistId: string | null | undefined;
  projectId?: string | null;
  projectHourlyRate?: number | null;
  projectCurrency?: string | null;
  durationMinutes: number | null;
  enabled: boolean;
}): PriceSuggestion | null {
  const artist = useArtistPricingRead(artistId, enabled);
  const fetched = useProjectHourlyRate(projectId, enabled && projectHourlyRate === undefined);
  if (!enabled) return null;
  // Until the project's own rate is known, the artist's rate would be a guess
  // at an agreed price.
  if (projectHourlyRate === undefined && projectId && !fetched) return null;
  // The artist's full-day price can replace hours times rate, so their rates
  // have to be known too.
  if (artistId && !artist) return null;
  const artistPricing = artist?.value ?? null;
  const rate = projectHourlyRate !== undefined ? projectHourlyRate : fetched?.rate ?? null;
  const currency = projectCurrency ?? fetched?.currency ?? null;
  return suggestSessionPrice(durationMinutes, {
    projectHourlyRate: rate,
    projectCurrency: currency,
    artistPricing,
  });
}

/**
 * One-tap price from the project's rate or the artist's own rates. It never
 * fills the field on its own; the stored session price is what cards use.
 */
export function SessionPriceSuggestion({
  suggestion,
  currentValue,
  onUse,
}: {
  suggestion: PriceSuggestion | null;
  currentValue: string;
  onUse: (price: string) => void;
}) {
  const { language, locale } = useLanguage();
  if (!suggestion) return null;
  const value = suggestion.price.toFixed(2);
  if (currentValue.trim() !== '' && Number(currentValue) === suggestion.price) return null;
  return (
    <button
      type="button"
      className="secondary price-suggestion"
      onClick={() => onUse(value)}
    >
      {language === 'ru' ? 'Подставить ' : 'Use '}
      {priceSuggestionLabel(suggestion, language, locale)}
    </button>
  );
}
