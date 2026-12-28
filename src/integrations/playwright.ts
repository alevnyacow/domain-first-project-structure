import path from 'node:path';
import { File } from '../file-system';
import { ProjectRoot } from '../project-root';
import {
    connectE2eDatabase,
    e2eDatabaseDescriptions,
    playwrightScripts
} from './e2e-database';
import { addGitignoreEntry } from './gitignore';
import { addPackageScripts, describeScripts } from './package-scripts';

export const playwrightConfig = `import { defineConfig, devices } from '@playwright/test';

// Set by specs/e2e/run.ts, which starts a separate app against a database in a container
const ownPort = process.env.E2E_PORT;
const port = ownPort ?? '3000';
const url = \`http://localhost:\${port}\`;
const startApp = ownPort ? \`npm run dev -- --port \${port}\` : 'npm run dev';

export default defineConfig({
    testDir: './specs/e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 1 : undefined,
    reporter: 'html',
    use: {
        baseURL: url,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure'
    },

    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] }
        },
        {
            name: 'firefox',
            use: { ...devices['Desktop Firefox'] }
        },
        {
            name: 'webkit',
            use: { ...devices['Desktop Safari'] }
        },
        {
            name: 'Mobile Chrome',
            use: { ...devices['Pixel 5'] }
        },
        {
            name: 'Mobile Safari',
            use: { ...devices['iPhone 12'] }
        }
    ],

    webServer: {
        // Playwright only stops the dev server on a clean shutdown. If its process dies any other
        // way (SIGHUP, SIGKILL), the dev server lives on in its own process group, so it is killed
        // as soon as Playwright is gone.
        command:
            process.platform === 'win32'
                ? startApp
                : \`\${startApp} & while kill -0 \${process.pid} 2>/dev/null && kill -0 $! 2>/dev/null; do sleep 1; done; kill 0\`,
        url,
        timeout: 120000,
        // The app you develop with works with another database
        reuseExistingServer: !ownPort && !process.env.CI
    }
});
`;

const exampleSpec = `import { expect, test } from '@playwright/test';

test.describe('home page', () => {
    test('opens the home page', async ({ page, baseURL }) => {
        await page.goto('/');
        await expect(page).toHaveURL(\`\${baseURL}/\`);
    });
});
`;

const exampleReadme = `# Home page e2e cases

## User Stories

1. Guest opens \`/\` and stays on the home page.
`;

const gitignoreEntries = [
    '/test-results/',
    '/playwright-report/',
    '/blob-report/',
    '/playwright/.cache/',
    '/playwright/.auth/'
];

export const addPlaywright = async (): Promise<string[]> => {
    const root = new ProjectRoot().path;
    const manifestFile = new File(path.join(root, 'package.json'));
    const manifest = JSON.parse(manifestFile.data);
    const dependencies = {
        ...manifest.dependencies,
        ...manifest.devDependencies
    };
    const configFile = new File(path.join(root, 'playwright.config.ts'));
    if (!configFile.exists || configFile.data !== playwrightConfig) {
        configFile.data = playwrightConfig;
    }
    // The example is a starting point; edits to it are never overwritten.
    const exampleFolder = path.join(root, 'specs/e2e/home');
    for (const [name, content] of [
        ['home.e2e.spec.ts', exampleSpec],
        ['README.MD', exampleReadme]
    ]) {
        const file = new File(path.join(exampleFolder, name));
        if (!file.exists) file.data = content;
    }
    for (const entry of gitignoreEntries) addGitignoreEntry(root, entry);

    const { connected, selected, notes } = await connectE2eDatabase(root);
    const scripts = connected
        ? selected
        : await addPackageScripts(manifestFile, playwrightScripts);

    return [
        ...(dependencies['@playwright/test']
            ? []
            : ['npm install --save-dev @playwright/test']),
        'npx playwright install --with-deps',
        ...notes,
        ...describeScripts(
            scripts,
            connected
                ? e2eDatabaseDescriptions
                : {
                      'test:e2e': 'run end-to-end specs from specs/e2e'
                  }
        )
    ];
};
