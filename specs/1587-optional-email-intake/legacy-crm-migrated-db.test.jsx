/** Copied into the exact previous admin checkout by the existing disposable DB CI job. */
import { execFileSync } from 'node:child_process';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { renderWithSession } from './fixtures';

const ACTOR = 'e5810000-0000-4000-8000-000000000001';
const ARTIST = 'a1111111-1111-4111-8111-111111111111';
const CLAIMS = '{"sub":"' + ACTOR + '","role":"authenticated"}';
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));

function sql(statement, vars = {}, authenticated = true) {
  if (process.env.CRM_ROLLBACK_DISPOSABLE !== '1') throw new Error('Disposable migration test was not explicitly selected');
  const params = Object.entries(vars).flatMap(([k, v]) => ['--set=' + k + '=' + v]);
  const prefix = authenticated ? `set role authenticated; select set_config('request.jwt.claims','${CLAIMS}',false) is not null;` : '';
  const result = execFileSync('psql', [
    '-X', '-qAt', '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres',
    '-v', 'ON_ERROR_STOP=1', ...params,
  ], { input: prefix + '\n' + statement, env: { ...localEnv, PGPASSWORD: 'postgres' }, encoding: 'utf8', timeout: 15_000 });
  return result.trim().split('\n');
}

function rpcJson(statement, vars) {
  const result = sql(statement, vars).at(-1);
  if (!result || result === 't') throw new Error('Disposable database did not return the expected row');
  return JSON.parse(result);
}

beforeAll(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  sql(`
    insert into auth.users (id,email) values (:'actor'::uuid,'crm-rollback-synthetic@example.test');
    insert into public.profiles(id,email,display_name,role,is_active)
      values (:'actor'::uuid,'crm-rollback-synthetic@example.test','CRM Rollback Fixture','booking_manager',true);
    insert into public.artist_memberships(
      profile_id,artist_id,access_level,can_view_finance,can_manage_finance,
      can_manage_sessions,can_manage_integrations,is_active
    ) values (:'actor'::uuid,:'artist'::uuid,'manager',false,false,true,false,true);
  `, { actor: ACTOR, artist: ARTIST }, false);
});

describe.each([
  { channel: 'WhatsApp', key: 'e5810000-0000-4000-8000-000000000002', phone: '+447700950088', instagram: null },
  { channel: 'Instagram', key: 'e5810000-0000-4000-8000-000000000003', phone: null, instagram: '@synthetic_rollback_ig' },
])('legacy Admin on canonical migrated DB ($channel)', ({ channel, key, phone, instagram }) => {
  it('reads, edits and processes the new enquiry without changing identity or consent', async () => {
    const name = 'Rollback Fixture ' + channel;
    const created = rpcJson('select public.create_manual_enquiry(:\'key\'::uuid,:\'artist\'::uuid,:\'client\'::jsonb,:\'enquiry\'::jsonb,false)::text;', {
      key, artist: ARTIST,
      client: JSON.stringify({ full_name: name, phone, instagram, preferred_contact: channel }),
      enquiry: JSON.stringify({ idea: 'Initial synthetic brief' }),
    });
    expect(created.intake_state).toBe('complete');
    const id = String(created.enquiry_id);
    const readEnquiry = () => rpcJson("select row_to_json(e)::text from public.enquiries e where id=:'id'::uuid;", {id});
    const initial = readEnquiry();
    const client = rpcJson("select row_to_json(c)::text from public.clients c where id=:'id'::uuid;", {id:String(initial.client_id)});
    expect(initial).toMatchObject({ submitted_email: null, privacy_notice_version: null, privacy_acknowledged_at: null });
    const persistedResult = (statement, args) => {
      const result = rpcJson(statement, args);
      Object.assign(initial, readEnquiry());
      return result;
    };
    const { rpcCalls } = renderWithSession(<App />, {
      role: 'booking_manager',
      path: '/enquiries/' + id,
      tableRows: { enquiries:[initial], clients:[client], projects:[], enquiry_files:[] },
      rpcHandlers: {
        update_enquiry_details: args => ({
          data:persistedResult("select public.update_enquiry_details(:'id'::uuid,:'payload'::jsonb)::text;", {id:String(args?.p_enquiry_id),payload:JSON.stringify(args?.p_enquiry)}),
          error:null,
        }),
        transition_enquiry_status: args => ({
          data:persistedResult("select public.transition_enquiry_status(:'id'::uuid,:'status'::public.enquiry_status)::text;", {id:String(args?.p_enquiry_id),status:String(args?.p_to_status)}),
          error:null,
        }),
      },
    });

    expect(await screen.findByRole('heading',{level:2,name})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Edit enquiry'}));
    fireEvent.change(screen.getByLabelText('Project description'),{target:{value:'Updated synthetic brief'}});
    fireEvent.click(screen.getByRole('button',{name:/^Save$/}));
    await waitFor(() => expect(readEnquiry().idea).toBe('Updated synthetic brief'));
    fireEvent.click(screen.getByText('Status, assignee and closing'));
    fireEvent.click(screen.getByRole('button',{name:/^Reviewing$/}));
    await waitFor(() => expect(readEnquiry().status).toBe('reviewing'));
    expect(readEnquiry()).toMatchObject({
      id, artist_id:initial.artist_id, client_id:initial.client_id,
      submitted_phone:initial.submitted_phone, submitted_instagram:initial.submitted_instagram,
      submitted_email:null, privacy_notice_version:null, privacy_acknowledged_at:null,
    });
    expect(rpcCalls.some(row => row.name === 'record_client_privacy_acknowledgement')).toBe(false);
  });
});
