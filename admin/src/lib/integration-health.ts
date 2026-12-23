// Pure integration health rules. No runtime imports, so Today and other
// read-only surfaces can use them without pulling in the API client.

export type IntegrationOwnerKind = 'artist' | 'workspace';

export type IntegrationErrorCategory =
  | 'none'
  | 'not_connected'
  | 'credential_expired'
  | 'credential_rejected'
  | 'permission_revoked'
  | 'destination_unavailable'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'configuration_invalid'
  | 'unknown';

export type IntegrationChannel =
  | 'telegram'
  | 'calendar'
  | 'email'
  | 'payments'
  | 'gpt'
  | 'whatsapp'
  | 'instagram';

export interface IntegrationStatus {
  integration_id: string;
  owner_kind: IntegrationOwnerKind;
  owner_id: string;
  owner_label: string | null;
  integration_type: IntegrationChannel;
  provider: string;
  display_label: string | null;
  is_enabled: boolean;
  connected_at: string | null;
  last_success_at: string | null;
  last_error_at: string | null;
  last_error_category: IntegrationErrorCategory;
  assigned_artist_ids: string[];
  is_selected_route: boolean;
}

export type IntegrationHealth =
  | 'connected'
  | 'not_connected'
  | 'needs_attention'
  | 'error';

export function integrationHealth(status: IntegrationStatus): IntegrationHealth {
  // Revoked OAuth requires an explicit user action; do not treat it as
  // an ordinary, never-connected integration.
  if (!status.is_enabled && status.last_error_category === 'permission_revoked') {
    return 'needs_attention';
  }
  if (!status.is_enabled) return 'not_connected';

  switch (status.last_error_category) {
    case 'none':
      return 'connected';
    case 'not_connected':
      return 'not_connected';
    case 'credential_expired':
    case 'credential_rejected':
    case 'permission_revoked':
    case 'destination_unavailable':
    case 'configuration_invalid':
      return 'needs_attention';
    case 'rate_limited':
    case 'provider_unavailable':
      return hasRecoveredSinceError(status) ? 'connected' : 'error';
    default:
      return 'error';
  }
}

function hasRecoveredSinceError(status: IntegrationStatus): boolean {
  if (!status.last_error_at) return true;
  if (!status.last_success_at) return false;
  return Date.parse(status.last_success_at) >= Date.parse(status.last_error_at);
}
