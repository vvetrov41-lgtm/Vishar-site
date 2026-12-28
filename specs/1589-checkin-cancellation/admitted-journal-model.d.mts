import type {CheckinScope} from '../../admin/src/lib/scheduled-checkin-cancellation';
import type {JournalRecord,JournalRead,JournalWrite} from './admitted-journal-store.mjs';
export function inspectJournal(scope:CheckinScope,record:unknown):JournalRead;
export function journalTransition(scope:CheckinScope,record:JournalRecord|undefined,request:unknown,observation:unknown):JournalWrite;
