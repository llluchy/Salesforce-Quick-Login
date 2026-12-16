import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

test('isolated rollout, time boundaries, consent and cleanup protections', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  const id = '00000000-0000-4000-8000-000000000001'
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as 'select ''${id}''::uuid';
    create table auth.users(id uuid primary key,created_at timestamptz,email text);
    insert into auth.users values ('${id}',now()-interval '1 year','test@example.org');
    create function touch_updated_at() returns trigger language plpgsql as 'begin return new; end';
    create table user_billing(user_id uuid primary key,is_paid boolean default false,stripe_checkout_session_id text,
       stripe_customer_id text,paid_at timestamptz,unpaid_grace_expires_at timestamptz,unpaid_purged_at timestamptz,deactivate_purged_at timestamptz);
    insert into user_billing(user_id) values ('${id}');
    create table groups(user_id uuid); create table environments(user_id uuid);
    create table env_shares(owner_user_id uuid); create table login_logs(user_id uuid);
    create function admin_manual_purge_user_data(uuid) returns jsonb language sql as 'select jsonb_build_object(''ok'',true)';
  `)
  for (const name of ['revoke_payment_from_stripe','saved_soql_queries','operations_v2']) {
    await db.exec(readFileSync(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8'))
  }
  const scalar = async (q, args=[]) => (await db.query('select '+q+' as value',args)).rows[0].value
  const admin = (action,p={}) => scalar('sfql_admin($1,$2,$3)',[id,action,JSON.stringify(p)])
  const status = () => scalar('sfql_status()')
  const settings = await admin('settings')
  const config = {...settings.config,mode:'survey',planned:'2000-01-01T00:00:00Z'}
  const publish = async c => admin('publish',{config:c,revision:(await status()).revision})
  assert.equal((await status()).state,'free')
  await publish(config)
  await scalar("sfql_respond('survey','deactivate',2)")
  await scalar("sfql_respond('survey','continue',2)")
  assert.equal((await status()).choice,'continue')
  assert.equal((await status()).state,'survey')
  await assert.rejects(publish({...config,mode:'scheduled'}),/future_date/)
  await publish({...config,mode:'scheduled',planned:'2099-01-01T00:00:00Z'})
  assert.equal((await status()).state,'scheduled')
  const messages=Object.fromEntries(['en','ja','zh-CN'].map(l=>[l,{agreement:l}]))
  await publish({...config,mode:'paid',agreement:1,required:true,messages})
  assert.equal((await status()).needsAgreement,true)
  await scalar("sfql_respond('agreement','en',4)")
  assert.equal((await status()).needsAgreement,false)
  assert.equal((await status()).state,'frozen')
  const confirm={uid:id,confirm_phrase:'DELETE',confirm_email:'test@example.org'}
  await assert.rejects(admin('cleanup',confirm),/protected_account/)
  const preview={start:'2027-01-01T00:00:00Z',mode:'paid',days:7,paid:false}
  for(const [now,expected] of [['2027-01-07T23:59:59Z','frozen'],['2027-01-08T00:00:00Z','expired']]){
    await admin('preview',{uid:id,config:{...preview,now}})
    assert.equal((await status()).state,expected)
    assert.equal(await scalar('sfql_begin_checkout()'),false)
  }
  await admin('end_preview',{uid:id})
  assert.equal((await admin('detail',{uid:id})).state,'frozen')
  await db.exec("update sfql_ops.release set config=config||jsonb_build_object('start',now()-interval '8 days') where revision=4")
  assert.equal((await status()).state,'expired')
  await db.exec("update user_billing set is_paid=true,stripe_checkout_session_id='cs_test_1'")
  assert.equal((await status()).paid,false)
  await db.exec("update user_billing set stripe_checkout_session_id='cs_live_1'")
  assert.equal((await status()).state,'paid')
  await assert.rejects(admin('cleanup',confirm),/protected_account/)
  await db.exec('update user_billing set is_paid=false')
  assert.equal(await scalar('sfql_begin_checkout()'),true)
  await assert.rejects(admin('cleanup',confirm),/protected_account/)
  await db.exec('delete from sfql_ops.checkout_hold')
  assert.equal((await admin('cleanup',confirm)).ok,true)
  await db.exec("update auth.users set created_at=now()")
  assert.equal((await status()).state,'new')
  const event = (e) => scalar('sfql_payment_event($1)',[JSON.stringify({
    uid:id,kind:'checkout.session.completed',amount:500,currency:'cny',created:1800000000,
    live:true,intent:'pi1',session:'cs_live_first',...e
  })])
  assert.equal(await event({id:'test',live:false}),false)
  assert.equal(await event({id:'first'}),true)
  assert.equal(await event({id:'first'}),false)
  assert.equal((await admin('statuses',{ids:[id]}))[id].state,'paid')
  assert.equal(await event({id:'refund',kind:'charge.refunded'}),true)
  assert.equal(await event({id:'second',session:'cs_live_second',intent:'pi2'}),true)
  assert.equal(await event({id:'late',kind:'refund.created'}),false)
  assert.equal((await status()).state,'paid')
  assert.equal((await admin('settings')).stats.paid,1)
  await db.exec('set role authenticated')
  await assert.rejects(admin('settings'),/permission denied/)
  await assert.rejects(db.query('select * from sfql_ops.events'),/permission denied/)
})
