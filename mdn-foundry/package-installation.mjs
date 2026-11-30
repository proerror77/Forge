import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  commercialMilestoneMachinery,
  commitmentMachinery,
  communicationIntakeMachinery,
  communicationIntakeMergeAction,
  decisionMachinery,
  externalDispatchMachinery,
  ontology,
  opportunityMachinery,
  scenarioMergeAction,
  scheduleEventMachinery,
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

// Attach Foundry v0.10.0 native Scenario & HITL Scenario Review + Merge contract
definition.interfaceTypes.push(structuredClone(scenarioInterface));
definition.objectTypes.push(structuredClone(scenarioObjectType));
definition.actionTypes.push(
  ...structuredClone(scenarioReviewDefinitions),
  structuredClone(scenarioMergeAction),
  structuredClone(communicationIntakeMergeAction),
);

// Attach all 7 Machinery ProcessLogs & state machines
addProcessLogs(definition, [
  { type: 'Commitment', property: 'state' },
  { type: 'Decision', property: 'status' },
  { type: 'Opportunity', property: 'stage' },
  { type: 'CommercialMilestone', property: 'status' },
  { type: 'CommunicationIntake', property: 'triageState' },
  { type: 'ScheduleEvent', property: 'status' },
  { type: 'ExternalDispatch', property: 'status' },
]);
definition.objectTypes.find(type => type.apiName === 'CommitmentStateLog').machinery = commitmentMachinery;
definition.objectTypes.find(type => type.apiName === 'DecisionStatusLog').machinery = decisionMachinery;
definition.objectTypes.find(type => type.apiName === 'OpportunityStageLog').machinery = opportunityMachinery;
definition.objectTypes.find(type => type.apiName === 'CommercialMilestoneStatusLog').machinery = commercialMilestoneMachinery;
definition.objectTypes.find(type => type.apiName === 'CommunicationIntakeTriageStateLog').machinery = communicationIntakeMachinery;
definition.objectTypes.find(type => type.apiName === 'ScheduleEventStatusLog').machinery = scheduleEventMachinery;
definition.objectTypes.find(type => type.apiName === 'ExternalDispatchStatusLog').machinery = externalDispatchMachinery;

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
