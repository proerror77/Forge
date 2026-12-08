import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { compileMdnCompanyOntology } from './ontology.mjs';

const [engineDirectory, outputDirectory] = process.argv.slice(2);
if (!engineDirectory || !outputDirectory) {
  throw new Error('用法为 node package-installation.mjs <Foundry dist/engine> <输出目录>');
}

const { bundle } = await compileMdnCompanyOntology(engineDirectory);
const implementation = await readFile(new URL('./implementation.mjs', import.meta.url));
const manifest = {
  format: 'ontology-installation-v1',
  definition: 'ontology.json',
  definitionDigest: bundle.digest,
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
