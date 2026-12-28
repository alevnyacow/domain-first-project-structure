import path from 'node:path';
import { ConfigFile } from '../config-file';
import { File } from '../file-system';
import { sourceSpecPatterns, unitOnlySpecPatterns } from '../module-specs';
import { ProjectRoot } from '../project-root';
import { envBranches } from '../wire-branches';
import { drizzleConfigPath, drizzleScripts } from './drizzle';
import {
    connectE2eDatabase,
    databaseFile,
    databaseFromGlobalSetup,
    e2eDatabaseDescriptions,
    integrationGlobalSetup
} from './e2e-database';
import { addPackageScripts, describeScripts } from './package-scripts';
import { prismaScripts } from './prisma';
import {
    addTestFullScript,
    integrationFolder,
    testcontainersScripts,
    testFullDescription,
    testFullScript
} from './test-full';

const specsInFolder = `'${integrationFolder}/**/*.spec.ts'`;

export const configTitle =
    '// Runs specs in the development environment, against PostgreSQL in a container, see global-setup.ts.';
export const legacyConfigTitle =
    '// Runs specs from this folder against PostgreSQL in a container, see global-setup.ts.';

/** `include` of 10.x and earlier: only the specs of the folder. */
export const legacyIntegrationInclude = `        include: [${specsInFolder}],`;

/** Specs next to modules run here too, against development implementations. */
export const integrationInclude = (rootFolder: string) =>
    `        // Specs next to modules, which npm test runs in the test environment, and those of this folder
        include: [
${[
    ...sourceSpecPatterns(rootFolder).map((pattern) => `'${pattern}'`),
    specsInFolder
]
    .map((pattern) => `            ${pattern}`)
    .join(',\n')}
        ],
        // The domain model is the same in every environment, REST endpoints are tested without their handlers: npm test is enough
        exclude: [
            ...configDefaults.exclude,
${unitOnlySpecPatterns.map((pattern) => `            '${pattern}'`).join(',\n')}
        ],`;

export const configImport =
    "import { configDefaults, defineConfig } from 'vitest/config';";
export const legacyConfigImport =
    "import { defineConfig } from 'vitest/config';";

export const testcontainersVitestConfig = (
    rootFolder: string,
    inlineHandlersNext: boolean
) => {
    const server = inlineHandlersNext
        ? `,
        server: {
            deps: {
                // Imports \`next/headers\` without an extension, which only a bundler can resolve
                inline: ['@domain-first/handlers-next']
            }
        }`
        : '';
    return `import { fileURLToPath } from 'node:url';
${configImport}

${configTitle}
export default defineConfig({
    // Paths below are relative to the project root, not this folder
    root: fileURLToPath(new URL('../..', import.meta.url)),
    resolve: {
        tsconfigPaths: true
    },
    test: {
${integrationInclude(rootFolder)}
        // Development implementations work with the real database
        env: { NODE_ENV: 'development' },
        globalSetup: ['${integrationFolder}/global-setup.ts'],
        setupFiles: ['${integrationFolder}/setup-env.ts'],
        // Pulling the image on the first run takes a while
        hookTimeout: 120_000${server}
    }
});
`;
};

/** `specs/database.ts`: integration and end-to-end specs share it. */
export const databaseSource = (migrationCommands: string[] = []) => {
    const migrations = migrationCommands.length
        ? `
    // dotenv in the ORM config does not override an already set variable
${migrationCommands
    .map(
        (command) => `    execSync(${JSON.stringify(command)}, {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: databaseUrl },
        // On failure the error carries the command's output
        stdio: 'pipe'
    });
`
    )
    .join('')}`
        : `
    // Apply your migrations to databaseUrl here.
`;
    return `${migrationCommands.length ? "import { execSync } from 'node:child_process';\n" : ''}import { GenericContainer, Wait } from 'testcontainers';

const POSTGRES_IMAGE = 'postgres:15';
const POSTGRES_PORT = 5432;
const POSTGRES_USER = 'test';
const POSTGRES_PASSWORD = 'test';
const POSTGRES_DB = 'test';

/** Integration and end-to-end specs run against it, each run against a new one. */
export const startDatabase = async () => {
    const container = await new GenericContainer(POSTGRES_IMAGE)
        .withEnvironment({ POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB })
        .withExposedPorts(POSTGRES_PORT)
        // During init PostgreSQL listens on a unix socket only and restarts,
        // so checking over TCP passes once the final server is up
        .withHealthCheck({
            test: [
                'CMD-SHELL',
                \`pg_isready --host localhost --username \${POSTGRES_USER} --dbname \${POSTGRES_DB}\`
            ],
            interval: 250,
            timeout: 1000,
            retries: 1000
        })
        .withWaitStrategy(Wait.forHealthCheck())
        .withStartupTimeout(120_000)
        .start();

    const databaseUrl = \`postgresql://\${POSTGRES_USER}:\${POSTGRES_PASSWORD}@\${container.getHost()}:\${container.getMappedPort(POSTGRES_PORT)}/\${POSTGRES_DB}\`;
${migrations}
    return {
        databaseUrl,
        stop: async () => {
            await container.stop();
        }
    };
};
`;
};

export const testcontainersSetupEnv = `import 'dotenv/config';
import { inject } from 'vitest';

// Runs before each spec's imports: development implementations get the .env
// config, and DATABASE_URL points to the container instead of the one from .env.
if (process.env.NODE_ENV !== 'development') {
    throw new Error(
        \`Integration specs need NODE_ENV=development to wire development implementations, got "\${process.env.NODE_ENV}"\`
    );
}

process.env.DATABASE_URL = inject('databaseUrl');
`;

const exampleSpec = `import { expect, inject, test } from 'vitest';

test('connects to the database in the container', () => {
    expect(process.env.DATABASE_URL).toBe(inject('databaseUrl'));
});
`;

/**
 * Adds the integration folder to `test.exclude` of the unit test config.
 * The array is found by `...configDefaults.exclude`, which coverage
 * excludes don't use. Returns `undefined` for configs of another shape.
 */
export const excludeFromUnitTests = (content: string) => {
    const exclude =
        /(exclude:\s*\[\s*\.\.\.configDefaults\.exclude\b[^\]]*?)(,?)(\s*)\]/;
    if (!exclude.test(content)) return undefined;
    const entry = `'${integrationFolder}/**'`;
    return content
        .replace(
            exclude,
            (_, items: string, comma: string, whitespace: string) => {
                // One item per line: the new one gets the last item's indent
                const indent = whitespace.includes('\n')
                    ? /\n([ \t]*)[^\n]*$/.exec(items)?.[1]
                    : undefined;
                const separator = indent === undefined ? ', ' : `,\n${indent}`;
                return `${items}${separator}${entry}${comma}${whitespace}]`;
            }
        )
        .replace(
            '// Playwright runs end-to-end specs\n',
            '// Playwright runs end-to-end specs, test:integration runs integration ones\n'
        );
};

const stageFile = (filePath: string, content: string) => {
    const file = new File(filePath);
    if (!file.exists || file.data !== content) file.data = content;
};

export const addTestcontainers = async (): Promise<string[]> => {
    const config = ConfigFile.Instance.data;
    const root = new ProjectRoot().path;
    const manifestFile = new File(path.join(root, 'package.json'));
    const manifest = JSON.parse(manifestFile.data);
    const dependencies = {
        ...manifest.dependencies,
        ...manifest.devDependencies
    };
    const selected = {
        ...(await addPackageScripts(manifestFile, testcontainersScripts)),
        ...(await addTestFullScript(manifestFile))
    };

    // Migrations run only for the Prisma and Drizzle presets; other setups add their own.
    const presetExists = (relativePath: string) =>
        new File(path.resolve(root, relativePath)).exists;
    const migrationCommands = [
        // Without --advance-ref: the db ref in migrations/app/refs/db.json tracks
        // the development database and must not move to the container's state.
        ...(presetExists(
            path.join(
                config.project.rootFolder,
                'shared-kernel/infrastructure/prisma/prisma.config.ts'
            )
        )
            ? [
                  `npx ${prismaScripts(config.project.rootFolder)['prisma:migration:apply'].replace(' --advance-ref db', '')}`
              ]
            : []),
        ...(presetExists(drizzleConfigPath(config.project.rootFolder))
            ? [
                  `npx ${drizzleScripts(config.project.rootFolder)['drizzle:migrate']}`
              ]
            : [])
    ];

    const folder = path.join(root, integrationFolder);
    stageFile(
        path.join(folder, 'vitest.config.ts'),
        testcontainersVitestConfig(
            config.project.rootFolder,
            Boolean(dependencies['@domain-first/handlers-next'])
        )
    );
    const database = new File(path.join(root, databaseFile));
    const globalSetup = new File(path.join(folder, 'global-setup.ts'));
    // Of 11.3 and earlier: its image and migrations move, not the defaults
    const moved =
        !database.exists && globalSetup.exists
            ? databaseFromGlobalSetup(globalSetup.data)
            : undefined;
    if (moved) {
        database.data = moved;
        globalSetup.update(integrationGlobalSetup);
    } else {
        stageFile(
            path.join(root, databaseFile),
            databaseSource(migrationCommands)
        );
        stageFile(globalSetup.path, integrationGlobalSetup);
    }
    stageFile(path.join(folder, 'setup-env.ts'), testcontainersSetupEnv);
    // The example is a starting point; edits to it are never overwritten.
    const example = new File(path.join(folder, 'database/database.spec.ts'));
    if (!example.exists) example.data = exampleSpec;

    const unitConfig = new File(path.join(root, 'vitest.config.ts'));
    let excludedFromUnitTests =
        !unitConfig.exists || unitConfig.data.includes(integrationFolder);
    if (!excludedFromUnitTests) {
        const excluded = excludeFromUnitTests(unitConfig.data);
        if (excluded) {
            unitConfig.update(excluded);
            excludedFromUnitTests = true;
        }
    }

    const e2e = await connectE2eDatabase(root);

    const missing = ['vitest', 'testcontainers', 'dotenv'].filter(
        (name) => !dependencies[name]
    );
    return [
        ...(missing.length
            ? [`npm install --save-dev ${missing.join(' ')}`]
            : []),
        `Integration specs run against postgres:15 and get its address in DATABASE_URL. Change the image, credentials and connection string in ${databaseFile}, and the variable name in ${integrationFolder}/setup-env.ts.`,
        ...(migrationCommands.length
            ? []
            : [`Apply your migrations in ${databaseFile}.`]),
        ...(excludedFromUnitTests
            ? []
            : [
                  `Add '${integrationFolder}/**' to test.exclude in vitest.config.ts, so unit tests skip integration specs.`
              ]),
        ...(envBranches().custom
            ? [
                  `${integrationFolder} runs with NODE_ENV=development and ${integrationFolder}/setup-env.ts requires it, but your envBranchedWire branches are custom: make currentBranch in shared-kernel/wiring/env-branched-wire.ts return the branch for integration specs, and adjust setup-env.ts.`
              ]
            : []),
        'Specs next to modules run in both environments, and all of them share one database here: give each its own data.',
        'Docker must be running for integration specs.',
        ...describeScripts(selected, {
            'test:integration': `run the specs of modules and of ${integrationFolder} in the development environment, against PostgreSQL in a container`,
            [testFullScript]: testFullDescription
        }),
        ...e2e.notes,
        ...describeScripts(e2e.selected, e2eDatabaseDescriptions)
    ];
};
