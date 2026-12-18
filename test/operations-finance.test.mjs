import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'acorn';
import { operationsDateRange, costRevision, retrieveStripeFees, parseArteloFinance, verifiedArteloMapping, reconcileOperations } from '../operations-finance.mjs';
import { handleOperationsAdmin } from '../operations-admin.mjs';
import { runOperationsWorkerOnce, runOperationsWorkerCli } from '../operations-worker.mjs';

const env = {APP_ENV:'test',STRIPE_SECRET_KEY:'rk_test_LOCAL_FIXTURE_ONLY',APP_URL:'https://fixture.example',PRINT_ADMIN_USER_IDS:'00000000-0000-4000-8000-000000000001'};
const payment = {order_id:randomUUID(),payment_intent_id:'pi_fixture',integration_key:'goodcompany',livemode:false,currency:'usd',settled_cents:12000,refunded_cents:0,created_at:'2026-12-05T00:00:00Z'};
function sdk() {
  const calls=[];
  const charge={id:'ch_fixture',payment_intent:'pi_fixture',livemode:false,currency:'usd',paid:true,captured:true,amount:12000,balance_transaction:'txn_charge'};
  return {calls,paymentIntents:{retrieve:async()=>({id:'pi_fixture',livemode:false,currency:'usd',status:'succeeded',amount_received:12000,latest_charge:charge})},
    refunds:{retrieve:async()=>({id:'re_fixture',livemode:false,currency:'usd',payment_intent:'pi_fixture',charge:'ch_fixture',status:'succeeded',amount:3000,balance_transaction:'txn_refund'})},
    balanceTransactions:{retrieve:async id=>{calls.push(id);return {id,source:id==='txn_charge'?'ch_fixture':'re_fixture',type:id==='txn_charge'?'charge':'refund',currency:'usd',fee:id==='txn_charge'?378:-40};}}};
}
function client({role='finance',user=env.PRINT_ADMIN_USER_IDS,data={},rpcResult={ok:true},roleError=null}={}) {
  const calls=[];
  return {calls,auth:{getUser:async()=>({data:{user:{id:user}},error:null})},
    from(table) { const query={select(){return query;},eq(){return query;},order(){return query;},limit(){return query;},
      maybeSingle:async()=>({data:table==='operations_admin_roles'?{role}:data[table]||null,error:table==='operations_admin_roles'?roleError:null}),
      then(resolve,reject){return Promise.resolve({data:data[table]||[],error:null}).then(resolve,reject);}};return query; },
    rpc:async(name,args)=>{calls.push({name,args});return {data:typeof rpcResult==='function'?rpcResult(name,args):rpcResult,error:null};}};
}
test('Stripe actual fees use bound balance transactions only, including negative refund fees',async()=>{
  const stripe=sdk(), p={...payment,refunded_cents:3000};
  const result=await retrieveStripeFees(stripe,p,[{status:'succeeded',external_id:'re_fixture',amount_cents:3000}],env);
  assert.equal(result.feeCents,338); assert.deepEqual(stripe.calls,['txn_charge','txn_refund']);
  await assert.rejects(retrieveStripeFees(stripe,{...p,livemode:true},[],env),/environment_mismatch/);
  await assert.rejects(retrieveStripeFees(stripe,{...p,integration_key:'another'},[],env),/environment_mismatch/);
  await assert.rejects(retrieveStripeFees(stripe,p,[],env),/cache_incomplete/);
  stripe.balanceTransactions.retrieve=async id=>({id,source:'ch_foreign',type:'charge',currency:'usd',fee:3});
  await assert.rejects(retrieveStripeFees(stripe,p,[],env),/transaction_mismatch/);
});
test('Artelo financial semantics have no guessed defaults and explicit mapping binds test/identity/currency',()=>{
  assert.throws(()=>verifiedArteloMapping(),/unverified/);
  const mapping={evidenceSha256:'a'.repeat(64),verifiedBy:'Fixture verifier',documentationUrl:'https://fixture.example/docs',disjointExpenses:true,excludesTax:true,actualNotRetailPrice:true,
    orderIdPath:'id',testOrderPath:'test',currencyPath:'currency',production:{path:'expenses.production',unit:'usd'},shipping:{path:'expenses.shipping',unit:'cents'}};
  const object={id:'supplier-fixture',test:false,currency:'usd',expenses:{production:'15.00123',shipping:700}};
  const finance=parseArteloFinance(object,mapping,'supplier-fixture',true);
  assert.equal(finance.productionCents,1500.123); assert.equal(finance.shippingCents,700);
  assert.throws(()=>parseArteloFinance({...object,test:true},mapping,'supplier-fixture',true),/binding_mismatch/);
  assert.throws(()=>parseArteloFinance({...object,currency:'eur'},mapping,'supplier-fixture',true),/binding_mismatch/);
  assert.throws(()=>verifiedArteloMapping({...mapping,disjointExpenses:false}),/unverified/);
});
test('UTC date validation, inclusive end and numeric subcent revisions',()=>{
  const range=operationsDateRange(new URLSearchParams({start:'2026-12-01',end:'2026-12-05'}),new Date('2026-12-06'));
  assert.equal(range.end_at,'2026-12-06T00:00:00.000Z');
  for (const dates of [{start:'2026-02-30',end:'2026-03-01'},{start:'2026-01-01',end:'2026-12-06'},{start:'2026-12-07',end:'2026-12-07'}]) assert.throws(()=>operationsDateRange(new URLSearchParams(dates),new Date('2026-12-06')),/invalid_date_range/);
  assert.equal(costRevision(payment,'storage',0.000123,'estimate',{}).entry.amount_cents,'0.000123');
});
test('bounded worker caches estimates and actual fees; inaccessible Artelo does not call/submit',async()=>{
  let supplierCalls=0;
  const c=client({data:{checkout_sessions:{commerce_cost_snapshot:{currency:'usd',productionCostCents:1500,supplierShippingCostCents:700,processorFeeCents:378,printPreparationCostCents:200}},print_preparation_jobs:[],refunds:[]},
    rpcResult:name=>name==='operations_claim_batch'?{token:randomUUID(),payments:[payment]}:null});
  const result=await reconcileOperations({client:c,stripe:sdk(),artelo:{orderStatus(){supplierCalls++;throw new Error();},submit(){throw new Error('never submit');}},env,limit:1});
  assert.equal(result.processed,1); assert.equal(supplierCalls,0);
  const commit=c.calls.find(c=>c.name==='operations_commit_batch');
  assert.ok(commit.args.entries.some(e=>e.entry.category==='stripe_fee'&&e.entry.basis==='actual'));
  assert.ok(commit.args.alerts.some(a=>a.code==='artelo-finance-unverified'&&a.active));
  assert.ok(commit.args.entries.every(e=>!['generation','validation'].includes(e.entry.category)));
});
test('operations worker defaults to finance even with communications disabled, and passes the existing supplier client',async()=>{
  const c=client({rpcResult:name=>name==='operations_claim_batch'?{token:randomUUID(),payments:[]}:null});
  const result=await runOperationsWorkerOnce({client:c,env,limit:1});
  assert.equal(result.finance.complete,true); assert.equal(result.finance.processed,0);
  assert.deepEqual(result.communications,{disabled:true,processed:0});
  assert.deepEqual(c.calls.map(c=>c.name),['operations_claim_batch','operations_commit_batch']);
  const artelo={mock:true}; let passed;
  await runOperationsWorkerOnce({client:c,stripe:sdk(),artelo,env,limit:2,reconcile:async options=>{passed=options;return {processed:0};}});
  assert.equal(passed.artelo,artelo); assert.equal(passed.limit,2);
});
test('invalid worker bounds reject before a claim; oversized database pages are not processed',async()=>{
  const c=client();
  for (const limit of [0,51,1.5,NaN]) {
    await assert.rejects(reconcileOperations({client:c,env,limit}),/batch_invalid/);
    await assert.rejects(runOperationsWorkerOnce({client:c,env,limit}),/batch_invalid/);
  }
  await assert.rejects(runOperationsWorkerOnce({client:c,env,maxJobs:101}),/batch_invalid/);
  assert.equal(c.calls.length,0);
  const oversized=client({rpcResult:()=>({token:randomUUID(),payments:[payment,payment]})});
  await assert.rejects(reconcileOperations({client:oversized,env,limit:1}),/batch_invalid/);
  assert.equal(oversized.calls.length,1);
});
test('run-once CLI reconciles without email, rejects unsafe environments before constructing clients, and sanitizes failures',async()=>{
  const cliEnv={...env,SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_SECRET_KEY:'local-fixture-only'};
  const logs=[],errors=[];
  const c=client({data:{print_preparation_jobs:[],refunds:[]},rpcResult:name=>name==='operations_claim_batch'?{token:randomUUID(),payments:[payment]}:null});
  assert.equal(await runOperationsWorkerCli({env:cliEnv,loadClients:async()=>({client:c,stripe:sdk(),artelo:{mock:true}}),log:v=>logs.push(v),error:v=>errors.push(v)}),0);
  assert.deepEqual(JSON.parse(logs[0]),{financeProcessed:1,financeBusy:false,financeComplete:false,processed:0,disabled:true});
  assert.equal(c.calls[0].name,'operations_refresh_alerts');
  assert.deepEqual(c.calls[0].args,{live:false});
  assert.ok(c.calls.find(c=>c.name==='operations_commit_batch').args.entries.some(e=>e.entry.category==='stripe_fee'&&e.entry.basis==='actual'));
  assert.doesNotMatch(logs[0],/pi_fixture|order_id|LOCAL_FIXTURE|local-fixture/);
  assert.equal(errors.length,0); let loaded=0;
  for (const unsafe of [{...cliEnv,STRIPE_SECRET_KEY:'rk_live_UNSAFE_FIXTURE_ONLY'},{...cliEnv,SUPABASE_URL:'https://production.supabase.co',SUPABASE_ENV:'production'}]) {
    assert.equal(await runOperationsWorkerCli({env:unsafe,loadClients:async()=>{loaded++;},error:v=>errors.push(v)}),1);
  }
  assert.equal(loaded,0);
  assert.equal(await runOperationsWorkerCli({env:cliEnv,loadClients:async()=>{throw new Error('secret-provider-response');},error:v=>errors.push(v)}),1);
  assert.deepEqual(errors,Array(3).fill('Operations worker failed.'));
});
test('admin requires verified Supabase identity, allowlist, persisted role, same-origin and integer advertising cents',async()=>{
  const response={setHeader(){}}; let output;
  const deps=c=>({client:c,env,readBody:async req=>req.body,sendJson:(_r,_s,data)=>{output=data;},limit:async()=>{}});
  const req=(method,body,origin=env.APP_URL)=>({method,body:JSON.stringify(body),headers:{authorization:'Bearer fixture.token',origin}});
  const url=path=>new URL(env.APP_URL+'/api/admin/operations'+path);
  assert.equal(await handleOperationsAdmin(req('GET'),response,new URL(env.APP_URL+'/unrelated'),deps(client())),false);
  await assert.rejects(handleOperationsAdmin(req('GET'),response,url(''),deps(client({user:randomUUID()}))),/access required/);
  await assert.rejects(handleOperationsAdmin(req('GET'),response,url(''),deps(client({roleError:{code:'PGRST205'}}))),/database setup is incomplete/);
  await assert.rejects(handleOperationsAdmin(req('GET'),response,url(''),deps(client({role:'owner'}))),/role required/);
  const c=client();
  await assert.rejects(handleOperationsAdmin(req('POST',{requestId:randomUUID()},'https://foreign.example'),response,url('/resync'),deps(c)),/Same-origin/);
  assert.equal(c.calls.length,0);
  await assert.rejects(handleOperationsAdmin(req('POST',{requestId:randomUUID()}),response,url('/resync'),deps(client({role:'reader'}))),/mutation permission/);
  const input={requestId:randomUUID(),amountCents:500,currency:'usd',date:'2026-12-05',campaign:'Fixture',reason:'Receipt'};
  await assert.rejects(handleOperationsAdmin(req('POST',{...input,amountCents:1.5}),response,url('/advertising'),deps(c)),/integer cents/);
  await assert.rejects(handleOperationsAdmin(req('POST',input),response,url('/advertising'),deps(client({role:'operator'}))),/Finance role/);
  await handleOperationsAdmin(req('POST',{...input,livemode:true}),response,url('/advertising'),deps(c));
  assert.equal(c.calls.at(-1).args.input.livemode,false); assert.equal(output.ok,true);
  const never=new Proxy({}, {get(){throw new Error('dashboard must not access Stripe');}});
  await handleOperationsAdmin(req('GET'),response,url('?start=2026-12-05&end=2026-12-06'),{...deps(c),stripe:never});
});
test('admin browser script parses, contains no credential inputs or fake metrics',async()=>{
  const script=await readFile(new URL('../operations-admin.js',import.meta.url),'utf8');
  parse(script,{ecmaVersion:'latest'});
  const html=await readFile(new URL('../operations-admin.html',import.meta.url),'utf8');
  assert.doesNotMatch(script,/innerHTML|Math\.random|localStorage/);
  assert.doesNotMatch(html,/type="password"/);
  // Simplified menu: Overview, Orders (with a needs-you count) and the storefront.
  assert.match(html,/>Overview<\/a>/); assert.match(html,/>Orders<span class="nav-count"/); assert.match(html,/>Storefront ↗<\/a>/);
  for (const label of ['Artwork','Costs & profitability','Tools']) assert.doesNotMatch(html,new RegExp('>'+label+'</a>'));
  assert.match(html,/href="\/admin" aria-current="page"/);
  assert.doesNotMatch(html,/Customers · P1|Catalog · P1|Connect signed-in account/);
  assert.match(html,/Average order value is merchandise revenue/);
  assert.match(script,/Average order value/);
  assert.match(script,/autoConnect/);
  assert.match(script,/alertLabels/);
  assert.doesNotMatch(script,/Net revenue AOV/);
  for (const link of html.matchAll(/<a\b[^>]*href="https:[^"]*"[^>]*>/g)) assert.match(link[0],/rel="noopener noreferrer"/);
  const page=await readFile(new URL('../app/admin/page.tsx',import.meta.url),'utf8');
  assert.match(page,/import 'server-only'/); assert.match(page,/operations-admin\.html/);
  assert.match(page,/body\.replace\(/); assert.match(page,/src="\/operations-admin\.js" strategy="afterInteractive"/);
  assert.match(page,/index: false, follow: false/); assert.doesNotMatch(page,/operations_dashboard|SUPABASE_SECRET|STRIPE_SECRET/);
});