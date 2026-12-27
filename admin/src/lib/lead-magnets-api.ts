import type { CrmClient } from './api';
import type { CreativeObservationScope } from './creative-observation-report';
import { currentLanguage } from './i18n';

interface Guide {
  id: string;
  artist_name: string;
  slug: string;
  asset_version: string;
  active: boolean;
  nurture_enabled: boolean;
}

interface Recipient {
  enrolment_id: string;
  magnet_id: string;
  contact_id: string;
  first_name: string;
  email: string;
  subscribed: boolean;
  test_contact: boolean;
  consent_recorded_at: string | null;
  marketing_suppressed_at: string | null;
  last_request: string;
  source: string;
  campaign: string;
  creative: string | null;
}

interface EmailJob {
  id: string;
  enrolment_id: string;
  step: number;
  status: string;
  due_at: string;
  sent_at: string | null;
  attempts: number;
  error_code: string | null;
}

export interface MarketingReport {
  guides: Guide[];
  metrics: {
    requests: number; recipients: number; subscribers: number; sent: number; pdf_issues: number;
    enquiries: number; consultations: number; bookings: number; completed_tattoo: number;
    receipts: { currency: string; total: number; deposit_count: number }[] | null;
  };
  sources: { source: string; campaign: string; requests: number }[];
  recipients: Recipient[];
  has_more: boolean;
  sequence: { step: number; status: string; count: number }[];
  history: {
    requests: { id: string; created_at: string; marketing_opt_in: boolean; attribution_consent: boolean }[];
    jobs: EmailJob[];
    issues: { enrolment_id: string; asset_version: string; channel: string; issued_at: string }[];
  } | null;
}

export interface MarketingFilters {
  artistId: string | null;
  since: string | null;
  until: string | null;
  guideId: string | null;
  source: string | null;
  campaign: string | null;
  includeTest: boolean;
  contactId?: string;
  offset?: number;
}

export interface MarketingSpendAccount {
  artist_id: string;
  artist_name: string;
  account_id: string;
  currency: 'GBP';
  timezone: string;
  since: string;
  until: string;
  status: 'unavailable' | 'incomplete' | 'stale' | 'partial_today' | 'complete';
  covered_days: number;
  expected_days: number;
  oldest_extracted_at: string | null;
  spend_minor: number | null;
  campaigns: { campaign_id: string; campaign_name?: string | null; spend_minor: number }[];
  cohort: {
    bookings: number;
    confirmed_receipts_gbp: number;
    cost_per_guide_linked_booking_gbp: number | null;
    guide_linked_receipts_to_spend: number;
  } | null;
}
export interface MarketingSpendReport {
  date_basis: 'meta_account_local';
  campaign_id: string | null;
  accounts: MarketingSpendAccount[];
}

export interface MarketingAdSpendRow {
  campaign_id: string;
  adset_id: string;
  ad_id: string;
  spend_minor: number;
}
export interface MarketingAdSpendAccount extends Omit<MarketingSpendAccount, 'campaigns' | 'cohort' | 'status'> {
  grain: 'ad';
  status: MarketingSpendAccount['status'] | 'breakdown_unavailable';
  ads: MarketingAdSpendRow[];
}
export interface MarketingAdSpendReport {
  date_basis: 'meta_account_local';
  grain: 'ad';
  campaign_id: string | null;
  accounts: MarketingAdSpendAccount[];
}

export function createLeadMagnetsApi(client: CrmClient) {
  return {
    async importGeoMeasurement(artistId:string,property:string,week:string,actorId:string,file:File) {
      if (!file || file.size<1 || file.size>1_000_000) throw Error('invalid_export');
      const session=await client.auth.getSession();
      const auth=session.data?.session;
      if(session.error||!auth?.access_token||auth.user?.id!==actorId)throw Error('access_denied');
      // Raw export bytes preserve duplicate-key detection by the server parser.
      // Only this exact existing API origin/path receives the owner token.
      const response=await fetch('https://api.vishartattoo.com/crm/marketing-geo-import',{
        method:'POST',redirect:'error',cache:'no-store',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.access_token,
          'X-Vishar-Artist':artistId,'X-Vishar-Property':property,'X-Vishar-Week':week},body:file,
      }).catch(()=>{throw Error('commit_unconfirmed');});
      if(!response.ok){
        const e=await response.json().catch(()=>null);
        throw Error(e?.error==='invalid_export'||e?.error==='access_denied'||e?.error==='authentication_required'
          ?e.error:'commit_unconfirmed');
      }
      const r=await response.json().catch(()=>null);
      if(!r||r.status!=='confirmed'||r.property!==property||typeof r.generation!=='string'
        ||!/^\d{1,19}$/.test(r.generation)||!['added','same','replaced'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0&&r[k]<=100))
        throw Error('commit_unconfirmed');
      return {added:r.added as number,same:r.same as number,replaced:r.replaced as number};
    },
    listGeoProperties(artistId:string) { return client.rpc('marketing_geo_list_candidate',{p_artist:artistId}); },
    readGeoMeasurements(args:{p_artist:string;p_property:string;p_since:string;p_until:string;p_after:string|null;p_limit:number}) {
      return client.rpc('marketing_geo_read_candidate',args);
    },
    async loadCreativeObservations(artistId: string, scope: CreativeObservationScope): Promise<unknown> {
      const {data,error} = await client.rpc('get_marketing_creative_observations', {
        p_artist_id: artistId, p_account_id: scope.account_id, p_ad_id: scope.ad_id,
        p_since: scope.since, p_until: scope.until,
      });
      if (error) throw new Error(currentLanguage() === 'ru' ? 'История креативов недоступна.' : 'Creative history is unavailable.');
      return data;
    },
    async loadMarketingSpend(artistId: string | null, since: string | null, until: string | null, campaign: string | null): Promise<MarketingSpendReport> {
      const { data, error } = await client.rpc('get_marketing_spend_report', {
        p_artist_id: artistId, p_since: since, p_until: until, p_campaign: campaign,
      });
      if (error || data?.date_basis !== 'meta_account_local' || !Array.isArray(data?.accounts)) {
        throw new Error(currentLanguage() === 'ru' ? 'Расходы недоступны для выбранного периода или уровня доступа.' : 'Spend is unavailable for this period or access level.');
      }
      return data as MarketingSpendReport;
    },
    async loadMarketingAdSpend(artistId: string | null, since: string | null, until: string | null, campaign: string | null): Promise<MarketingAdSpendReport> {
      const { data, error } = await client.rpc('get_marketing_ad_spend_report', {
        p_artist_id: artistId, p_since: since, p_until: until, p_campaign: campaign,
      });
      if (error || data?.grain !== 'ad' || data?.date_basis !== 'meta_account_local' || !Array.isArray(data?.accounts)) {
        throw new Error(currentLanguage() === 'ru' ? 'Детализация расходов недоступна.' : 'Ad spend breakdown is unavailable.');
      }
      return data as MarketingAdSpendReport;
    },
    async loadMarketingHub(filters: MarketingFilters): Promise<MarketingReport> {
      const { data, error } = await client.rpc('get_marketing_hub', {
        p_artist_id: filters.artistId,
        p_since: filters.since,
        p_until: filters.until,
        p_magnet_id: filters.guideId,
        p_source: filters.source,
        p_campaign: filters.campaign,
        p_include_test: filters.includeTest,
        p_contact_id: filters.contactId ?? null,
        p_offset: filters.offset ?? 0,
      });
      if (error || !Array.isArray(data?.guides)) {
        throw new Error(currentLanguage() === 'ru' ? 'Не удалось загрузить маркетинг.' : 'Could not load marketing.');
      }
      return data as MarketingReport;
    },
  };
}

export type LeadMagnetsApi = ReturnType<typeof createLeadMagnetsApi>;
