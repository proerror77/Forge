import assert from 'node:assert/strict';
import { companyPublicationCatalogPrivileges, mountCompanyCatalogProbe } from '../deploy/mdn-company-catalog-probe.mjs';
import { bindCompanyReleaseEvaluation, evaluationDigest, mountCompanyReleaseEvaluation } from '../deploy/mdn-company-release-evaluation.mjs';
import { prepareBackup } from './prepare-mdn-test-backup.mjs';
import { execFile } from 'node:child_process';
import { createServer, request as forwardHttp } from 'node:http';
import { once } from 'node:events';
import { chmod, copyFile, readFile, realpath, mkdir, readdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [oldEngine, engine, sdkDist, oldManifest, liveManifest, oldPackage, candidateManifest, candidatePackage, overlayPath, fixture, source, runnerSource] = process.argv.slice(2);
const url = process.env.MDN_TEST_DATABASE_URL;
assert.equal(new URL(url).hostname, '127.0.0.1');
assert.equal(new URL(url).password, 'synthetic-only');
assert.notEqual(new URL(url).port, '5439');
const load = (root, path) => import(pathToFileURL(join(root,path)));
const modules = async root => Object.assign({}, ...await Promise.all([
  'runtime/database','runtime/metadata','runtime/access','runtime/installation','runtime/solution-packages',
  'runtime/objects','runtime/owner-isolation','runtime/open-installation','runtime/implementation','runtime/solution-views','runtime/upgrade','core/config',
].map(p => load(root,'packages/'+p+'.js')).concat(load(root,'apps/gateway/host.js'))));
const base = await modules(oldEngine);
const head = await modules(engine);
const evaluationModules = Object.assign({}, ...await Promise.all([
  'runtime/runtime-id', 'runtime/candidate-bundles', 'runtime/scenario-evaluation', 'runtime/object-sets',
].map(path => load(engine, 'packages/' + path + '.js'))));
const { OntologyClient, OntologyHttpError } = await load(sdkDist, 'packages/sdk/client.js').catch(() => load(sdkDist, 'client.js'));
const json = async p => JSON.parse(await readFile(p,'utf8'));
const [old, live, candidate, headLive, headCandidate, oldPkg, candidatePkg, overlay] = await Promise.all([
  base.loadInstallation(oldManifest), base.loadInstallation(liveManifest), base.loadInstallation(candidateManifest),
  head.loadInstallation(liveManifest), head.loadInstallation(candidateManifest), json(oldPackage), json(candidatePackage), json(overlayPath),
]);
const residentProof = head.packageSolution({solutionId:oldPkg.solutionId,version:'0.8.1',description:'Verified isolated resident definition',
  ontologyPackage:await json(join(liveManifest,'../ontology.json')),parameters:oldPkg.parameters});
const id = 'MDNCompany';
const missingNativeEvidence = process.env.MDN_TEST_RELEASE_EVIDENCE_MISSING === '1';
const guardedEvaluation = process.env.MDN_TEST_RELEASE_POLICY === '1';
const recoveryMode = process.env.MDN_TEST_PREACTIVATION_RECOVERY;
const recoveryExtension = recoveryMode && (await import(pathToFileURL(
  resolve(process.env.MDN_TEST_PREPARED_RECOVERY_EXTENSION),
))).withPreparedSolutionRecovery;
const driftCase = process.env.MDN_TEST_RELEASE_EVIDENCE_DRIFT;
const principal = {owner:'isolated-alignment-owner',scopes:['ontology:read','ontology:write']};
const token = 'synthetic-alignment-worker-token';
const schema = 'eigos_v030';
const oldCore = base.implementationDigest(), newCore = head.implementationDigest();
assert.notEqual(oldCore,newCore);
const runtimeRole='runtime_'+randomUUID().replaceAll('-','').slice(0,15);
const catalogRole='catalog_'+randomUUID().replaceAll('-','').slice(0,15);
const baseDb = new base.Database(url,schema,old.runtimeId(oldCore));
const baseMeta = new base.Metadata(baseDb,id);
const storage = join(fixture,'snapshots');
await mkdir(storage);
const opts = {dataConnections:{allowedInputRoots:[fixture],snapshotStorageRoot:storage}};
const configFile = join(fixture,'tokens.json'), gatewayFile = join(fixture,'company-tokens.json');
const omcpToken = 'synthetic-omcp-alignment-token';
await writeFile(configFile,JSON.stringify({tokens:{operator:{token:omcpToken,role:'operator',ontologies:['company']}}}));
await writeFile(gatewayFile,JSON.stringify({tokens:{operator:{token}}}));
const servers = [], gateways = [], pools = [baseDb];
let failCandidateGate = false;
let failPreviousGate = false;
let failUnknownRollback = false;
let losePrepareResponse = false;
let upgradePrepares = 0;
let rollbackPrepares = 0;
const activations = [];
const beforeActivation = {candidate:null, previous:null};
const http = async (api, db, installation, {readOnly=false, catalog=process.env.FOUNDRY_CATALOG_ROLE??null, candidate=false,
  plan, manifestPath, withRecovery=true}={}) => {
  const config = api.readConfig({DATABASE_URL:url,EIGOS_AUTH_MODE:'development',EIGOS_DEV_TOKEN:token,PUBLIC_URL:'http://127.0.0.1'});
  const verifyToken = async value => {
    assert.equal(value,token);
    return readOnly ? {...principal,scopes:['ontology:read']} : principal;
  };
  const evidence = plan ? await bindCompanyReleaseEvaluation({ installation, manifestPath, db, coreDigest:newCore,
    computeRuntimeId:evaluationModules.computeOntologyRuntimeId }) : null;
  let bindings = evidence?.capabilities ?? installation.assemble(db);
  if (recoveryExtension && evidence && withRecovery) {
    bindings = await recoveryExtension(bindings,{engineRoot:engine,engineCoreDigest:newCore,
      scope:{ontology:id,owner:principal.owner,customerId:overlay.customerId,solutionId:oldPkg.solutionId},
      dataConnections:opts.dataConnections});
  }
  const host = api.createHostApp(config,db,bindings,id,verifyToken,undefined,opts);
  const {app} = host;
  let sdk;
  mountCompanyCatalogProbe(app,{db,token,catalogRole:catalog});
  if (plan) mountCompanyReleaseEvaluation(app,{db,host,evidence,verifyToken,token,runtimeId:installation.runtimeId(newCore),
    plan,nativeService:(name,input)=>sdk.service(name,input),...head,...evaluationModules});
  const server = createServer((req,res)=>{
    if (recoveryMode && ['/ontology/services/activate_solution_upgrade',
      '/ontology/services/activate_prepared_solution_recovery'].includes(req.url)) activations.push(req.url.split('/').at(-1));
    if (recoveryMode && req.url === '/ontology/services/prepare_solution_upgrade') {
      upgradePrepares++;
      if (losePrepareResponse) {
        const end = res.end.bind(res);
        res.end = (...args) => {
          if (res.statusCode >= 400) return end(...args);
          if (recoveryMode === 'timeout') return res;
          res.destroy();
          return res;
        };
      }
    }
    if (recoveryMode && req.url === '/ontology/services/prepare_solution_rollback') {
      rollbackPrepares++;
      const end = res.end.bind(res);
      res.end = (...args) => {
        setTimeout(() => end(...args), 5500);
        return res;
      };
    }
    if((candidate ? failCandidateGate : failPreviousGate) && req.url==='/ontology/services/evaluate_bundle_gate'){
      if (candidate) failCandidateGate=false;
      else failPreviousGate=false;
      req.resume();
      res.writeHead(503,{'content-type':'application/json'}).end('{}');
    } else if (!candidate && failUnknownRollback && req.url==='/ontology/services/activate_solution_upgrade') {
      failUnknownRollback = false;
      req.resume();
      res.writeHead(409,{'content-type':'application/json'}).end('{"error":"Unclassified synthetic conflict"}');
    } else if (req.url==='/ontology/services/activate_solution_upgrade' && beforeActivation[candidate?'candidate':'previous']) {
      const slot = candidate?'candidate':'previous';
      const mutate = beforeActivation[slot];
      beforeActivation[slot] = null;
      void mutate().then(()=>app(req,res),error=>res.writeHead(500).end(error.message));
    } else app(req,res);
  }).listen(0,'127.0.0.1');
  servers.push(server);
  await once(server,'listening');
  const testUrl='http://127.0.0.1:'+server.address().port;
  sdk = Object.assign(new OntologyClient({baseUrl:testUrl,token,ontology:id}),{testUrl});
  return sdk;
};
const code = (status,part) => e => e instanceof OntologyHttpError && e.status===status && (!part || e.message.includes(part));
const ref = (type,id) => ({type,id});
const org = ref('Organization','isolated-existing-org'), asset = ref('Asset','isolated-asset');
const date = '2026-12-04T00:00:00Z';
acceptance: try {
  await baseDb.initialize();
  await base.setGrants(baseDb,principal.owner,[...base.businessGrants(candidate.model),
    {resource:id,permission:'manage_definition'},{resource:id,permission:'edit_definition'}]);
  const baseAccess = await base.Access.load(baseDb,principal);
  const legacyInstaller = new base.SolutionInstaller(baseDb,opts);
  const anchor = (await legacyInstaller.install(baseAccess,baseMeta,old.assemble(baseDb),baseAccess,oldPkg,overlay)).installation;
  baseDb.setOntologyRuntimeId(id,live.runtimeId(oldCore));
  const actual = await baseMeta.publish(live.model.document,live.assemble(baseDb),baseAccess);
  const baselineGraph = new base.Objects(baseDb,actual,baseAccess);
  await baselineGraph.create(org,{id:org.id,name:'Retained synthetic organization',orgRole:'internal'});
  await baselineGraph.ingestBatch([{ref:asset,properties:{id:asset.id,name:'Synthetic asset',assetKind:'sales_collateral',
    version:'1',reuseScope:'client_reusable',status:'active',sourceSystem:'forge_sales_repo',sourceId:asset.id,
    sourceVersion:'fixture-1',occurredAt:date}}],'SalesAssetSource');
  await baselineGraph.edit(asset,(await baselineGraph.read(asset)).revision,{occurredAt:'2026-12-03T00:00:00Z'});
  await base.saveWorkshopView(baseDb,baseAccess,actual,{id:'isolated-other-solution',title:'Unrelated Workshop views',
    version:'1.0.0',views:[{id:'org-view',title:'Organizations',kind:'list',objectType:'Organization',columns:['name']}]});
  const other = (await legacyInstaller.listInstallations(baseAccess)).find(row=>row.solutionId==='isolated-other-solution');
  assert.ok(other);
  const baseSdk = await http(base,baseDb,live);
  const person = ref('Person','person-fixture'), deal = ref('Opportunity','deal-fixture');
  await baselineGraph.create(person,{id:person.id,name:'Synthetic owner'});
  await baseSdk.apply({action:'RecordOpportunity',requestId:randomUUID(),input:{
    id:deal.id,name:'Synthetic deal',stage:'lead',ownerPerson:person,organization:org,
  }});
  const workflow=await baseSdk.service('save_workflow',{name:'Isolation rule workflow',steps:[{name:'change',action:'UpdateOrganizationProfile',
    input:{organization:{object:true},expectedRevision:{property:'$revision'},name:{literal:'synthetic value'}}}]});
  await baseSdk.service('publish_workflow',{id:workflow.id,revision:workflow.revision,targetType:'Organization'});
  const priorRule=await baseSdk.service('save_rule',{name:'isolation-baseline-rule',workflow:workflow.id,enabled:true,
    query:{type:'Organization',where:{name:'unused fixture match'}}});
  const ruleSnapshot=async sdk=>(await sdk.service('rules',{})).items.find(rule=>rule.id===priorRule.id);
  const beforeRule=await ruleSnapshot(baseSdk);
  await assert.rejects(baseSdk.prepareSolutionUpgrade({package:candidatePkg,overlay}), code(409,'Live Ontology no longer matches'));
  await assert.rejects(legacyInstaller.reconcileLegacyInstall(baseAccess,baseMeta,live.assemble(baseDb),baseAccess,residentProof,overlay,actual.release),
    /already published/);
  assert.equal((await baseMeta.active()).release,actual.release);

  const postgres = new head.Database(url,schema,headLive.runtimeId(newCore));
  pools.push(postgres);
  const requiredCatalog = structuredClone(companyPublicationCatalogPrivileges);
  if (guardedEvaluation) for (const table of [
    'objects','links','source_values','object_edits','edit_policies','object_sets','scenario_evaluation_suites',
    'semantic_indexes','semantic_vectors','time_series_points','edit_history','link_history','change_commits','change_journal',
    'security_epoch','bundle_evaluation_policy','release_evaluation_policy','candidate_bundles','candidate_bundle_evaluations',
  ]) {
    const privileges = new Set(requiredCatalog[table] ?? []);
    privileges.add('SELECT');
    if (!['UPDATE','DELETE','TRUNCATE'].some(privilege=>privileges.has(privilege))) privileges.add('UPDATE');
    requiredCatalog[table]=[...privileges];
  }
  const grantCatalog = async role => {
    for (const [table, privileges] of Object.entries(requiredCatalog)) {
      await baseDb.query(`GRANT ${privileges.join(', ')} ON ${baseDb.schema}.${table} TO ${role}`);
    }
  };
  if(process.env.ALLOW_SYNTHETIC_ROLE_ISOLATION==='1') {
    await base.installOwnerIsolation(baseDb);
    await baseDb.query(`CREATE ROLE ${runtimeRole} LOGIN NOINHERIT PASSWORD 'synthetic-only';
      CREATE ROLE ${catalogRole} NOLOGIN BYPASSRLS; GRANT ${catalogRole} TO ${runtimeRole};
      GRANT USAGE ON SCHEMA ${baseDb.schema} TO ${runtimeRole},${catalogRole};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${baseDb.schema} TO ${runtimeRole};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${baseDb.schema} TO ${runtimeRole}`);
  }
  const schemaChange = await head.upgradePublicationStorage(postgres);
  const useRoles = process.env.ALLOW_SYNTHETIC_ROLE_ISOLATION==='1';
  const tenantUrl = new URL(url);
  if(useRoles) {
    await grantCatalog(catalogRole);
    tenantUrl.username = runtimeRole;
    process.env.FOUNDRY_CATALOG_ROLE=catalogRole;
  }
  const db = new head.Database(tenantUrl.href,schema,headLive.runtimeId(newCore),undefined,useRoles);
  const read = new head.Database(url,schema,headLive.runtimeId(newCore));
  pools.push(db,read);
  if(useRoles) assert.equal((await db.query('SELECT row_security_active($1::regclass) AS active',[db.schema+'.objects'])).rows[0].active,true);
  const rw = await head.Access.load(db,principal);
  const ro = await head.Access.load(read,principal);
  const metadata = new head.Metadata(db,id), independent = new head.Metadata(read,id);
  const {rows:[catalogFlags]}=await baseDb.query(
    'SELECT rolsuper,rolcanlogin FROM pg_roles WHERE rolname=$1',[catalogRole]);
  assert.deepEqual(catalogFlags,{rolsuper:false,rolcanlogin:false});
  const {rows:catalogAcl}=await baseDb.query(`SELECT table_name,privilege_type
    FROM information_schema.table_privileges WHERE table_schema=$1 AND grantee=$2
    ORDER BY table_name,privilege_type`,[db.rawSchema,catalogRole]);
  const expectedAcl=Object.entries(requiredCatalog).flatMap(([table,privileges])=>
    privileges.map(privilege=>[table,privilege].join(':'))).sort();
  assert.deepEqual(catalogAcl.map(row=>[row.table_name,row.privilege_type].join(':')).sort(),expectedAcl);
  await assert.rejects(head.checkInstallation(headLive,metadata,headLive.assemble(db)),/does not match this runtime/);
  assert.equal(useRoles,true);
  assert.equal(schemaChange.mode,'online');
  const unboundApi = await http(head,db,headLive);
  let plan;
  if (guardedEvaluation || missingNativeEvidence) {
    const setName = 'Synthetic rollout evaluation';
    const set = await unboundApi.service('save_set',{ requestId:randomUUID(), name:setName, mode:'dynamic',
      set:{op:'query',query:{type:'Organization',where:{}}} });
    const {rows:[savedSet]}=await baseDb.query(`SELECT expression FROM ${db.schema}.object_sets WHERE id=$1`,[set.id]);
    const suites = [];
    for (const [name,fn,path] of [
      ['MDN_Q4_Operating_Plan_Evaluation_Suite','ListAttentionCommitments',['count']],
      ['MDN_SEO_GEO_Evaluation_Suite','GetSeoGeoOpsOverview',['kpis','totalWebPages']],
    ]) {
      const suite = await unboundApi.service('save_evaluation_suite',{ requestId:randomUUID(), name, machinerySet:set.id,
        trial:{cases:[{name:'SyntheticEvidence',inputs:{},evidence:[{object:org,revision:(await baselineGraph.read(org)).revision}]}],
          variants:['First','Second'].map(variant=>({name:variant,steps:[{
            kind:'check',name:'VerifyFixture',function:fn,path,input:{},equals:0,
          }]})),metrics:[{name:'ComputedCount',function:fn,path,input:{}}]} });
      const {rows:[savedSuite]}=await baseDb.query(`SELECT body FROM ${db.schema}.scenario_evaluation_suites WHERE id=$1`,[suite.id]);
      suites.push({name,id:suite.id,revision:suite.revision,trialDigest:evaluationDigest(savedSuite.body),
        setId:set.id,setRevision:set.revision,setDigest:evaluationDigest(savedSet.expression)});
    }
    if (driftCase === 'machinery') {
      const historicalExpression={op:'union',sets:[savedSet.expression,{op:'machinery',analysis:{}}]};
      await baseDb.query(`UPDATE ${db.schema}.object_sets SET expression=$2 WHERE id=$1`,[set.id,JSON.stringify(historicalExpression)]);
      for (const suite of suites) suite.setDigest=evaluationDigest(historicalExpression);
    }
    plan={owner:principal.owner,customerId:overlay.customerId,dataBasis:'current-projection',suites};
  }
  const previousApi=plan?await http(head,db,headLive,{plan,manifestPath:liveManifest}):unboundApi, reader=previousApi;
  const candidateDb=new head.Database(tenantUrl.href,schema,headCandidate.runtimeId(newCore),undefined,useRoles);
  pools.push(candidateDb);
  const candidateApi=await http(head,candidateDb,headCandidate,{candidate:true,plan,manifestPath:candidateManifest});
  const residentRoot=join(fixture,'resident');
  const oldSlot=join(fixture,'old-slot');
  const state=join(fixture,'state');
  const activeSlot=join(fixture,'active');
  const previousUmask=process.umask(0o022);
  try {
    await mkdir(state,{mode:0o700});
  } finally {
    process.umask(previousUmask);
  }
  assert.equal((await stat(state)).mode & 0o777,0o700);
  await Promise.all([mkdir(residentRoot,{mode:0o700}),mkdir(join(oldSlot,'installation'),{recursive:true})]);
  for(const file of ['installation.json','ontology.json','implementation.mjs']) {
    await copyFile(join(liveManifest,'..',file),join(oldSlot,'installation',file));
  }
  await symlink(oldSlot,activeSlot);
  const executable=join(residentRoot,'runner.mjs'), config=join(residentRoot,'mdn-company-apollo-rollout.config.json');
  await copyFile(runnerSource,executable);
  const writeJson = (file,value)=>writeFile(file,JSON.stringify(value));
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const fileHash=async path=>hash(await readFile(path));
  const proofPath=join(fixture,'resident-proof.json');
  await writeJson(proofPath,residentProof);
  const implPath=join(candidateManifest,'..','implementation.mjs');
  const runtimePath=join(fixture,'signed-runtime.json');
  const runtimeFiles={
    'runtime/mcp-permissions-matrix.json':'mdn-foundry/pa/mcp-permissions-matrix.json',
    'runtime/lib/atomic-store.mjs':'mdn-foundry/deploy/lib/atomic-store.mjs',
    'runtime/lib/contact-routing-vault.mjs':'mdn-foundry/deploy/lib/contact-routing-vault.mjs',
    'runtime/sync/collector-receipt.mjs':'mdn-foundry/sync/collector-receipt.mjs',
    'runtime/sync/comm-archive-suppression.mjs':'mdn-foundry/sync/comm-archive-suppression.mjs',
    'runtime/sync/collect-comm-intake.mjs':'mdn-foundry/sync/collect-comm-intake.mjs',
    'runtime/sync/unified-channel-bus.mjs':'mdn-foundry/sync/unified-channel-bus.mjs',
    'runtime/sync/foundry-pipeline-trigger.mjs':'mdn-foundry/sync/foundry-pipeline-trigger.mjs',
    'runtime/sync/pii-sanitizer.mjs':'mdn-foundry/sync/pii-sanitizer.mjs',
    'runtime/sync/personal-intake-action.mjs':'mdn-foundry/sync/personal-intake-action.mjs',
    'runtime/sync/wechat-fts-fallback.mjs':'mdn-foundry/sync/wechat-fts-fallback.mjs',
    'runtime/sync/organization-names.mjs':'mdn-foundry/sync/organization-names.mjs',
    'runtime/sync/route-dual-intake.mjs':'mdn-foundry/sync/route-dual-intake.mjs',
    'runtime/sync/wechat-itinerary.mjs':'mdn-foundry/sync/wechat-itinerary.mjs',
    'runtime/sync/wechat-itinerary-ocr.swift':'mdn-foundry/sync/wechat-itinerary-ocr.swift',
    'runtime/sync/extract-pipeline-inputs.mjs':'mdn-foundry/sync/extract-pipeline-inputs.mjs',
    'omcp/runtime/gateway.mjs':'mdn-mcp/gateway.mjs','omcp/runtime/app-scopes.json':'mdn-mcp/app-scopes.json',
    'omcp/runtime/oauth21.mjs':'mdn-mcp/oauth21.mjs',
  };
  await mkdir(join(oldSlot,'omcp/runtime'),{recursive:true});
  for(const [key,path] of Object.entries(runtimeFiles).filter(([key])=>key.startsWith('omcp/'))) {
    await copyFile(join(source,path),join(oldSlot,key));
  }
  const map = Object.fromEntries(await Promise.all(Object.entries(runtimeFiles).map(async ([key,path])=>[key,(await readFile(join(source,path))).toString('base64')])));
  await writeJson(runtimePath,{format:'mdn-company-runtime-files-v1',overlaySha256:await fileHash(overlayPath),files:map});
  let residentUpstream=baseSdk.testUrl, omcpUpstream;
  const proxy=async current=>{
    const server=createServer((req,res)=>{
      const upstream=forwardHttp(current()+req.url,{method:req.method,headers:{...req.headers,host:new URL(current()).host}},response=>{
        res.writeHead(response.statusCode,response.headers);response.pipe(res);
      });
      upstream.on('error',()=>res.writeHead(503).end());
      req.pipe(upstream);
    }).listen(0,'127.0.0.1');
    servers.push(server);
    await once(server,'listening');
    return 'http://127.0.0.1:'+server.address().port;
  };
  const residentOrigin=await proxy(()=>residentUpstream);
  const snapshot=async (slot, buildDb, install, {oldEngine=false}={})=>{
    if(!oldEngine) await head.checkInstallation(install,new head.Metadata(buildDb,id),install.assemble(buildDb));
    const api=oldEngine?baseSdk:await http(head,buildDb,install);
    residentUpstream=api.testUrl;
    const installedOmcp = await import(pathToFileURL(join(slot,'omcp/runtime/gateway.mjs')));
    const gateway=installedOmcp.createGatewayServer({env:{},port:0,homeDir:fixture,tokensFile:configFile,companyTokensFile:gatewayFile,
      companyOntologyFile:join(slot,'installation/ontology.json'),personalOntologyFile:join(fixture,'personal/ontology.json'),
      companyMcpUrl:residentOrigin+'/mcp',companyHealthUrl:residentOrigin+'/health',auditLogger:()=>{},warnLogger:()=>{}});
    gateways.push(gateway);
    const {port}=await gateway.listen();
    omcpUpstream='http://127.0.0.1:'+port;
  };
  await snapshot(oldSlot,baseDb,live,{oldEngine:true});
  const omcpOrigin=await proxy(()=>omcpUpstream);
  let failRestart = true;
  let restartCount = 0;
  const control=createServer(async (req,res)=>{
    assert.equal(req.method,'POST');
    let body='';
    for await(const chunk of req)body+=chunk;
    const slot=JSON.parse(body).slot;
    try {
      restartCount++;
      if(slot!==oldSlot && failRestart) {
        failRestart=false;
        res.writeHead(503).end('injected restart fault');
        return;
      }
      const manifest=join(slot,'installation/installation.json');
      const installed=await head.loadInstallation(manifest);
      await snapshot(slot,slot===oldSlot?db:candidateDb,installed);
      res.writeHead(200).end('ready');
    } catch(error) {res.writeHead(500).end(error.message);}
  }).listen(0,'127.0.0.1');
  servers.push(control);
  await once(control,'listening');
  const restartCommand=join(residentRoot,'restart.mjs');
  await writeFile(restartCommand,`#!${process.execPath}\nconst r=await fetch('http://127.0.0.1:${control.address().port}',{method:'POST',body:JSON.stringify({slot:process.argv[2]})}); if(!r.ok) throw new Error(await r.text());\n`,{mode:0o700});
  const residentTokenFile=join(residentRoot,'foundry-token'),omcpTokenFile=join(residentRoot,'omcp-token');
  await Promise.all([writeFile(residentTokenFile,token,{mode:0o600}),writeFile(omcpTokenFile,omcpToken,{mode:0o600})]);
  const identity={solutionId:oldPkg.solutionId,ontologyId:id,customerId:overlay.customerId,owner:principal.owner,installationId:anchor.id,organizationId:null};
  await writeJson(config,{protocol:'mdn-company-rollout-v1',isolated:true,target:'isolated-fixture',identity,residentOrigin,omcpOrigin,
    previousMaintenanceOrigin:previousApi.testUrl,candidateMaintenanceOrigin:candidateApi.testUrl,maintenanceOrigin:reader.testUrl,
    residentTokenFile,omcpTokenFile,activeSlot,previousSlot:oldSlot,stateDirectory:state,restartCommand,runtimeFiles:Object.keys(runtimeFiles)});
  const expected={version:'0.8.3',packageDigest:candidatePkg.packageDigest,definitionDigest:headCandidate.model.digest,
    implementationDigest:await fileHash(implPath),runtimeId:headCandidate.runtimeId(newCore),runtimeSha256:await fileHash(runtimePath)};
  const alignmentProof={path:proofPath,sha256:await fileHash(proofPath),packageDigest:residentProof.packageDigest,
    rollbackRuntimeId:headLive.runtimeId(newCore),implementationDigest:await fileHash(join(oldSlot,'installation/implementation.mjs'))};
  const payload={protocol:'mdn-company-rollout-v1',target:'isolated-fixture',digest:hash('isolated archive 1'),identity,expected,
    packagePath:candidatePackage,implementationPath:implPath,runtimePath,overlayPath,rollback:false,alignmentProof,
    maintenance:{origin:reader.testUrl}};
  const residentHealth=()=>fetch(residentOrigin+'/health').then(r=>r.json());
  const gatewayHealth=()=>fetch(omcpOrigin+'/health?fresh=1',{headers:{authorization:'Bearer '+omcpToken}}).then(r=>r.json());
  async function currentBaseline() {
    const [health, gateway, receipts]=await Promise.all([residentHealth(),gatewayHealth(),
      reader.service('list_solution_installations',{solutionId:oldPkg.solutionId,customerId:overlay.customerId})]);
    const installed=receipts.items.find(x=>x.state==='installed');
    const stored=await reader.getSolutionInstallationAlignment(installed.id);
    return {workshop:{id:installed.id,version:installed.solutionVersion,release:installed.ontologyRelease,
      packageDigest:installed.packageDigest,bundleDigest:installed.bundleDigest,solutionConfigDigest:installed.solutionConfigDigest},
      resident:{version:gateway.ontologies.company.version,release:health.ontologyRelease,definitionDigest:health.definitionDigest,
        runtimeId:health.implementationDigest},
      omcp:{endpoint:gateway.ontologies.company.endpoint,release:gateway.ontologies.company.releaseId,version:gateway.ontologies.company.version},
      alignment:stored.alignment,
      effective:{installationId:installed.id,version:gateway.ontologies.company.version,release:health.ontologyRelease,
        bundleDigest:stored.alignment?.bundleDigest??(installed.ontologyRelease===health.ontologyRelease?installed.bundleDigest:null),
        definitionDigest:health.definitionDigest,runtimeId:health.implementationDigest,
        packageDigest:stored.alignment?.packageDigest??(installed.ontologyRelease===health.ontologyRelease?installed.packageDigest:null),
        solutionConfigDigest:installed.solutionConfigDigest},
    };
  }
  const run=(phase,input)=>new Promise((resolve,reject)=>{
    const child=execFile(process.execPath,[executable,phase],{timeout:90000},(err,out,stderr)=>{
      try {
        assert.equal(out.trimEnd().split('\n').length,1,stderr);
        resolve({code:err?.code??0,...JSON.parse(out)});
      } catch(cause) {reject(cause);}
    });
    child.stdin.end(JSON.stringify(input));
  });
  const requireResult=(r,code,status,reason)=>{
    assert.equal(r.code,code,JSON.stringify(r));
    assert.equal(r.status,status,JSON.stringify(r));
    if(reason)assert.equal(r.reason,reason,JSON.stringify(r));
    return r;
  };
  const readAssetDate=async ()=>(await new head.Objects(read,await independent.active(),ro).read(asset)).properties.occurredAt;
  const baseline=await currentBaseline();
  assert.equal(baseline.workshop.version,'0.7.2');
  assert.equal(baseline.resident.version,'0.8.1');
  const release={...payload,baseline};
  const unmigratedOrigin=baseSdk.testUrl;
  const {isolated,...productionConfig}=JSON.parse(await readFile(config,'utf8'));
  assert.equal(isolated,true);
  const approve=async (request,evaluationPlanDigest=null)=>({...productionConfig,mode:'production',production:{
    archiveDigest:request.digest,backup:await prepareBackup({fixture:residentRoot,db:read,target:request.target,identity,baseline:request.baseline}),
    baseline:{workshop:request.baseline.workshop,resident:request.baseline.resident},
    evaluationPlanDigest,
  }});
  let oldConfig=await approve(release);
  await writeJson(config,oldConfig);
  await chmod(config,0o600);
  requireResult(await run('preflight',{...release,target:'wrong-target'}),2,'blocked','CONFIGURED_ISOLATION_OR_IDENTITY_MISMATCH');
  requireResult(await run('apply',{...release,identity:{...identity,owner:'wrong-owner'}}),2,'blocked','CONFIGURED_ISOLATION_OR_IDENTITY_MISMATCH');
  requireResult(await run('apply',{...release,digest:hash('unapproved archive')}),2,'blocked','PRODUCTION_ARCHIVE_NOT_APPROVED');
  const wrongBaseline={...release,baseline:{...baseline,resident:{...baseline.resident,release:hash('wrong live release')}}};
  requireResult(await run('apply',wrongBaseline),2,'blocked','PRODUCTION_BASELINE_NOT_APPROVED');
  await writeJson(config,{...oldConfig,isolated:true});
  requireResult(await run('apply',release),2,'blocked','CONFIGURED_DEPLOYMENT_MODE_MISMATCH');
  await writeJson(config,{...oldConfig,production:{...oldConfig.production,
    baseline:{workshop:wrongBaseline.baseline.workshop,resident:wrongBaseline.baseline.resident}}});
  requireResult(await run('preflight',wrongBaseline),2,'blocked','PRODUCTION_BACKUP_RESTORE_MISMATCH');
  await writeJson(config,oldConfig);
  await chmod(config,0o644);
  requireResult(await run('apply',release),2,'blocked','PRODUCTION_CONFIG_NOT_PRIVATE');
  await chmod(config,0o600);
  await writeJson(config,{...oldConfig,production:{...oldConfig.production,backup:{...oldConfig.production.backup,sha256:hash('wrong backup')}}});
  requireResult(await run('apply',release),2,'blocked','PRODUCTION_BACKUP_RECEIPT_MISMATCH');
  const goodBackup=oldConfig.production.backup;
  const tamperReceipt=async (change, reason='PRODUCTION_BACKUP_RESTORE_MISMATCH')=>{
    const receipt=await json(goodBackup.path);
    change(receipt);
    const path=join(residentRoot,randomUUID()+'.invalid-receipt');
    await writeFile(path,JSON.stringify(receipt),{mode:0o600});
    await writeJson(config,{...oldConfig,production:{...oldConfig.production,backup:{...goodBackup,path,sha256:await fileHash(path)}}});
    requireResult(await run('apply',release),2,'blocked',reason);
  };
  await tamperReceipt(r=>{r.restored.schema='eigos_personal_v100';});
  await tamperReceipt(r=>{r.restored.resident.version='0.8.0';});
  await tamperReceipt(r=>{r.restoreExitCode=1;});
  await tamperReceipt(r=>{r.dumpSha256=hash('other dump');});
  const unrelatedDump=join(residentRoot,'unrelated.pgdump');
  await writeFile(unrelatedDump,'not the approved dump',{mode:0o600});
  await writeJson(config,{...oldConfig,production:{...oldConfig.production,backup:{...goodBackup,dumpPath:unrelatedDump}}});
  requireResult(await run('apply',release),2,'blocked','PRODUCTION_BACKUP_DUMP_MISMATCH');
  const readingOnly=await http(head,db,headLive,{readOnly:true});
  await writeJson(config,{...oldConfig,previousMaintenanceOrigin:readingOnly.testUrl});
  requireResult(await run('apply',release),2,'blocked','MAINTENANCE_PUBLISH_PERMISSION_DENIED');
  const noCatalog=await http(head,candidateDb,headCandidate,{catalog:'invalid_catalog_role'});
  await writeJson(config,{...oldConfig,candidateMaintenanceOrigin:noCatalog.testUrl});
  requireResult(await run('apply',release),2,'blocked','MAINTENANCE_CATALOG_PERMISSION_DENIED');
  const installationsBeforeProbe=await reader.service('list_solution_installations',{
    solutionId:oldPkg.solutionId,customerId:overlay.customerId,
  });
  const missingInsertRole='minus_insert_'+randomUUID().replaceAll('-','').slice(0,15);
  const restrictedRole='single_rls_'+randomUUID().replaceAll('-','').slice(0,15);
  await baseDb.query(`CREATE ROLE ${missingInsertRole} NOLOGIN BYPASSRLS;
    CREATE ROLE ${restrictedRole} NOLOGIN NOBYPASSRLS;
    GRANT ${missingInsertRole},${restrictedRole} TO ${runtimeRole};
    GRANT USAGE ON SCHEMA ${db.schema} TO ${missingInsertRole},${restrictedRole};
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${db.schema} TO ${missingInsertRole},${restrictedRole};
    REVOKE INSERT ON ${db.schema}.ontology FROM ${missingInsertRole}`);
  const catalogCases=[];
  async function expectCatalogDenial(catalog, expected) {
    const scope=await db.transaction(async tx=>{
      await db.query('SET TRANSACTION READ ONLY',[],tx);
      await db.query(`SET LOCAL ROLE "${catalog}"`,[],tx);
      return (await db.query(`SELECT current_user AS role,
        has_table_privilege(current_user,$1,'INSERT') AS insert,
        row_security_active($2::regclass) AS objects,
        row_security_active($3::regclass) AS installations,
        row_security_active($4::regclass) AS alignments`,[
        ...['ontology','objects','solution_installations','solution_installation_alignments'].map(t=>db.schema+'.'+t),
      ],tx)).rows[0];
    });
    assert.deepEqual(scope,{role:catalog,...expected});
    for(const [slot,handle,installation] of [['previous',db,headLive],['candidate',candidateDb,headCandidate]]) {
      const denied=await http(head,handle,installation,{catalog});
      const response=await fetch(denied.testUrl+'/forge-rollout/catalog-access',{headers:{authorization:'Bearer '+token}});
      assert.equal(response.status,200);
      const probe=await response.json();
      assert.equal(probe.release,actual.release);
      assert.equal(probe.authorized,false);
      await writeJson(config,{...oldConfig,[slot+'MaintenanceOrigin']:denied.testUrl});
      for(const phase of ['preflight','apply']) {
        requireResult(await run(phase,release),2,'blocked','MAINTENANCE_CATALOG_PERMISSION_DENIED');
      }
      catalogCases.push({slot,scope,blockedPhases:['preflight','apply']});
    }
  }
  await expectCatalogDenial(missingInsertRole,{insert:false,objects:false,installations:false,alignments:false});
  for(const restricted of ['solution_installations','solution_installation_alignments']) {
    const other=restricted==='solution_installations'?'solution_installation_alignments':'solution_installations';
    // The fixture owner is exempt from RLS on just these two tables. All
    // policies remain enabled, and the checked receipt table stays restricted.
    await baseDb.query(`ALTER TABLE ${db.schema}.objects OWNER TO ${restrictedRole};
      ALTER TABLE ${db.schema}.${other} OWNER TO ${restrictedRole}`);
    try {
      await expectCatalogDenial(restrictedRole,{insert:true,objects:false,
        installations:restricted==='solution_installations',alignments:restricted==='solution_installation_alignments'});
    } finally {
      await baseDb.query(`ALTER TABLE ${db.schema}.objects OWNER TO postgres;
        ALTER TABLE ${db.schema}.${other} OWNER TO postgres`);
    }
  }
  const queueCatalog='without_queue_'+randomUUID().replaceAll('-','').slice(0,15);
  await baseDb.query(`CREATE ROLE ${queueCatalog} NOLOGIN BYPASSRLS;
    GRANT ${queueCatalog} TO ${runtimeRole};
    GRANT USAGE ON SCHEMA ${db.schema} TO ${queueCatalog}`);
  await grantCatalog(queueCatalog);
  const queueCatalogCases=[];
  for (const table of ['tasks','index_transactions','workflow_runs','action_effects']) {
    await baseDb.query(`REVOKE SELECT ON ${db.schema}.${table} FROM ${queueCatalog}`);
    try {
      const {role,actual}=await db.transaction(async tx=>{
        await db.query('SET TRANSACTION READ ONLY',[],tx);
        await db.query(`SET LOCAL ROLE "${queueCatalog}"`,[],tx);
        return (await db.query(`SELECT current_user AS role,
          has_table_privilege(current_user,$1,'SELECT') AS actual`,[db.schema+'.'+table],tx)).rows[0];
      });
      assert.equal(role,queueCatalog);
      assert.equal(actual,false);
      for(const [slot,handle,installation] of [['previous',db,headLive],['candidate',candidateDb,headCandidate]]) {
        const host=await http(head,handle,installation,{catalog:queueCatalog});
        await writeJson(config,{...oldConfig,[slot+'MaintenanceOrigin']:host.testUrl});
        for (const phase of ['preflight','apply']) {
          requireResult(await run(phase,release),2,'blocked','MAINTENANCE_CATALOG_PERMISSION_DENIED');
        }
        queueCatalogCases.push({table,slot,blockedPhases:['preflight','apply']});
      }
    } finally {
      await baseDb.query(`GRANT SELECT ON ${db.schema}.${table} TO ${queueCatalog}`);
    }
  }
  assert.deepEqual(await reader.service('list_solution_installations',{
    solutionId:oldPkg.solutionId,customerId:overlay.customerId,
  }),installationsBeforeProbe);
  assert.deepEqual(await readdir(state),[]);
  assert.equal((await independent.active()).release,actual.release);
  assert.equal(restartCount,0);
  assert.deepEqual(await reader.getSolutionInstallationAlignment(anchor.id),{alignment:null});
  await writeJson(config,{...oldConfig,maintenanceOrigin:unmigratedOrigin});
  const missingMigration=await run('preflight',{...release,maintenance:{origin:unmigratedOrigin}});
  assert.equal(missingMigration.code,2);
  assert.equal(missingMigration.status,'blocked');
  assert.equal(missingMigration.maintenance,undefined);
  assert.deepEqual(await readdir(state),[]);
  await writeJson(config,oldConfig);
  const ready=requireResult(await run('preflight',release),0,'ready');
  assert.deepEqual(ready.maintenance,{origin:reader.testUrl,storageMigrationApplied:true});
  assert.deepEqual(await readdir(state),[]);
  const untrusted={...release,alignmentProof:{...alignmentProof,sha256:hash('wrong proof')}};
  requireResult(await run('preflight',untrusted),2,'blocked','RESIDENT_PROOF_SHA_MISMATCH');
  assert.deepEqual(await readdir(state),[]);
  const previousOntology=join(oldSlot,'installation/ontology.json');
  const baselineBytes=await readFile(previousOntology);
  const beforeInvalidDefinition=await reader.service('list_solution_installations',{
    solutionId:oldPkg.solutionId,customerId:overlay.customerId,
  });
  await unlink(previousOntology);
  const missingDefinition=[];
  for (const phase of ['preflight','apply']) {
    missingDefinition.push(requireResult(await run(phase,release),2,'blocked','PREVIOUS_DEFINITION_MISMATCH'));
  }
  const altered=JSON.parse(baselineBytes);
  // Keep the claimed digest intact while changing the actual definition.
  altered.document.version='0.8.0';
  await writeJson(previousOntology,altered);
  const corruptedDefinition=[];
  for (const phase of ['preflight','apply']) {
    corruptedDefinition.push(requireResult(await run(phase,release),2,'blocked','PREVIOUS_DEFINITION_MISMATCH'));
  }
  assert.deepEqual(await readdir(state),[]);
  assert.equal(restartCount,0);
  assert.deepEqual(await reader.getSolutionInstallationAlignment(anchor.id),{alignment:null});
  assert.deepEqual(await reader.service('list_solution_installations',{
    solutionId:oldPkg.solutionId,customerId:overlay.customerId,
  }),beforeInvalidDefinition);
  assert.equal((await independent.active()).release,actual.release);
  await writeFile(previousOntology,baselineBytes);
  const requiredPolicies = [
    {policy:'mdn-company-release-gate-v1',evaluatorKind:'static_check'},
    {policy:'mdn-company-scenario-eval-suite-v1',evaluatorKind:'agent_eval'},
  ];
  if (plan) {
    await baseDb.query(`INSERT INTO ${db.schema}.release_evaluation_policy(ontology,required_policy) VALUES($1,$2)`,
      [id,'mdn-company-release-gate-v1']);
    await previousApi.service('set_bundle_policy',{requiredPolicies});
    oldConfig={...oldConfig,production:{...oldConfig.production,evaluationPlanDigest:evaluationDigest(plan)}};
    if (missingNativeEvidence) {
      await writeJson(config,oldConfig);
      const ready = requireResult(await run('preflight',release),2,'blocked','NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE');
      const apply = requireResult(await run('apply',release),2,'blocked','NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE');
      assert.deepEqual(await readdir(state),[]);
      assert.equal((await independent.active()).release,actual.release);
      console.log(JSON.stringify({ready,apply,activeRelease:actual.release},null,2));
      break acceptance;
    }
    if (driftCase === 'machinery') {
      await writeJson(config,oldConfig);
      const ready=requireResult(await run('preflight',release),2,'blocked','OBJECT_SET_NOT_SNAPSHOT_LOCAL');
      const apply=requireResult(await run('apply',release),2,'blocked','OBJECT_SET_NOT_SNAPSHOT_LOCAL');
      assert.deepEqual(await readdir(state),[]);
      assert.equal((await independent.active()).release,actual.release);
      console.log(JSON.stringify({driftCase,ready,apply,activeRelease:actual.release},null,2));
      break acceptance;
    }
    const broken = structuredClone(plan);
    broken.suites[0].revision++;
    const badHost = await http(head,candidateDb,headCandidate,{plan:broken,manifestPath:candidateManifest});
    await writeJson(config,{...oldConfig,candidateMaintenanceOrigin:badHost.testUrl});
    requireResult(await run('preflight',release),2,'blocked','SAVED_SUITE_CHANGED');
    requireResult(await run('apply',release),2,'blocked','SAVED_SUITE_CHANGED');
    assert.deepEqual(await readdir(state),[]);
    assert.equal((await independent.active()).release,actual.release);
    await writeJson(config,oldConfig);
    requireResult(await run('preflight',release),0,'ready');
    const wrongRuntime = await http(head,db,headLive,{plan,manifestPath:liveManifest});
    await writeJson(config,{...oldConfig,candidateMaintenanceOrigin:wrongRuntime.testUrl});
    requireResult(await run('preflight',release),2,'blocked','NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE');
    assert.deepEqual(await readdir(state),[]);
    await writeJson(config,{...oldConfig,production:{...oldConfig.production,evaluationPlanDigest:hash('unapproved plan')}});
    requireResult(await run('preflight',release),2,'blocked','MAINTENANCE_EVALUATION_UNAVAILABLE');
    await writeJson(config,oldConfig);
  }
  if (recoveryMode) {
    assert.ok(plan);
    oldConfig = {...oldConfig,production:{...oldConfig.production,recoveryEngineCoreDigest:newCore}};
    await writeJson(config,oldConfig);
    const priorAssetDate = await readAssetDate();
    const filter = {solutionId:oldPkg.solutionId,customerId:overlay.customerId};
    const listInstallations = () => reader.service('list_solution_installations',filter);
    const journal = join(state,release.digest+'.json');
    const missingJournal = {...release,recovery:{installationId:randomUUID(),release:hash('absent release'),
      bundleDigest:hash('absent bundle')}};
    for (const phase of ['preflight','apply']) requireResult(await run(phase,missingJournal),2,'blocked','RECOVERY_JOURNAL_REQUIRED');
    assert.deepEqual(await readdir(state),[]);
    upgradePrepares = 0;
    rollbackPrepares = 0;
    losePrepareResponse = true;
    const started = Date.now();
    const lost = requireResult(await run('apply',release),2,'blocked',
      recoveryMode === 'timeout' ? 'FOUNDRY_PREPARE_TIMEOUT' : 'FOUNDRY_PREPARE_TRANSPORT_ERROR');
    const elapsedMs = Date.now() - started;
    if (recoveryMode === 'timeout') assert.ok(elapsedMs >= 30_000);
    assert.equal(lost.failedStage,'prepare_solution_upgrade');
    assert.equal(upgradePrepares,1);
    const installs = await listInstallations();
    const prepared = installs.items.filter(item => item.state === 'upgrade_prepared');
    assert.equal(prepared.length,1);
    const [receipt] = prepared;
    const recovery = {installationId:receipt.id,release:receipt.ontologyRelease,bundleDigest:receipt.bundleDigest};
    const request = {...release,baseline:await currentBaseline(),recovery};
    const bytes = await readFile(journal,'utf8');
    assert.equal(JSON.parse(bytes).candidate,undefined);
    const beforeFiles = (await readdir(state)).sort();
    const ready = requireResult(await run('preflight',request),0,'ready');
    assert.deepEqual(ready.recovery,recovery);
    const rejections = [];
    async function rejectBoth(input,reason) {
      for (const phase of ['preflight','apply']) {
        const result = requireResult(await run(phase,input),2,'blocked',reason);
        assert.equal(result.recovery,undefined);
        rejections.push({phase,reason:result.reason});
      }
    }
    const legacyPrevious = await http(head,db,headLive,{plan,manifestPath:liveManifest,withRecovery:false});
    const legacyCandidate = await http(head,candidateDb,headCandidate,{plan,manifestPath:candidateManifest,withRecovery:false});
    for (const [key, host] of [['previousMaintenanceOrigin',legacyPrevious],['candidateMaintenanceOrigin',legacyCandidate]]) {
      await writeJson(config,{...oldConfig,[key]:host.testUrl});
      await rejectBoth(request,'NATIVE_PREPARED_RECOVERY_UNAVAILABLE');
    }
    await writeJson(config,{...oldConfig,production:{...oldConfig.production,recoveryEngineCoreDigest:hash('unapproved Engine')}});
    await rejectBoth(request,'NATIVE_PREPARED_RECOVERY_UNAVAILABLE');
    await writeJson(config,oldConfig);
    await rejectBoth({...request,recovery:{...recovery,bundleDigest:[recovery.bundleDigest]}},'INVALID_PREACTIVATION_RECOVERY');
    await rejectBoth({...request,recovery:{...recovery,installationId:randomUUID()}},'RECOVERY_PREPARED_INSTALLATION_NOT_UNIQUE');
    const duplicate = randomUUID();
    await baseDb.query(`INSERT INTO ${db.schema}.solution_installations
      (id,owner,customer_id,ontology,solution_id,solution_version,package_digest,overlay_digest,
       solution_config_digest,ontology_release,bundle_digest,state,details,installed_by)
      SELECT $1,owner,customer_id,ontology,solution_id,solution_version,package_digest,overlay_digest,
       solution_config_digest,ontology_release,bundle_digest,state,details,installed_by
      FROM ${db.schema}.solution_installations WHERE id=$2`,[duplicate,receipt.id]);
    await rejectBoth(request,'RECOVERY_PREPARED_INSTALLATION_NOT_UNIQUE');
    await baseDb.query(`DELETE FROM ${db.schema}.solution_installations WHERE id=$1`,[duplicate]);
    const accessOnly = await http(head,db,headLive,{readOnly:true,plan,manifestPath:liveManifest});
    await writeJson(config,{...oldConfig,previousMaintenanceOrigin:accessOnly.testUrl});
    await rejectBoth(request,'MAINTENANCE_PUBLISH_PERMISSION_DENIED');
    await writeJson(config,oldConfig);
    await baseDb.query(`UPDATE ${db.schema}.solution_installations
      SET details=details - 'evaluationGuard' WHERE id=$1`,[receipt.id]);
    await rejectBoth(request,'RECOVERY_EVALUATION_GUARD_MISMATCH');
    await baseDb.query(`UPDATE ${db.schema}.solution_installations SET details=$2 WHERE id=$1`,[receipt.id,receipt.details]);
    const { DatabaseSync } = await import('node:sqlite');
    const lock = new DatabaseSync(join(state,'rollout-lock.sqlite'));
    try {
      lock.exec('BEGIN IMMEDIATE');
      assert.deepEqual(requireResult(await run('preflight',request),0,'ready').recovery,recovery);
      requireResult(await run('apply',request),2,'blocked','ROLLOUT_LOCK_BUSY');
    } finally { lock.close(); }
    assert.equal(await readFile(journal,'utf8'),bytes);
    assert.deepEqual((await readdir(state)).sort(),beforeFiles);
    assert.deepEqual(await listInstallations(),installs);
    assert.equal((await independent.active()).release,actual.release);
    assert.equal(restartCount,0);
    assert.deepEqual(activations,[]);
    failRestart = false;
    const applied = requireResult(await run('apply',request),0,'applied');
    assert.deepEqual(applied.recovery,recovery);
    assert.equal(applied.installationId,recovery.installationId);
    assert.equal(upgradePrepares,1);
    assert.deepEqual(activations,['activate_prepared_solution_recovery']);
    const activation = (await reader.getSolutionInstallation(recovery.installationId)).details.evaluationActivation;
    assert.equal(activation.evidenceIds.length,plan.suites.length);
    assert.equal((await independent.active()).release,recovery.release);
    await rejectBoth(request,'RECOVERY_JOURNAL_NOT_PREACTIVATION');
    const verified = requireResult(await run('verify',{...release,baseline:await currentBaseline()}),0,'verified');
    assert.equal(verified.installationId,recovery.installationId);
    const rollbackStart = Date.now();
    const restored = requireResult(await run('restore',{...release,rollback:true}),0,'restored');
    assert.equal(restored.targetRelease,actual.release);
    assert.equal(rollbackPrepares,1);
    assert.deepEqual(activations,['activate_prepared_solution_recovery','activate_solution_upgrade']);
    assert.equal(await readAssetDate(),priorAssetDate);
    console.log(JSON.stringify({lost,elapsedMs,recovery,ready,rejections,applied,verified,restored,
      activations,evidenceCount:activation.evidenceIds.length,upgradePrepares,rollbackPrepares,rollbackElapsedMs:Date.now()-rollbackStart},null,2));
    break acceptance;
  }
  failCandidateGate=true;
  requireResult(await run('apply',release),2,'blocked','FOUNDRY_HTTP_503');
  const journalPath=join(state,release.digest+'.json');
  const journalBefore=await readFile(journalPath,'utf8');
  const policyRemovalRejections=[];
  async function verifyPolicyRemoval(phase, activeRelease, journal) {
    await previousApi.service('set_bundle_policy',{requiredPolicies:[]});
    const cleared = await previousApi.service('get_bundle_policy');
    assert.deepEqual(cleared.requiredPolicies,[]);
    const result=requireResult(await run(phase,release),2,'blocked','FOUNDRY_POLICY_CONFIGURATION_MISMATCH');
    assert.equal(await readFile(journalPath,'utf8'),journal);
    assert.equal((await independent.active()).release,activeRelease);
    policyRemovalRejections.push({phase,result,activeRelease,nativeRequiredPolicies:cleared.requiredPolicies});
    await previousApi.service('set_bundle_policy',{requiredPolicies});
  }
  if (plan) {
    await verifyPolicyRemoval('apply',actual.release,journalBefore);
    await writeJson(config,{...oldConfig,production:{...oldConfig.production,evaluationPlanDigest:hash('different plan')}});
    requireResult(await run('apply',release),2,'blocked','JOURNAL_EVALUATION_PLAN_MISMATCH');
    assert.equal(await readFile(journalPath,'utf8'),journalBefore);
    await writeJson(config,oldConfig);
  }
  const receiptsBefore=await reader.service('list_solution_installations',{solutionId:oldPkg.solutionId,customerId:overlay.customerId});
  const unknownSlot=join(fixture,'unknown-slot');
  await mkdir(unknownSlot);
  await unlink(activeSlot);
  await symlink(unknownSlot,activeSlot);
  requireResult(await run('apply',release),2,'blocked','RUNTIME_POINTER_CHANGED');
  assert.equal(await readFile(journalPath,'utf8'),journalBefore);
  assert.deepEqual(await reader.service('list_solution_installations',{solutionId:oldPkg.solutionId,customerId:overlay.customerId}),receiptsBefore);
  assert.equal((await independent.active()).release,actual.release);
  assert.equal(restartCount,0);
  await unlink(activeSlot);
  await symlink(oldSlot,activeSlot);
  if (driftCase === 'evidence' || driftCase === 'membership') {
    const change = driftCase === 'evidence' ? async () => {
      await baseSdk.apply({action:'UpdateOrganizationProfile',requestId:randomUUID(),input:{
        organization:org,expectedRevision:(await baselineGraph.read(org)).revision,name:'Later synthetic evidence',
      }});
    } : async () => {
      await baseSdk.apply({action:'RegisterOrganization',requestId:randomUUID(),input:{
        id:'fixture-member-arriving-during-activation',name:'Later synthetic set member',orgRole:'internal',
      }});
    };
    beforeActivation.candidate = change;
    const rejected = requireResult(await run('apply',release),2,'blocked','SOLUTION_EVALUATION_STALE');
    assert.equal((await independent.active()).release,actual.release);
    assert.equal(restartCount,0);
    assert.equal(beforeActivation.candidate,null);
    if (driftCase === 'membership') {
      // The approved case still exists at its pinned revision. Fresh native
      // evidence permits the existing digest to resume through the normal path.
      const retry = requireResult(await run('apply',release),2,'blocked','RUNTIME_RESTART_FAILED');
      const recoveredRelease = (await independent.active()).release;
      assert.notEqual(recoveredRelease,actual.release);
      const resumed = requireResult(await run('apply',release),0,'applied');
      assert.equal(resumed.release,recoveredRelease);
      console.log(JSON.stringify({driftCase,rejected,retry,resumed,recoveredRelease},null,2));
    } else {
      console.log(JSON.stringify({driftCase,rejected,activeRelease:actual.release},null,2));
    }
    break acceptance;
  }
  const fault=requireResult(await run('apply',release),2,'blocked','RUNTIME_RESTART_FAILED');
  // Model an interruption after database activation but before pointer replacement.
  await unlink(activeSlot);
  await symlink(oldSlot,activeSlot);

  const applied=requireResult(await run('apply',release),0,'applied');
  const stagedSlotDir=await realpath(activeSlot);
  const stagedExtractor=await import(pathToFileURL(join(stagedSlotDir,'runtime/sync/extract-pipeline-inputs.mjs')).href);
  assert.equal(typeof stagedExtractor.extractPipelineInputs,'function');
  assert.equal(typeof stagedExtractor.verifyCommSnapshot,'function');
  assert.deepEqual(applied.alignment,(await reader.getSolutionInstallationAlignment(anchor.id)).alignment);
  const active=await reader.getSolutionInstallation(applied.installationId);
  const upgradeProjection=(await independent.active()).projection===actual.projection?'in-place':'rebuilt';
  assert.equal(active.details.alignmentBundleDigest,applied.alignment.bundleDigest);
  assert.equal(active.details.baseInstallationId,anchor.id);
  const verified=requireResult(await run('verify',{...release,baseline:await currentBaseline()}),0,'verified');
  assert.equal(verified.implementationDigest,expected.implementationDigest);
  assert.deepEqual(verified.alignment,applied.alignment);
  assert.equal(restartCount,2);
  assert.equal(requireResult(await run('apply',release),0,'applied').installationId,applied.installationId);
  assert.equal(restartCount,2);
  const verifiedGateway=await gatewayHealth();
  assert.equal(verifiedGateway.ontologies.company.releaseId,applied.release);
  const linkRead=await fetch(omcpOrigin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+omcpToken,
    'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'company_get_object',
      arguments:{objectType:deal.type,id:deal.id,followLinks:['OpportunityOrganization','organization']}}})});
  const links=(await linkRead.json()).result.structuredContent.links;
  assert.deepEqual(links.OpportunityOrganization,links.organization);
  assert.equal(links.organization[0].ref.id,org.id);
  if (plan) {
    failPreviousGate=true;
    requireResult(await run('restore',release),2,'blocked','FOUNDRY_HTTP_503');
    const stagedRecovery=await readFile(journalPath,'utf8');
    const staged=JSON.parse(stagedRecovery);
    const rollbackRequest={installationId:applied.installationId,expectedRelease:applied.release,
      expectedBundleDigest:applied.bundleDigest,targetRelease:actual.release,expectedRuntimeId:alignmentProof.rollbackRuntimeId};
    const preparedAgain=await previousApi.service('prepare_solution_rollback',{...rollbackRequest,...staged.evaluation});
    assert.equal(preparedAgain.installation.id,staged.recovery.id);
    assert.equal(preparedAgain.bundleDigest,staged.recovery.bundle);
    assert.deepEqual(preparedAgain.installation.details.rollback.request,rollbackRequest);
    assert.deepEqual(preparedAgain.installation.details.evaluationGuard,staged.evaluation);
    await verifyPolicyRemoval('restore',applied.release,stagedRecovery);
    failUnknownRollback=true;
    requireResult(await run('restore',release),2,'blocked','FOUNDRY_HTTP_409');
    assert.notEqual(JSON.parse(await readFile(journalPath,'utf8')).protectedConflict,true);
    assert.equal((await independent.active()).release,applied.release);
  }
  if (driftCase === 'rollback') {
    const {setId,setRevision}=plan.suites[0];
    beforeActivation.previous = () => candidateApi.service('save_set',{
      id:setId,revision:setRevision,requestId:randomUUID(),name:'Synthetic rollout evaluation',mode:'dynamic',
      set:{op:'query',query:{type:'Organization',where:{name:'Synthetic changed matcher'}}},
    });
    const rejected=requireResult(await run('restore',release),2,'blocked','SOLUTION_EVALUATION_STALE');
    assert.equal((await independent.active()).release,applied.release);
    assert.notEqual(JSON.parse(await readFile(journalPath,'utf8')).protectedConflict,true);
    console.log(JSON.stringify({driftCase,rejected,activeRelease:applied.release},null,2));
    break acceptance;
  }
  const restored=requireResult(await run('restore',release),0,'restored');
  assert.equal(restored.implementationDigest,alignmentProof.implementationDigest);
  assert.equal(restored.targetRelease,actual.release);
  assert.equal(restored.rollback.targetInstallationId,anchor.id);
  assert.notEqual(restored.installationId,anchor.id);
  assert.equal((await independent.active()).release,restored.release);
  const recoveryRebuiltProjection=(await independent.active()).projection!==(await independent.get(applied.release)).projection;
  assert.equal(recoveryRebuiltProjection,true);
  assert.equal((await gatewayHealth()).ontologies.company.version,'0.8.1');
  assert.equal(await readAssetDate(),'2026-12-03T00:00:00Z');
  const retried=requireResult(await run('restore',release),0,'restored');
  assert.deepEqual(restored,retried);
  assert.equal(restartCount,3);
  const second={...release,digest:hash('isolated archive 2'),baseline:await currentBaseline()};
  await writeJson(config,await approve(second,oldConfig.production.evaluationPlanDigest));
  const appliedAgain=requireResult(await run('apply',second),0,'applied');
  const current=await metadata.active();
  const event=ref('ScheduleEvent','isolated-new-schema-write');
  const graph=new head.Objects(candidateDb,current,await head.Access.load(candidateDb,principal));
  await candidateDb.withOwner(principal.owner,()=>graph.ingestBatch([{ref:event,properties:{
    id:event.id,name:'Synthetic new-schema event',eventKind:'internal_meeting',status:'confirmed',
    startAt:'2026-12-28T02:00:00Z',endAt:'2026-12-28T03:00:00Z',
    externalCalendarProvider:'feishu_primary',externalCalendarId:'fixture-cal',externalCalendarEventId:'fixture-event',
    sourceChannel:'feishu_im',calendarSyncState:'synced',dataScope:'company_internal',dedupeKey:event.id,
    matchedOrganizationId:org.id,sourceSystem:'feishu_calendar',sourceId:event.id,sourceVersion:'v1',occurredAt:date,
  }}],'ScheduleEventSource'));
  await candidateApi.apply({action:'ReconcileSourceLinks',requestId:randomUUID(),input:{object:event}});
  const blocked=requireResult(await run('restore',second),2,'blocked','FOUNDRY_ROLLBACK_CONFLICT');
  assert.equal(blocked.foundryStatus,409);
  assert.deepEqual(blocked.source,{installationId:appliedAgain.installationId,release:appliedAgain.release,bundleDigest:appliedAgain.bundleDigest});
  const beforeRetry=await reader.service('list_solution_installations',{solutionId:oldPkg.solutionId,customerId:overlay.customerId});
  assert.deepEqual(requireResult(await run('restore',second),2,'blocked','FOUNDRY_ROLLBACK_CONFLICT'),blocked);
  assert.deepEqual(await reader.service('list_solution_installations',{solutionId:oldPkg.solutionId,customerId:overlay.customerId}),beforeRetry);
  assert.equal((await independent.active()).release,appliedAgain.release);
  const persisted=new head.Objects(read,await independent.active(),ro);
  assert.equal((await persisted.read(event)).properties.externalCalendarId,'fixture-cal');
  assert.equal((await persisted.readLinks(event,'organization'))[0].properties.sourceAuthority,'mdn-source-reconciliation');
  assert.equal(await readAssetDate(),'2026-12-03T00:00:00Z');
  assert.deepEqual(await ruleSnapshot(reader),beforeRule);
  assert.deepEqual(await reader.getSolutionInstallation(other.id),other);
  let nativeInPlaceActivated = null;
  if (!plan) {
    const beforeInPlace=await independent.active();
    const preparedInPlace=await candidateApi.prepareSolutionUpgrade({package:candidatePkg,overlay});
    assert.equal((await candidateApi.evaluateBundleGate({bundleDigest:preparedInPlace.bundleDigest})).passed,true);
    const inPlace=await candidateApi.activateSolutionUpgrade(preparedInPlace.installation.id);
    assert.notEqual(inPlace.ontologyRelease,beforeInPlace.release);
    assert.equal((await independent.active()).projection,beforeInPlace.projection);
    nativeInPlaceActivated = inPlace.ontologyRelease;
  }
  const {rows:policyReceipts}=await baseDb.query(`SELECT release, policy, checks FROM ${db.schema}.release_evaluation_receipts
    WHERE release=ANY($1::text[]) ORDER BY release`,[[applied.release,restored.release]]);
  assert.equal(policyReceipts.length,plan?2:0);
  console.log(JSON.stringify({schemaChange,roleIsolation:useRoles,startupGuardRejectedBeforeActivation:true,
    catalogLeastPrivilege:{tableGrants:catalogAcl.length,superuser:false,canLogin:false,upgradeProjection,recoveryRebuiltProjection,
      nativeInPlaceActivated},policyReceipts,policyRemovalRejections,
    productionNegativeCases:15,catalogCases,queueCatalogCases,missingMigration,missingDefinition,corruptedDefinition,ready,fault,applied,verified,
    restored,retried,blocked,checks:{historicalAssetPreserved:true,otherSolutionPreserved:true,existingRulePreserved:true,
      retainedCandidateFieldsAfter409:true,linksEqualAfterRepair:true}},null,2));
} finally {
  for (const server of servers.reverse()) await new Promise(resolve => server.close(resolve));
  for (const gateway of gateways) await gateway.close();
  try { await baseDb.query('DROP SCHEMA IF EXISTS '+baseDb.schema+' CASCADE'); }
  finally { await Promise.all(pools.map(db => db.close())); }
}
