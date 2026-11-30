import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  commitmentMachinery,
  eventMachinery,
  externalSyncMachinery,
  ontology,
  scenarioMergeAction,
  subscriptionMachinery,
  taskMachinery,
} from './ontology.mjs';

const [engineDirectory, outputDirectory] = process.argv.slice(2);
if (!engineDirectory || !outputDirectory) {
  throw new Error('用法为 node package-installation.mjs <Foundry dist/engine> <输出目录>');
}

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const [
  { Ontology },
  { addProcessLogs },
  { scenarioInterface, scenarioObjectType, scenarioReviewDefinitions },
] = await Promise.all([
  fromEngine('packages/ontology/model.js'),
  fromEngine('packages/ontology/process-definition.js'),
  fromEngine('packages/ontology/scenario-definition.js'),
]);

const definition = structuredClone(ontology);
definition.interfaceTypes.push(structuredClone(scenarioInterface));
definition.objectTypes.push(structuredClone(scenarioObjectType));
definition.actionTypes.push(
  ...structuredClone(scenarioReviewDefinitions),
  structuredClone(scenarioMergeAction),
);

addProcessLogs(definition, [
  { type: 'Commitment', property: 'status' },
  { type: 'Task', property: 'status' },
  { type: 'Event', property: 'status' },
  { type: 'ExternalSyncRecord', property: 'status' },
  { type: 'Subscription', property: 'status' },
]);

definition.objectTypes.find(t => t.apiName === 'CommitmentStatusLog').machinery = commitmentMachinery;
definition.objectTypes.find(t => t.apiName === 'TaskStatusLog').machinery = taskMachinery;
definition.objectTypes.find(t => t.apiName === 'EventStatusLog').machinery = eventMachinery;
definition.objectTypes.find(t => t.apiName === 'ExternalSyncRecordStatusLog').machinery = externalSyncMachinery;
definition.objectTypes.find(t => t.apiName === 'SubscriptionStatusLog').machinery = subscriptionMachinery;

const { document, digest } = new Ontology(definition);
const implementation = await readFile(new URL('./implementation.mjs', import.meta.url));
const bundle = {
  format: 'eigos-ontology-package-v1',
  ontology: document.id,
  version: document.version,
  digest,
  document,
};
const manifest = {
  format: 'ontology-installation-v1',
  definition: 'ontology.json',
  definitionDigest: digest,
  implementation: {
    file: 'implementation.mjs',
    sha256: createHash('sha256').update(implementation).digest('hex'),
  },
};

const out = resolve(outputDirectory);
await mkdir(out, { recursive: true });
await writeFile(resolve(out, manifest.definition), JSON.stringify(bundle, null, 2) + '\n');
await writeFile(resolve(out, manifest.implementation.file), implementation);
await writeFile(resolve(out, 'installation.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(resolve(out, 'installation.json'));
