import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { input, select } from '@inquirer/prompts';
import { afterAll, afterEach, expect, rstest, test } from '@rstest/core';
import {
    discardPendingChanges,
    filesToOverwrite,
    writePendingChanges
} from '../file-system';
import { addTestcontainers, addVitest } from './index';

rstest.mock('@inquirer/prompts', () => ({
    confirm: rstest.fn(),
    select: rstest.fn(),
    input: rstest.fn()
}));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-testcontainers-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
let sequence = 0;
const setup = (
    manifest: object,
    {
        withPrisma = false,
        unitConfig
    }: { withPrisma?: boolean; unitConfig?: string } = {}
) => {
    const project = path.join(root, String(sequence++));
    fs.mkdirSync(project);
    fs.writeFileSync(
        path.join(project, 'package.json'),
        JSON.stringify(manifest)
    );
    fs.writeFileSync(
        path.join(project, 'domain-first.project-structure.config.json'),
        JSON.stringify({
            project: { rootFolder: 'src' },
            backend: { domainFirstPackages: [] }
        })
    );
    if (withPrisma) {
        const prismaFolder = path.join(
            project,
            'src/shared-kernel/infrastructure/prisma'
        );
        fs.mkdirSync(prismaFolder, { recursive: true });
        fs.writeFileSync(path.join(prismaFolder, 'prisma.config.ts'), '');
    }
    if (unitConfig !== undefined) {
        fs.writeFileSync(path.join(project, 'vitest.config.ts'), unitConfig);
    }
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    const folder = path.join(project, 'specs/integration');
    return {
        project,
        configPath: path.join(folder, 'vitest.config.ts'),
        globalSetupPath: path.join(folder, 'global-setup.ts'),
        databasePath: path.join(project, 'specs/database.ts'),
        setupEnvPath: path.join(folder, 'setup-env.ts'),
        specPath: path.join(folder, 'database/database.spec.ts')
    };
};

const notes = [
    'Integration specs run against postgres:15 and get its address in DATABASE_URL. Change the image, credentials and connection string in specs/database.ts, and the variable name in specs/integration/setup-env.ts.',
    'Specs next to modules run in both environments, and all of them share one database here: give each its own data.',
    'Docker must be running for integration specs.',
    'npm run test:integration — run the specs of modules and of specs/integration in the development environment, against PostgreSQL in a container'
];

test('adds config, setup files, example spec and script with deferred writes', async () => {
    const {
        project,
        configPath,
        globalSetupPath,
        databasePath,
        setupEnvPath,
        specPath
    } = setup({ scripts: { test: 'vitest run' } }, { withPrisma: true });
    const steps = await addTestcontainers();
    expect(fs.existsSync(configPath)).toBe(false);
    writePendingChanges();

    const config = fs.readFileSync(configPath, 'utf8');
    for (const pattern of [
        'src/bounded-contexts/**/*.spec.ts',
        'src/shared-kernel/**/*.spec.ts',
        'specs/integration/**/*.spec.ts'
    ])
        expect(config).toContain(`'${pattern}'`);
    expect(config).toContain(
        "import { configDefaults, defineConfig } from 'vitest/config';"
    );
    // The domain model is pure; its repositories need the database
    for (const kind of [
        '.aggregate-root',
        '.entity',
        '.value-object',
        '-domain-service'
    ])
        expect(config).toContain(`'**/*${kind}.spec.ts'`);
    expect(config).not.toContain('repository');
    expect(config).toContain("env: { NODE_ENV: 'development' }");
    expect(config).not.toContain('@domain-first/handlers-next');
    expect(fs.readFileSync(globalSetupPath, 'utf8')).toContain(
        'await startDatabase()'
    );
    const globalSetup = fs.readFileSync(databasePath, 'utf8');
    expect(globalSetup).toContain("const POSTGRES_IMAGE = 'postgres:15';");
    expect(globalSetup).toContain(
        'npx prisma db migrate --config \\"src/shared-kernel/infrastructure/prisma/prisma.config.ts\\"'
    );
    expect(globalSetup).not.toContain('--advance-ref');
    expect(fs.readFileSync(setupEnvPath, 'utf8')).toContain(
        "process.env.DATABASE_URL = inject('databaseUrl');"
    );
    expect(fs.readFileSync(specPath, 'utf8')).toContain(
        "inject('databaseUrl')"
    );
    const manifest = JSON.parse(
        fs.readFileSync(path.join(project, 'package.json'), 'utf8')
    );
    expect(manifest.scripts).toEqual({
        test: 'vitest run',
        'test:integration':
            'vitest run --config specs/integration/vitest.config.ts --reporter=dot --silent=passed-only',
        'test:full': 'npm run test && npm run test:integration'
    });
    expect(steps).toEqual([
        'npm install --save-dev vitest testcontainers dotenv',
        ...notes,
        'npm run test:full — run unit specs, then the ones against PostgreSQL'
    ]);

    fs.writeFileSync(specPath, '// custom spec');
    await addTestcontainers();
    expect(filesToOverwrite()).toEqual([]);
    writePendingChanges();
    expect(fs.readFileSync(specPath, 'utf8')).toBe('// custom spec');
    fs.writeFileSync(globalSetupPath, '// custom setup');
    await addTestcontainers();
    expect(filesToOverwrite()).toEqual([globalSetupPath]);
});

const scriptsIn = (project: string) => {
    writePendingChanges();
    return JSON.parse(
        fs.readFileSync(path.join(project, 'package.json'), 'utf8')
    ).scripts;
};

test('test:full is added by whichever of Vitest and Testcontainers comes second', async () => {
    const first = setup({ scripts: {} }).project;
    await addVitest();
    expect(scriptsIn(first)).not.toHaveProperty('test:full');
    await addTestcontainers();
    const second = setup({ scripts: {} }).project;
    await addTestcontainers();
    expect(scriptsIn(second)).not.toHaveProperty('test:full');
    const steps = await addVitest();
    expect(steps.at(-1)).toContain('npm run test:full');
    for (const project of [first, second])
        expect(scriptsIn(project)['test:full']).toBe(
            'npm run test && npm run test:integration'
        );
});

test('test:full is not added when unit specs would never pass', async () => {
    for (const command of [
        'echo "Error: no test specified" && exit 1',
        'vitest',
        'vitest --coverage'
    ]) {
        const { project } = setup({ scripts: { test: command } });
        await addTestcontainers();
        expect(scriptsIn(project)).not.toHaveProperty('test:full');
    }
});

test('test:full runs renamed scripts and asks when its name is taken', async () => {
    const { project } = setup({
        scripts: { test: 'jest', 'test:full': 'mine' }
    });
    rstest
        .mocked(select)
        .mockResolvedValueOnce('Use another name')
        .mockResolvedValueOnce('Use another name');
    rstest
        .mocked(input)
        .mockResolvedValueOnce('test:unit')
        .mockResolvedValueOnce('test:both');
    await addVitest();
    await addTestcontainers();
    const scripts = scriptsIn(project);
    expect(scripts).toMatchObject({
        test: 'jest',
        'test:full': 'mine',
        'test:both': 'npm run test:unit && npm run test:integration'
    });
    // Found under its new name
    await addTestcontainers();
    expect(scriptsIn(project)).toEqual(scripts);
});

test('without Prisma leaves migrations to the project', async () => {
    const { globalSetupPath, databasePath } = setup({
        devDependencies: { vitest: '^5.0.0', testcontainers: '^12.0.0' },
        dependencies: {
            dotenv: '^18.0.0',
            '@domain-first/handlers-next': '^2.0.0'
        }
    });
    const steps = await addTestcontainers();
    writePendingChanges();
    const globalSetup = fs.readFileSync(databasePath, 'utf8');
    expect(globalSetup).not.toContain('execSync');
    expect(globalSetup).toContain('Apply your migrations to databaseUrl here');
    expect(
        fs.readFileSync(
            path.join(path.dirname(globalSetupPath), 'vitest.config.ts'),
            'utf8'
        )
    ).toContain("inline: ['@domain-first/handlers-next']");
    expect(steps).toEqual([
        notes[0],
        'Apply your migrations in specs/database.ts.',
        ...notes.slice(1)
    ]);
});

const installed = {
    devDependencies: {
        vitest: '^5.0.0',
        testcontainers: '^12.0.0',
        dotenv: '^18.0.0'
    }
};

test('excludes integration specs from the unit config generated by the Vitest integration', async () => {
    const { project } = setup(installed, {
        withPrisma: true,
        unitConfig: `    test: {
        // Playwright runs end-to-end specs
        exclude: [...configDefaults.exclude, 'specs/e2e/**'],
        coverage: {
            exclude: ['**/*.spec.ts']
        }
    }
`
    });
    expect(await addTestcontainers()).toEqual(notes);
    expect(filesToOverwrite()).not.toContain(
        path.join(project, 'vitest.config.ts')
    );
    writePendingChanges();
    expect(
        fs.readFileSync(path.join(project, 'vitest.config.ts'), 'utf8')
    ).toBe(`    test: {
        // Playwright runs end-to-end specs, test:integration runs integration ones
        exclude: [...configDefaults.exclude, 'specs/e2e/**', 'specs/integration/**'],
        coverage: {
            exclude: ['**/*.spec.ts']
        }
    }
`);
});

test('keeps one item per line in a multiline exclude', async () => {
    const { project } = setup(installed, {
        withPrisma: true,
        unitConfig: `exclude: [
    ...configDefaults.exclude,
    'specs/e2e/**'
],`
    });
    await addTestcontainers();
    writePendingChanges();
    expect(
        fs.readFileSync(path.join(project, 'vitest.config.ts'), 'utf8')
    ).toBe(`exclude: [
    ...configDefaults.exclude,
    'specs/e2e/**',
    'specs/integration/**'
],`);
});

test('asks to exclude integration specs from a unit config of another shape', async () => {
    const { project } = setup(installed, {
        withPrisma: true,
        unitConfig: "exclude: ['**/node_modules/**']"
    });
    expect(await addTestcontainers()).toEqual([
        notes[0],
        "Add 'specs/integration/**' to test.exclude in vitest.config.ts, so unit tests skip integration specs.",
        ...notes.slice(1)
    ]);
    writePendingChanges();
    expect(
        fs.readFileSync(path.join(project, 'vitest.config.ts'), 'utf8')
    ).toBe("exclude: ['**/node_modules/**']");
});

test('with custom wire branches, notes that integration specs need their branch', async () => {
    const { project } = setup(installed);
    const configPath = path.join(
        project,
        'domain-first.project-structure.config.json'
    );
    fs.writeFileSync(
        configPath,
        JSON.stringify({
            project: { rootFolder: 'src' },
            backend: {
                domainFirstPackages: ['@domain-first/wire'],
                envBranches: { names: ['local', 'test'], test: 'test' }
            }
        })
    );
    const steps = await addTestcontainers();
    expect(steps.some((step) => step.includes('make currentBranch'))).toBe(
        true
    );
});

test('with default wire branches, the NODE_ENV setup needs no note', async () => {
    setup(installed);
    const steps = await addTestcontainers();
    expect(steps.some((step) => step.includes('currentBranch'))).toBe(false);
});

test('applies Drizzle migrations, after Prisma ones when both are set up', async () => {
    const { project, databasePath } = setup({});
    const drizzleFolder = path.join(
        project,
        'src/shared-kernel/infrastructure/drizzle'
    );
    fs.mkdirSync(drizzleFolder, { recursive: true });
    fs.writeFileSync(path.join(drizzleFolder, 'drizzle.config.ts'), '');
    const steps = await addTestcontainers();
    writePendingChanges();
    const drizzleMigrate =
        'npx drizzle-kit migrate --config \\"src/shared-kernel/infrastructure/drizzle/drizzle.config.ts\\"';
    const globalSetup = fs.readFileSync(databasePath, 'utf8');
    expect(globalSetup).toContain(
        "import { execSync } from 'node:child_process';"
    );
    expect(globalSetup).toContain(drizzleMigrate);
    expect(globalSetup).not.toContain('prisma');
    expect(steps.join('\n')).not.toContain('Apply your migrations');

    const prismaFolder = path.join(
        project,
        'src/shared-kernel/infrastructure/prisma'
    );
    fs.mkdirSync(prismaFolder, { recursive: true });
    fs.writeFileSync(path.join(prismaFolder, 'prisma.config.ts'), '');
    await addTestcontainers();
    writePendingChanges();
    const both = fs.readFileSync(databasePath, 'utf8');
    expect(both.match(/execSync\(/g)).toHaveLength(2);
    expect(both.indexOf('prisma db migrate')).toBeLessThan(
        both.indexOf(drizzleMigrate)
    );
});
