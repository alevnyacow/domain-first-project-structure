import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { select } from '@inquirer/prompts';
import {
    afterAll,
    afterEach,
    beforeEach,
    expect,
    rstest,
    test
} from '@rstest/core';
import { executeAgentRequest } from './agent-cli';
import {
    discardPendingChanges,
    filesToOverwrite,
    writePendingChanges
} from './file-system';
import { addPlaywright, addTestcontainers } from './integrations';
import {
    databaseFromGlobalSetup,
    playwrightConfigParts
} from './integrations/e2e-database';
import { playwrightConfig } from './integrations/playwright';
import { databaseSource } from './integrations/testcontainers';
import { planUpgrade } from './upgrade-steps';

rstest.mock('@inquirer/prompts', () => ({
    confirm: rstest.fn(),
    input: rstest.fn(),
    select: rstest.fn(),
    checkbox: rstest.fn(),
    search: rstest.fn(),
    Separator: class {}
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-e2e-'));
let project: string;
let sequence = 0;
const read = (file: string) =>
    fs.readFileSync(path.join(project, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(project, file));
const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
};
const scripts = () => JSON.parse(read('package.json')).scripts;
const manifest = (value: object) =>
    write('package.json', JSON.stringify(value));
const config = {
    project: { rootFolder: 'src' },
    backend: { domainFirstPackages: [] }
};
const add = async (...integrations: (() => Promise<string[]>)[]) => {
    let steps: string[] = [];
    for (const integration of integrations) {
        steps = await integration();
        writePendingChanges();
    }
    return steps;
};
const connected = {
    'test:e2e': 'tsx specs/e2e/run.ts',
    'test:e2e:dev': 'tsx specs/e2e/run.ts --dev'
};

/** `global-setup.ts` of 11.3, with an image and a migration of the project. */
const legacyGlobalSetup = `import { execSync } from 'node:child_process';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
    export interface ProvidedContext {
        databaseUrl: string;
    }
}

const POSTGRES_IMAGE = 'postgis/postgis:17';

export default async function setup(project: TestProject) {
    const container = await new GenericContainer(POSTGRES_IMAGE).start();

    const databaseUrl = \`postgresql://\${container.getHost()}\`;

    execSync("npm run migrate", {
        cwd: project.config.root,
        env: { ...process.env, DATABASE_URL: databaseUrl }
    });

    project.provide('databaseUrl', databaseUrl);

    return async () => {
        await container.stop();
    };
}
`;
const legacyPlaywrightConfig = playwrightConfigParts.reduce(
    (text, [from, to]) => text.replace(to, () => from),
    playwrightConfig
);

beforeEach(() => {
    project = path.join(root, String(sequence++));
    fs.mkdirSync(project);
    manifest({});
    write('domain-first.project-structure.config.json', JSON.stringify(config));
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    rstest.mocked(select).mockReset();
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('e2e specs get a container from whichever of Playwright and Testcontainers comes second', async () => {
    await add(addPlaywright);
    expect(scripts()['test:e2e']).toBe('playwright test');
    expect(exists('specs/e2e/run.ts')).toBe(false);
    const steps = await add(addTestcontainers);
    expect(scripts()).toMatchObject(connected);
    expect(steps).toContain('npm install --save-dev tsx');
    expect(steps.at(-1)).toContain('npm run test:e2e:dev — ');
    const runner = read('specs/e2e/run.ts');
    expect(runner).not.toContain('NEXT_DIST_DIR');

    project = `${project}-reversed`;
    fs.mkdirSync(project);
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    manifest({});
    write('domain-first.project-structure.config.json', JSON.stringify(config));
    await add(addTestcontainers);
    expect(scripts()).not.toHaveProperty('test:e2e');
    await add(addPlaywright);
    expect(scripts()).toMatchObject(connected);
    expect(read('specs/e2e/run.ts')).toBe(runner);

    // Again: nothing to ask, nothing to change
    await addPlaywright();
    await addTestcontainers();
    expect(filesToOverwrite()).toEqual([]);
    expect(select).not.toHaveBeenCalled();
});

test('with Next.js the app under test gets a build folder of its own', async () => {
    manifest({ dependencies: { next: '^16.0.0' } });
    const steps = await add(addPlaywright, addTestcontainers);
    expect(read('specs/e2e/run.ts')).toContain("NEXT_DIST_DIR: '.next/e2e'");
    expect(steps.join('\n')).toContain('Add distDir:');
    write(
        'next.config.ts',
        "export default { distDir: process.env.NEXT_DIST_DIR || '.next' }"
    );
    expect((await add(addPlaywright)).join('\n')).not.toContain('distDir');
});

test('global-setup of 11.3 becomes the shared database with its own image and migrations', async () => {
    write('specs/integration/global-setup.ts', legacyGlobalSetup);
    await addTestcontainers();
    expect(filesToOverwrite()).toEqual([]);
    writePendingChanges();
    expect(
        read('specs/database.ts')
    ).toBe(`import { execSync } from 'node:child_process';
import { GenericContainer, Wait } from 'testcontainers';

const POSTGRES_IMAGE = 'postgis/postgis:17';

/** Integration and end-to-end specs run against it, each run against a new one. */
export const startDatabase = async () => {
    const container = await new GenericContainer(POSTGRES_IMAGE).start();

    const databaseUrl = \`postgresql://\${container.getHost()}\`;

    execSync("npm run migrate", {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: databaseUrl }
    });

    return {
        databaseUrl,
        stop: async () => {
            await container.stop();
        }
    };
};
`);
    expect(read('specs/integration/global-setup.ts')).toContain(
        "import { startDatabase } from '../database'"
    );
    // Other uses of the Vitest project can't be moved
    expect(
        databaseFromGlobalSetup(
            legacyGlobalSetup.replace(
                "    project.provide('databaseUrl'",
                "    project.provide('other', 1);\n    project.provide('databaseUrl'"
            )
        )
    ).toBeUndefined();
    expect(databaseSource()).toContain(
        'export const startDatabase = async () => {'
    );
});

test('df-upgrade connects the files of 11.3, with changes outside of the replaced parts', async () => {
    expect(legacyPlaywrightConfig).not.toContain('E2E_PORT');
    expect(legacyPlaywrightConfig).toContain("url: 'http://localhost:3000'");
    write('specs/integration/global-setup.ts', legacyGlobalSetup);
    write(
        'playwright.config.ts',
        legacyPlaywrightConfig.replace("reporter: 'html'", "reporter: 'line'")
    );
    manifest({ scripts: { 'test:e2e': 'playwright test' } });
    expect((await planUpgrade(config, () => false)).changed).toBe(false);
    const { planned } = await planUpgrade(config);
    expect(planned.map(({ step }) => step.id)).toEqual(['e2e-database']);
    writePendingChanges();
    expect(scripts()).toEqual(connected);
    expect(read('playwright.config.ts')).toBe(
        playwrightConfig.replace("reporter: 'html'", "reporter: 'line'")
    );
    expect(read('specs/database.ts')).toContain('postgis/postgis:17');
    expect((await planUpgrade(config)).planned).toEqual([]);
});

test('files rewritten by hand stay, and the reason is told', async () => {
    write('specs/integration/global-setup.ts', 'export default () => {}');
    write('playwright.config.ts', playwrightConfig);
    manifest({ scripts: { 'test:e2e': 'playwright test' } });
    expect((await planUpgrade(config)).planned).toEqual([]);
    const steps = await add(addPlaywright);
    expect(steps.join('\n')).toContain(
        'specs/integration/global-setup.ts was changed'
    );
    expect(scripts()).toEqual({ 'test:e2e': 'playwright test' });
    expect(exists('specs/database.ts')).toBe(false);
});

const newTest = (request: object) =>
    executeAgentRequest('df-refactor', {
        operation: 'add-e2e-test',
        ...request
    });

test('a new e2e test creates its data inside of the test', async () => {
    write('playwright.config.ts', playwrightConfig);
    write(
        'specs/fixtures/user.ts',
        'export const createUser = async () => ({})'
    );
    write(
        'specs/fixtures/page.ts',
        'export const createPage = async (title: string) => ({ title })'
    );
    const { files, messages } = await newTest({
        name: 'sign-up',
        fixtures: ['createUser', 'createPage']
    });
    expect(files.created.sort()).toEqual([
        'specs/e2e/sign-up/README.MD',
        'specs/e2e/sign-up/sign-up.e2e.spec.ts'
    ]);
    expect(
        read('specs/e2e/sign-up/sign-up.e2e.spec.ts')
    ).toBe(`import { expect, test } from '@playwright/test'
import { createUser } from '../../fixtures/user'
import { createPage } from '../../fixtures/page'

test.describe('sign up', () => {
    test('opens the page', async ({ page }) => {
        const user = await createUser()
        const createdPage = await createPage()

        await page.goto('/')

        await expect(page).toHaveURL('/')
    })
})
`);
    expect(messages).toEqual([
        'createPage takes parameters: pass them in the test.',
        expect.stringContaining('the database you develop with')
    ]);
    await expect(newTest({ name: 'sign-up' })).rejects.toThrow(
        'already exists'
    );
});

test('an e2e test can be nested in folders, as widgets are', async () => {
    write('playwright.config.ts', playwrightConfig);
    write(
        'specs/fixtures/user.ts',
        'export const createUser = async () => ({})'
    );
    await newTest({ name: 'checkout' });
    const { files } = await newTest({
        name: 'checkout/pay-by-card',
        fixtures: ['createUser']
    });
    const spec =
        'specs/e2e/checkout/pay-by-card/checkout-pay-by-card.e2e.spec.ts';
    expect(files.created.sort()).toEqual([
        'specs/e2e/checkout/pay-by-card/README.MD',
        spec
    ]);
    expect(read(spec)).toContain("from '../../../fixtures/user'");
    expect(read(spec)).toContain("test.describe('checkout / pay by card'");
    expect(read('specs/e2e/checkout/pay-by-card/README.MD')).toContain(
        '# Checkout / pay by card e2e cases'
    );
    await expect(newTest({ name: 'checkout/pay-by-card' })).rejects.toThrow(
        `${spec} already exists`
    );
    for (const name of ['../outside', 'checkout/Pay', 'orders/:id'])
        await expect(newTest({ name })).rejects.toMatchObject({
            code: 'INVALID_REQUEST'
        });
});

test('an e2e test needs Playwright, but no backend', async () => {
    write(
        'domain-first.project-structure.config.json',
        JSON.stringify({
            project: { rootFolder: 'src' },
            frontend: { react: { framework: 'react' } }
        })
    );
    await expect(newTest({ name: 'checkout' })).rejects.toMatchObject({
        code: 'E2E_NOT_CONFIGURED'
    });
    write('playwright.config.ts', playwrightConfig);
    await newTest({ name: 'checkout' });
    expect(read('specs/e2e/checkout/checkout.e2e.spec.ts')).toContain(
        "import { expect, test } from '@playwright/test'\n\ntest.describe('checkout'"
    );
});
