import type { File } from '../file-system';
import { addPackageScripts, updatePackageScripts } from './package-scripts';

export const integrationFolder = 'specs/integration';

export const vitestScripts = {
    test: 'vitest run --reporter=dot --silent=passed-only',
    'test:coverage': 'vitest run --coverage --reporter=dot --silent=passed-only'
};

export const testcontainersScripts = {
    'test:integration': `vitest run --config ${integrationFolder}/vitest.config.ts --reporter=dot --silent=passed-only`
};

export const testFullScript = 'test:full';

/** Described in the next steps of both integrations that can add it. */
export const testFullDescription =
    'run unit specs, then the ones against PostgreSQL';

type Scripts = Record<string, string>;

/** The generated script, under another name after a conflict, or the project's own. */
const scriptName = (scripts: Scripts, name: string, command: string) =>
    Object.keys(scripts).find((key) => scripts[key] === command) ??
    (Object.hasOwn(scripts, name) ? name : undefined);

/** The stub of `npm init` fails, and Vitest in watch mode never finishes. */
const neverPasses = (command: string) =>
    command.includes('no test specified') ||
    (/(^|\s)vitest(\s|$)/.test(command) &&
        !/(^|\s)(run|--run)(\s|$)/.test(command));

/** The command of `test:full`, once the project has both halves of it. */
const testFullCommand = (scripts: Scripts) => {
    const unit = scriptName(scripts, 'test', vitestScripts.test);
    const integration = scriptName(
        scripts,
        'test:integration',
        testcontainersScripts['test:integration']
    );
    if (
        !unit ||
        !integration ||
        neverPasses(scripts[unit]) ||
        neverPasses(scripts[integration])
    )
        return undefined;
    return `npm run ${unit} && npm run ${integration}`;
};

const scriptsOf = (manifest: File): Scripts =>
    JSON.parse(manifest.data).scripts ?? {};

/**
 * Vitest and Testcontainers can be added in any order: whichever comes
 * second adds the script that runs both.
 */
export const addTestFullScript = async (
    manifest: File
): Promise<Record<string, string>> => {
    const scripts = scriptsOf(manifest);
    const command = testFullCommand(scripts);
    // Already there, maybe under another name
    if (!command || Object.values(scripts).includes(command)) return {};
    return addPackageScripts(manifest, { [testFullScript]: command });
};

/** What df-upgrade adds: nothing when the name is taken. */
export const missingTestFull = (manifest: File) => {
    const scripts = scriptsOf(manifest);
    const command = testFullCommand(scripts);
    return command &&
        !Object.hasOwn(scripts, testFullScript) &&
        !Object.values(scripts).includes(command)
        ? command
        : undefined;
};

export const stageTestFull = (manifest: File) => {
    const command = missingTestFull(manifest);
    if (command)
        updatePackageScripts(manifest, {
            ...scriptsOf(manifest),
            [testFullScript]: command
        });
};
