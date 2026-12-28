// The production candidate imports the exact browser-tested store. This
// declaration describes its validated projection; no duplicate reducer.
import type {CheckinAdmission,CheckinAttempt,CheckinScope} from '../../admin/src/lib/scheduled-checkin-cancellation';
export type JournalRecord =
 | {schema:2;state:'admitted';admission:CheckinAdmission}
 | {schema:2;state:'pending';admission:CheckinAdmission;attempt:CheckinAttempt}
 | {schema:2;state:'settled';admission:CheckinAdmission;attempt:CheckinAttempt;settlement:{outcome:'cancelled'|'safe_to_confirm_again';currentRevision:string}};
export type JournalRead = {outcome:'read';record:JournalRecord}|{outcome:'missing'|'unavailable'};
export type JournalWrite = {outcome:'installed'|'stored'|'restored'|'retired'|'settled';record:JournalRecord}|{outcome:'unavailable'};
export interface AdmittedJournalStore {
 read(scope:CheckinScope):Promise<JournalRead>;
 transition(scope:CheckinScope,request:unknown,observation:unknown):Promise<JournalWrite>;
}
export function createAdmittedJournalStore(indexedDB:IDBFactory,name:string):AdmittedJournalStore;
