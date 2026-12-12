#!/usr/bin/env python3
"""Render migration-shaped SQL for review and disposable tests only.

No database connection, migration creation or deployment. Derive the exact
tested definitions, not a second independently maintained implementation.
"""
import re
from pathlib import Path

LEGACY = {
    'cancel_pending_lifecycle_job_candidate': 'uuid,uuid,text',
    'lifecycle_cancel_operation_candidate': 'uuid,uuid,uuid,text,text,uuid,text',
    'lifecycle_cancel_bound_attempt_candidate': 'uuid,uuid,uuid,text,uuid,text,text,uuid,text',
    'lifecycle_cancel_bound_observation_candidate': 'uuid,uuid,uuid',
    'lifecycle_checkin_plugin_candidate': 'uuid,uuid,text,bigint,uuid,text,uuid',
}
ENDPOINT = 'manage_scheduled_checkin_cancellation'
SIGNATURE = 'uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid'

def render(definition):
    # The old primitive is not an API: private namespace AND explicit revoke.
    # Retain function bodies exactly apart from qualification; don't rely on
    # schema invisibility alone for authorization.
    result = definition
    for name,signature in LEGACY.items():
        full = f'public.{name}'
        grant = f'grant execute on function {full}({signature}) to authenticated;'
        if result.count(grant) != 1:
            raise ValueError(f'legacy grant shape changed: {name}')
        result = result.replace(grant, '')
        result = result.replace(full, f'crm_private.{name}')
    result = result.replace('public.lifecycle_cancel_admitted_candidate', f'public.{ENDPOINT}')
    grants = re.findall(r'^grant execute on function (.+?) to authenticated;', result, re.M)
    if grants != [f'public.{ENDPOINT}({SIGNATURE})']:
        raise ValueError(f'unexpected callable functions: {grants}')
    return '-- Review-only installation shape; NOT an authorized migration.\n' + result

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture', type=Path)
    args = parser.parse_args()
    source = args.fixture.read_text()
    print(render(source[source.index('-- A session/purpose'):source.index('insert into public.workspaces')]))
