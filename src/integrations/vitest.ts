import path from 'node:path';
import { ConfigFile } from '../config-file';
import { File } from '../file-system';
import { confirm } from '../interaction';
import { ProjectRoot } from '../project-root';
import { addGitignoreEntry } from './gitignore';
import { addPackageScripts, describeScripts } from './package-scripts';
import {
    addTestFullScript,
    testFullDescription,
    testFullScript,
    vitestScripts
} from './test-full';

export const vitestConfig = (
    rootFolder: string,
    inlineHandlersNext: boolean
) => {
    const folder = (subpath: string) =>
        JSON.stringify(
            path.posix.join(rootFolder.replaceAll('\\', '/'), subpath)
        );
    const server = inlineHandlersNext
        ? `,
        server: {
            deps: {
                // Imports \`next/headers\` without an extension, which only a bundler can resolve
                inline: ['@domain-first/handlers-next']
            }
        }`
        : '';
    return `import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        tsconfigPaths: true
    },
    test: {
        // Playwright runs end-to-end specs, test:integration runs integration ones
        exclude: [...configDefaults.exclude, 'specs/e2e/**', 'specs/integration/**'],
        coverage: {
            provider: 'v8',
            include: [${folder('bounded-contexts/**/*.ts')}, ${folder('shared-kernel/**/*.ts')}],
            exclude: [
                '**/*.spec.ts',
                ${folder('shared-kernel/infrastructure/**')},
                ${folder('bounded-contexts/**/infrastructure/**')},
                ${folder('bounded-contexts/**/presentation/rest/**')},
                ${folder('shared-kernel/wiring/**')},
                ${folder('bounded-contexts/**/wiring/**')}
            ],
            reporter: [['text', { skipFull: true }], 'html']
        }${server}
    }
});
`;
};

export const addVitest = async (): Promise<string[]> => {
    const config = ConfigFile.Instance.data;
    if (
        ConfigFile.backend.testingLibrary &&
        ConfigFile.backend.testingLibrary !== 'vitest' &&
        !(await confirm({
            key: 'replaceTestingLibrary',
            requestRequired: true,
            message: `Replace testing library "${ConfigFile.backend.testingLibrary}" with vitest for generated tests?`,
            default: false
        }))
    ) {
        return [];
    }
    const root = new ProjectRoot().path;
    const manifestFile = new File(path.join(root, 'package.json'));
    const manifest = JSON.parse(manifestFile.data);
    const dependencies = {
        ...manifest.dependencies,
        ...manifest.devDependencies
    };
    const selected = {
        ...(await addPackageScripts(manifestFile, vitestScripts)),
        ...(await addTestFullScript(manifestFile))
    };

    const configFile = new File(path.join(root, 'vitest.config.ts'));
    const content = vitestConfig(
        config.project.rootFolder,
        Boolean(dependencies['@domain-first/handlers-next'])
    );
    if (!configFile.exists || configFile.data !== content) {
        configFile.data = content;
    }
    if (ConfigFile.backend.testingLibrary !== 'vitest') {
        ConfigFile.update({
            backend: { ...ConfigFile.backend, testingLibrary: 'vitest' }
        });
    }
    addGitignoreEntry(root, '/coverage/');

    const missing = ['vitest', '@vitest/coverage-v8'].filter(
        (name) => !dependencies[name]
    );
    return [
        ...(missing.length
            ? [`npm install --save-dev ${missing.join(' ')}`]
            : []),
        ...describeScripts(selected, {
            test: 'run specs in the test environment',
            'test:coverage':
                'run specs in the test environment with a V8 coverage report in coverage/',
            [testFullScript]: testFullDescription
        })
    ];
};
