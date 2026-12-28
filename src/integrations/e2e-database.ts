import path from 'node:path';
import { File } from '../file-system';
import { addPackageScripts, updatePackageScripts } from './package-scripts';
import { integrationFolder } from './test-full';

/** The database in a container, for integration and end-to-end specs. */
export const databaseFile = 'specs/database.ts';
export const e2eFolder = 'specs/e2e';
const runnerFile = `${e2eFolder}/run.ts`;
const globalSetupFile = `${integrationFolder}/global-setup.ts`;
const playwrightConfigFile = 'playwright.config.ts';

/** The script while there is no container to run the specs against. */
export const playwrightScripts = {
    'test:e2e': 'playwright test'
};

export const e2eDatabaseScripts = {
    'test:e2e': `tsx ${runnerFile}`,
    'test:e2e:dev': `tsx ${runnerFile} --dev`
};

export const e2eDatabaseDescriptions = {
    'test:e2e':
        'start the app against PostgreSQL in a container and run end-to-end specs from specs/e2e',
    'test:e2e:dev':
        'run end-to-end specs against the app and the database you develop with, e.g. to debug one'
};

export const integrationGlobalSetup = `import type { TestProject } from 'vitest/node';
import { startDatabase } from '../database';

declare module 'vitest' {
    export interface ProvidedContext {
        databaseUrl: string;
    }
}

export default async function setup(project: TestProject) {
    const { databaseUrl, stop } = await startDatabase();
    project.provide('databaseUrl', databaseUrl);
    return stop;
}
`;

/** Parts of the `global-setup.ts` of 11.3 and earlier → `specs/database.ts`. */
const globalSetupParts: [string, string][] = [
    [
        `import type { TestProject } from 'vitest/node';

declare module 'vitest' {
    export interface ProvidedContext {
        databaseUrl: string;
    }
}
`,
        ''
    ],
    [
        'export default async function setup(project: TestProject) {',
        `/** Integration and end-to-end specs run against it, each run against a new one. */
export const startDatabase = async () => {`
    ],
    [
        `    project.provide('databaseUrl', databaseUrl);

    return async () => {
        await container.stop();
    };
}`,
        `    return {
        databaseUrl,
        stop: async () => {
            await container.stop();
        }
    };
};`
    ]
];

/**
 * `specs/database.ts` from a `global-setup.ts` that still starts the
 * container itself, with its image, credentials and migrations. Undefined
 * when it was rewritten.
 */
export const databaseFromGlobalSetup = (source: string) => {
    if (!globalSetupParts.every(([part]) => source.includes(part)))
        return undefined;
    const result = globalSetupParts
        .reduce((text, [from, to]) => text.replace(from, () => to), source)
        .replaceAll('project.config.root', 'process.cwd()');
    return /\bproject\b/.test(result.replace(/^\s*\/\/.*$/gm, ''))
        ? undefined
        : result;
};

/** Port of the app under test: the one you develop with keeps its own. */
const e2ePort = 3100;

/**
 * Playwright starts the app before its `globalSetup`, so the database has
 * to be there before Playwright.
 */
export const e2eRunner = (withNext: boolean) => `import 'dotenv/config';
import { spawn } from 'node:child_process';
import { startDatabase } from '../database';

/** The app and the fixtures the specs call use the same environment. */
const runPlaywright = (args: string[], env: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
        spawn('playwright', ['test', ...args], {
            stdio: 'inherit',
            shell: process.platform === 'win32',
            env: { ...process.env, NODE_ENV: 'development', ...env }
        })
            .on('error', reject)
            .on('exit', (code) => resolve(code ?? 1));
    });

const main = async () => {
    const args = process.argv.slice(2);

    // The app and the database you develop with
    if (args.includes('--dev')) {
        process.exitCode = await runPlaywright(args.filter((arg) => arg !== '--dev'));
        return;
    }

    // Playwright gets Ctrl+C too and stops the app; the container is removed after it
    process.on('SIGINT', () => {});

    const { databaseUrl, stop } = await startDatabase();
    try {
        process.exitCode = await runPlaywright(args, {
            DATABASE_URL: databaseUrl,
            E2E_PORT: '${e2ePort}'${
                withNext
                    ? `,
            // Next.js runs one \`next dev\` per build folder, see distDir in its config
            NEXT_DIST_DIR: '.next/e2e'`
                    : ''
            }
        });
    } finally {
        await stop();
    }
};

void main();
`;

/** Parts of the Playwright config of 11.3 and earlier → the current ones. */
export const playwrightConfigParts: [string, string][] = [
    [
        "import { defineConfig, devices } from '@playwright/test';\n",
        `import { defineConfig, devices } from '@playwright/test';

// Set by specs/e2e/run.ts, which starts a separate app against a database in a container
const ownPort = process.env.E2E_PORT;
const port = ownPort ?? '3000';
const url = \`http://localhost:\${port}\`;
const startApp = ownPort ? \`npm run dev -- --port \${port}\` : 'npm run dev';
`
    ],
    ["baseURL: 'http://localhost:3000'", 'baseURL: url'],
    ["? 'npm run dev'\n", '? startApp\n'],
    [': `npm run dev & while', ': `$' + '{startApp} & while'],
    ["        url: 'http://localhost:3000',\n", '        url,\n'],
    [
        'reuseExistingServer: !process.env.CI',
        `// The app you develop with works with another database
        reuseExistingServer: !ownPort && !process.env.CI`
    ]
];

/** Undefined when the parts to change were changed by hand. */
const playwrightConfigWithPort = (source: string) =>
    source.includes('E2E_PORT')
        ? source
        : playwrightConfigParts.every(([part]) => source.includes(part))
          ? playwrightConfigParts.reduce(
                (text, [from, to]) => text.replace(from, () => to),
                source
            )
          : undefined;

type Scripts = Record<string, string>;
const manifestOf = (root: string) => new File(path.join(root, 'package.json'));
const scriptsOf = (root: string): Scripts =>
    JSON.parse(manifestOf(root).data).scripts ?? {};
const dependenciesOf = (root: string): Record<string, string> => {
    const manifest = JSON.parse(manifestOf(root).data);
    return { ...manifest.dependencies, ...manifest.devDependencies };
};

export const e2eIsConfigured = (root: string) =>
    ['ts', 'mts', 'js', 'mjs'].some(
        (extension) =>
            new File(path.join(root, `playwright.config.${extension}`)).exists
    );

/** End-to-end specs already run against a container. */
export const e2eHasDatabase = (root: string) =>
    Object.values(scriptsOf(root)).includes(e2eDatabaseScripts['test:e2e']);

/** What has to change for it, or why the CLI can't. */
export const planE2eDatabase = (
    root: string
): { files: Map<string, string> } | { reason: string } | undefined => {
    const file = (relativePath: string) =>
        new File(path.join(root, relativePath));
    const globalSetup = file(globalSetupFile);
    const config = file(playwrightConfigFile);
    if (!globalSetup.exists || !config.exists) return undefined;

    const files = new Map<string, string>();
    if (!file(databaseFile).exists) {
        const database = databaseFromGlobalSetup(globalSetup.data);
        if (!database)
            return {
                reason: `${globalSetupFile} was changed: move starting the container and the migrations to ${databaseFile} as startDatabase(), which returns { databaseUrl, stop }`
            };
        files.set(databaseFile, database);
        files.set(globalSetupFile, integrationGlobalSetup);
    }
    const configWithPort = playwrightConfigWithPort(config.data);
    if (!configWithPort)
        return {
            reason: `${playwrightConfigFile} was changed: with process.env.E2E_PORT set, start the app on that port, use it in baseURL and webServer.url, and turn reuseExistingServer off`
        };
    files.set(playwrightConfigFile, configWithPort);
    if (!file(runnerFile).exists)
        files.set(runnerFile, e2eRunner('next' in dependenciesOf(root)));
    return { files };
};

/** Changes of generated parts only, so nothing is asked about overwriting. */
const stage = (root: string, files: Map<string, string>) => {
    for (const [relativePath, content] of files) {
        const file = new File(path.join(root, relativePath));
        if (!file.exists) file.data = content;
        else if (file.data !== content) file.update(content);
    }
};

const nextConfigNames = ['ts', 'mts', 'js', 'mjs'].map(
    (extension) => `next.config.${extension}`
);

/** What is left to the user. */
export const e2eDatabaseNotes = (root: string) => {
    const dependencies = dependenciesOf(root);
    const nextConfig = nextConfigNames
        .map((name) => new File(path.join(root, name)))
        .find((file) => file.exists);
    return [
        ...(dependencies.tsx ? [] : ['npm install --save-dev tsx']),
        ...('next' in dependencies &&
        !nextConfig?.data.includes('NEXT_DIST_DIR')
            ? [
                  "Add distDir: process.env.NEXT_DIST_DIR || '.next' to the Next.js config: without it test:e2e can't start while npm run dev is running."
              ]
            : [])
    ];
};

/** The script of the version without a container takes the new command. */
const replacePlainScript = (root: string) => {
    const scripts = scriptsOf(root);
    const plain = Object.keys(scripts).find(
        (name) => scripts[name] === playwrightScripts['test:e2e']
    );
    if (plain && !e2eHasDatabase(root))
        updatePackageScripts(manifestOf(root), {
            ...scripts,
            [plain]: e2eDatabaseScripts['test:e2e']
        });
};

/** Scripts that aren't there yet under any name. */
const missingScripts = (root: string) => {
    const commands = Object.values(scriptsOf(root));
    return Object.fromEntries(
        Object.entries(e2eDatabaseScripts).filter(
            ([, command]) => !commands.includes(command)
        )
    );
};

/**
 * Playwright and Testcontainers can be added in any order: whichever comes
 * second makes end-to-end specs run against a container.
 */
export const connectE2eDatabase = async (root: string) => {
    const plan = planE2eDatabase(root);
    if (!plan) return { connected: false, selected: {}, notes: [] };
    if ('reason' in plan)
        return {
            connected: false,
            selected: {},
            notes: [
                `End-to-end specs still run against the database you develop with. ${plan.reason}. Then run this integration again.`
            ]
        };
    stage(root, plan.files);
    replacePlainScript(root);
    const scripts = scriptsOf(root);
    const selected: Record<string, string> = {
        // Those already there, maybe under another name
        ...Object.fromEntries(
            Object.entries(e2eDatabaseScripts).flatMap(([name, command]) => {
                const existing = Object.keys(scripts).find(
                    (key) => scripts[key] === command
                );
                return existing ? [[name, existing]] : [];
            })
        ),
        ...(await addPackageScripts(manifestOf(root), missingScripts(root)))
    };
    return { connected: true, selected, notes: e2eDatabaseNotes(root) };
};

/** For df-upgrade: nothing is asked, taken script names are left alone. */
export const stageE2eDatabase = (root: string) => {
    const plan = planE2eDatabase(root);
    if (!plan || 'reason' in plan) return;
    stage(root, plan.files);
    replacePlainScript(root);
    const scripts = scriptsOf(root);
    const missing = Object.entries(missingScripts(root)).filter(
        ([name]) => !Object.hasOwn(scripts, name)
    );
    updatePackageScripts(manifestOf(root), {
        ...scripts,
        ...Object.fromEntries(missing)
    });
};

/** The generated script without a container is still in use. */
export const hasPlainE2eScript = (root: string) =>
    Object.values(scriptsOf(root)).includes(playwrightScripts['test:e2e']);
