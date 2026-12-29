type Owner={actorProfileId:string;artistId:string;sessionId:string};
type Device=Owner&{deviceId:string;deviceVersion:string;endpointSha256:string};
type Result={state:string;deviceId?:string;deviceVersion?:string;endpointSha256?:string};
export function enablePushFromGesture(reg:ServiceWorkerRegistration,permission:typeof Notification,publicKey:Uint8Array,api:{subscribe:(d:unknown,o:Owner,isCurrent:()=>boolean)=>Promise<unknown>},options:{pilotAllowed:boolean;isGesture:()=>boolean;owner:Owner;isCurrent:()=>boolean}):Promise<Result>;
export function disablePush(reg:ServiceWorkerRegistration|null,api:{unsubscribe:(d:Device)=>Promise<unknown>},device:Device):Promise<Result>;
