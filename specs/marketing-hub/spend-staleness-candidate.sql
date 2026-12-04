-- M06 candidate: read-only detection, NOT a migration or scheduled job.
-- A three-hour outage threshold matches get_marketing_spend_report.
-- Account verification starts the bootstrap grace period. A zero-spend daily
-- snapshot is a successful refresh; an absent provider row is not zero spend.
-- This detector covers missing/stopped refresh, not individual historical gaps.
select i.artist_id, i.ad_account_id,
       case when max(d.extracted_at) is null then 'missing' else 'stale' end as reason,
       coalesce(max(d.extracted_at),i.verified_at) as episode_start
from crm_private.meta_ad_account_identity i
left join crm_private.marketing_spend_days d
  on d.artist_id=i.artist_id and d.ad_account_id=i.ad_account_id
  and d.timezone_name=i.timezone_name and d.currency='GBP'
  and d.extracted_at<=statement_timestamp()+interval '1 minute'
group by i.artist_id,i.ad_account_id,i.verified_at
having coalesce(max(d.extracted_at),i.verified_at)<statement_timestamp()-interval '3 hours';
