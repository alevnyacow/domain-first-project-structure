import path from 'node:path';
import { File } from './file-system';
import {
    missingTestFull,
    stageTestFull,
    testFullScript
} from './integrations/test-full';
import { ProjectRoot } from './project-root';
import type { UpgradeStep } from './upgrade-steps';

const manifest = () =>
    new File(path.join(new ProjectRoot().path, 'package.json'));

export const testFullStep: UpgradeStep = {
    id: 'test-full',
    kind: 'optional',
    title: `Add the ${testFullScript} script`,
    detect: () => manifest().exists && !!missingTestFull(manifest()),
    plan: () => [
        `package.json: "${testFullScript}": "${missingTestFull(manifest())}"`,
        'Other scripts stay as they are'
    ],
    apply: () => stageTestFull(manifest())
};
