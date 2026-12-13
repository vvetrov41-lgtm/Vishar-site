export type InboundChannel = 'gmail' | 'whatsapp' | 'instagram';
export type InboundCategory = 'new_enquiry' | 'potential_client' | 'existing_client' | 'business_operations' | 'personal' | 'marketing_spam' | 'uncertain';
export type ReviewRow = {id:string;channel:InboundChannel;category:InboundCategory;reviewRequired:boolean;visible:true};
export type Coverage = {channel:InboundChannel;state:'fresh'|'partial'|'unavailable'};
export type InboundView =
  | {state:'unavailable';reason:string;rows:[];emptyConfirmed:false}
  | {state:'ready'|'partial';rows:ReviewRow[];coverage:Coverage[];emptyConfirmed:boolean};
export function inboxView(snapshot:unknown, artistId:string):InboundView;
