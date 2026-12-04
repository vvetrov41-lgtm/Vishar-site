-- Reproducible read-only fixture; synthetic rows only; no DDL/DML.
with clock as (select timestamptz '2026-12-04 10:00:00+00' as checked_at),
expected(artist,account,zone,verified_at) as (values
 ('a','100','Europe/London',timestamptz '2026-12-03 00:00:00+00'),
 ('b','200','Africa/Cairo',timestamptz '2026-12-03 00:00:00+00'),
 ('c','300','Europe/London',timestamptz '2026-12-04 09:30:00+00'),
 ('d','400','Europe/London',timestamptz '2026-12-03 00:00:00+00'),
 ('e','500','Europe/London',timestamptz '2026-12-03 00:00:00+00')),
cache(artist,account,zone,extracted_at) as (values
 ('a','100','Europe/London',timestamptz '2026-12-04 09:00:00+00'),
 ('b','200','Africa/Cairo',timestamptz '2026-12-04 06:59:00+00'),
 ('a','200','Africa/Cairo',timestamptz '2026-12-04 09:59:00+00'),
 ('e','500','Europe/London',timestamptz '2026-12-04 07:00:00+00'),
 ('d','400','UTC',timestamptz '2026-12-04 09:59:00+00')),
signals as (
 select e.artist,e.account,max(c.extracted_at) as latest,
        coalesce(max(c.extracted_at),e.verified_at) as episode_start,
        case when max(c.extracted_at) is null then 'missing' else 'stale' end as reason
 from expected e cross join clock t left join cache c
 on c.artist=e.artist and c.account=e.account and c.zone=e.zone
 and c.extracted_at<=t.checked_at+interval '1 minute'
 group by e.artist,e.account,e.verified_at,t.checked_at
 having coalesce(max(c.extracted_at),e.verified_at)<t.checked_at-interval '3 hours')
select count(*)=2
 and count(*) filter(where artist='b' and account='200' and reason='stale')=1
 and count(*) filter(where artist='d' and account='400' and reason='missing')=1 as fixture_passed
from signals;
