// Run only inside the disposable, network-isolated PG17 fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { registeredCrawlPipeline, buildSeoGeoDataConnections } from './activate-v080-seo-geo.mjs';
import { SITE_CRAWL_HEADERS, formatCsv, buildTspRef } from '../sync/extract-seo-geo-inputs.mjs';
assert.equal(process.env.HTTP_OBSERVATION_ISOLATED, '1');
const engine = '/engine/dist/engine';
const runtime = name => import(engine + '/packages/runtime/' + name + '.js');
const [{loadInstallation}, {Database}, {Metadata}, {Access, businessGrants, setGrants, resource},
  {Objects}, {DataConnections, InputSnapshots}, {Indexing}, {Pipelines}] =
  await Promise.all(['installation','database','metadata','access','objects','data-connections','indexing','pipelines'].map(runtime));
const manifest = execFileSync(process.execPath, ['/proof/package-installation.mjs', engine, '/tmp/installation'], {encoding:'utf8'}).trim();
const installation = await loadInstallation(manifest);
const db = new Database('postgres://postgres:synthetic-only@127.0.0.1:55448/rulefixture',
  'eigos_scope_lab', installation.runtimeId('rule-fixture'));
try {
  await db.initialize();
  const principal = {owner:'fixture-owner',clientId:'fixture-operator',scopes:['ontology:read','ontology:write','tasks:read','tasks:write']};
  const doc = installation.model.document, spec = registeredCrawlPipeline();
  await setGrants(db,principal.owner,[...businessGrants(installation.model),
    {resource:doc.id,permission:'manage_definition'},{resource:doc.id,permission:'edit_definition'},
    {resource:resource(doc.id,'datasource',spec.targetDatasource), permission:'ingest_source'},
    {resource:resource(doc.id,'datasource','WebPageGscSyncSource'), permission:'ingest_source'}]);
  const capabilities = installation.assemble(db), meta = new Metadata(db,doc.id);
  await meta.publish(doc,capabilities,await Access.load(db,principal));
  const model = await meta.active(doc.id), access = await Access.load(db,principal);
  const {setConflictPolicy} = await runtime("edit-history");
  const {deriveEditPolicies} = await import("../implementation.mjs");
  const {policy,propertyPolicies,sourcePriorities} = deriveEditPolicies().find(p => p.type === "WebPage");
  await setConflictPolicy(db,access,model,"WebPage",policy,{propertyPolicies,sourcePriorities});
  const graph = new Objects(db,model,access);
  const base = {id:'page-en-practice-http',dataScope:'public_safe',name:'Synthetic',
    url:'https://www.mandonothing.com/practice/http/',path:'/practice/http/',locale:'en',
    pageRole:'p1_commercial',contentIdentity:'self_used_prod'};
  const ref = {type:'WebPage',id:base.id}, ts = '2026-01-01T00:00:00.000Z';
  await db.transaction(async client => {
    await db.setOwner(client,principal.owner);
    await new Objects(db,model,await Access.load(db,principal,client),client).create(ref,{
      ...base, indexStatus:'indexed',httpStatus:200,canonicalOk:true,hreflangOk:true,recordedAt:ts,updatedAt:ts,
      occurredAt:ts,sourceSystem:'fixture',sourceId:'fixture',confirmationState:'confirmed',
    });
  });
  const options = {allowedInputRoots:['/tmp'],snapshotStorageRoot:'/tmp/snapshots',functions:capabilities.functions};
  const connection = buildSeoGeoDataConnections('/tmp')[0];
  const path = connection.config.path;
  writeFileSync(path,formatCsv(SITE_CRAWL_HEADERS,[]));
  await new DataConnections(db,options).register(access,model,connection);
  const pipelines = new Pipelines(db,options), snapshots = new InputSnapshots(db,options), index = new Indexing(db);
  const pipe = await pipelines.register(access,model,spec);
  const observe = async (status, day, overrides = {}, reject = false, expectedIndexStatus = 'indexed') => {
    const at = '2026-01-0'+day+'T00:00:00.000Z';
    const row = {...base,indexStatus:'unknown',httpStatus:status,httpObservedAt:at,occurredAt:at,
      sourceSystem:'pipe-mdn-site-crawl',sourceId:base.path,sourceVersion:'crawl:'+at.slice(0,10),
      canonicalOk:status===200?true:'',hreflangOk:status===200?true:'',
      http_latency_ms:buildTspRef('mdn-site-crawl',base.id,'http_latency_ms','ms'),...overrides};
    writeFileSync(path,formatCsv(SITE_CRAWL_HEADERS,[row]));
    const snap = await snapshots.capture(access,model,{connectionName:connection.name});
    const args = {pipelineId:pipe.id,inputSnapshots:{crawl:snap.id},mode:'full'};
    const preview = await pipelines.preview(access,model,args);
    assert.equal(preview.quarantinedRows,Number(reject),JSON.stringify(preview));
    if (reject) return;
    const build = await pipelines.run(access,model,args);
    assert.equal(build.quarantinedRows,0);
    for (const _id of build.indexTxIds) await index.runOne();
    const result = await pipelines.getBuild(access,model,build.id);
    assert.equal(result.visibility.state,'applied',JSON.stringify(result));
    const page = await graph.read(ref), p = page.properties;
    assert.equal(p.indexStatus,expectedIndexStatus);
    assert.equal(p.httpStatus,status);
    assert.equal(p.httpObservedAt,at);
    assert.equal(p.htmlSignalsMeasured,status===200);
    const pages = await capabilities.functions.invoke(model,'ListWebPages',{}, {principal,objects:graph,signal:AbortSignal.timeout(10000)});
    assert.equal(pages.items[0].canonicalOk,status===404?undefined:true);
    assert.equal(pages.items[0].hreflangOk,status===404?undefined:true);
    const ops = await capabilities.functions.invoke(model,'GetSeoGeoOpsOverview',{}, {principal,objects:graph,signal:AbortSignal.timeout(10000)});
    assert.equal(ops.bottlenecks.httpNotFound.length,status===404?1:0);
    console.log('HTTP',status,'alerts',ops.bottlenecks.httpNotFound.length,'revision',page.revision);
    return page;
  };
  await observe(200,2);
  const first = await observe(404,3);
  const repeat = await observe(404,3);
  assert.equal(repeat.revision,first.revision);
  await observe(200,2,{},true);
  await observe(200,4,{canonicalOk:false},true);
  await observe(404,4,{id:'page-en-another'},true);
  await observe(404,4,{url:'https://other.invalid/practice/http/'},true);
  await observe(404,4,{httpObservedAt:''},true);
  await observe(503,4,{},true);
  assert.equal((await graph.read(ref)).revision,first.revision);
  await observe(200,5);
  await observe(200,6,{indexStatus:'noindex_intended'},false,'noindex_intended');
  await observe(200,7,{},false,'unknown');
  await graph.ingestBatch([{ref,properties:{...base,indexStatus:'indexed',sourceId:base.path,
    sourceSystem:'pipe-mdn-gsc-sync',occurredAt:ts,sourceVersion:'gsc:2026-01-01',lastCrawlAt:ts}}],
    'WebPageGscSyncSource');
  const indexed = await observe(200,8,{indexStatus:'noindex_intended'});
  const sources = await db.transaction(async client => {
    await db.setOwner(client,principal.owner);
    return (await db.query(`SELECT source, properties->>'indexStatus' AS status FROM ${db.schema}.source_values
      WHERE projection=$1 AND owner=$2 AND type='WebPage' AND id=$3
      AND source IN ('WebPageGscSyncSource','WebPageSiteCrawlSource') ORDER BY source`,
      [model.projection,principal.owner,base.id],client)).rows;
  });
  assert.deepEqual(sources,[
    {source:'WebPageGscSyncSource',status:'indexed'},
    {source:'WebPageSiteCrawlSource',status:'noindex_intended'},
  ]);
  console.log('Index evidence', JSON.stringify(sources), 'visible', indexed.properties.indexStatus);
  console.log('PG17 HTTP observation passed');
} finally { await db.close(); }
