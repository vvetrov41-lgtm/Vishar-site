export type PushIntent={actorProfileId:string;artistId:string;sessionId:string};
export function webPushSessionId(token:unknown):string|null;
export function requestWebPush(options:{getSession:()=>Promise<{data:{session:unknown};error:unknown}>;fetcher:typeof fetch;method:'GET'|'POST';body?:unknown;expected?:PushIntent;isCurrent?:()=>boolean}):Promise<unknown>;
