import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ontology,
  personalDispatchMachinery,
  personalMediaMachinery,
  personalScheduleMachinery,
  personalSubscriptionMachinery,
  personalTaskMachinery,
  scenarioMergeAction,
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
  { type: 'PersonalScheduleEvent', property: 'status' },
  { type: 'PersonalTask', property: 'status' },
  { type: 'PersonalExternalDispatch', property: 'status' },
  { type: 'PersonalSubscription', property: 'status' },
  { type: 'PersonalMediaItem', property: 'watchStatus' },
]);

definition.objectTypes.find(t => t.apiName === 'PersonalScheduleEventStatusLog').machinery = personalScheduleMachinery;
definition.objectTypes.find(t => t.apiName === 'PersonalTaskStatusLog').machinery = personalTaskMachinery;
definition.objectTypes.find(t => t.apiName === 'PersonalExternalDispatchStatusLog').machinery = personalDispatchMachinery;
definition.objectTypes.find(t => t.apiName === 'PersonalSubscriptionStatusLog').machinery = personalSubscriptionMachinery;
definition.objectTypes.find(t => t.apiName === 'PersonalMediaItemWatchStatusLog').machinery = personalMediaMachinery;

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
