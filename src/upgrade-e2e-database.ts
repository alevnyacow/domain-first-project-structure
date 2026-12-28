import path from 'node:path';
import { File } from './file-system';
import {
    e2eDatabaseNotes,
    hasPlainE2eScript,
    planE2eDatabase,
    stageE2eDatabase
} from './integrations/e2e-database';
import { ProjectRoot } from './project-root';
import type { UpgradeStep } from './upgrade-steps';

/** The generated files, while the CLI can change them itself. */
const files = () => {
    const root = new ProjectRoot().path;
    if (!new File(path.join(root, 'package.json')).exists) return undefined;
    if (!hasPlainE2eScript(root)) return undefined;
    const plan = planE2eDatabase(root);
    return plan && 'files' in plan ? [...plan.files.keys()] : undefined;
};

export const e2eDatabaseStep: UpgradeStep = {
    id: 'e2e-database',
    kind: 'optional',
    title: 'Run end-to-end specs against PostgreSQL in a container',
    detect: () => !!files(),
    plan: () => [
        `${files()?.join(', ')}: npm run test:e2e starts a database and a separate app for the specs`,
        'package.json: test:e2e:dev runs them against the app and the database you develop with, as before',
        'Specs that rely on data of your database will fail with test:e2e: the new one is empty',
        ...e2eDatabaseNotes(new ProjectRoot().path)
    ],
    apply: () => stageE2eDatabase(new ProjectRoot().path)
};
