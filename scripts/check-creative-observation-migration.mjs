import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const paths=['storage-candidate','transaction-candidate','identity-candidate','read-candidate','retention-candidate','rpc-wrappers'].map(x=>'specs/marketing-hub/creative-observation-'+x+'.sql');
const migration=readFileSync('supabase/migrations/20261205013000_marketing_creative_observations.sql','utf8');
for(const path of paths)assert.ok(migration.includes('-- Source: '+path+'\n'+readFileSync(path,'utf8').trimEnd()),'migration differs from tested source '+path);
console.log('Creative observation migration matches all six tested SQL contracts');
