import path from 'node:path';
import { kebabName } from '../backend-module-move';
import { File, Folder } from '../file-system';
import {
    e2eFolder,
    e2eHasDatabase,
    e2eIsConfigured
} from '../integrations/e2e-database';
import {
    checkbox,
    input,
    isNonInteractive,
    RequestError,
    report
} from '../interaction';
import { takenNames } from '../module-specs';
import { ProjectRoot } from '../project-root';
import { type Fixture, findFixtures, fixtureVariable } from '../test-fixtures';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { relativeImport } from '../wiring';

export const noPlaywrightMessage =
    'Playwright is not set up: add it with df-integration.';

/** Each test creates its own data, so fixtures are called inside of it. */
const renderE2eTest = (
    title: string,
    specFile: string,
    fixtures: Fixture[]
) => {
    const names = new Set([...takenNames, 'page']);
    const calls = fixtures.map(({ name }) => {
        const variable = fixtureVariable(name, names);
        names.add(variable);
        return `        const ${variable} = await ${name}()\n`;
    });
    return `
import { expect, test } from '@playwright/test'
${fixtures.map(({ name, file }) => `import { ${name} } from '${relativeImport(specFile, file)}'\n`).join('')}
test.describe('${title}', () => {
    test('opens the page', async ({ page }) => {
${calls.length ? `${calls.join('')}\n` : ''}        await page.goto('/')

        await expect(page).toHaveURL('/')
    })
})
`.trimStart();
};

const renderReadme = (
    title: string
) => `# ${title[0].toUpperCase()}${title.slice(1)} e2e cases

## User Stories

1. 
`;

/** An end-to-end spec of Playwright: a scenario of the whole app. */
export const addE2eTestUseCase = async () => {
    const root = new ProjectRoot().path;
    if (!e2eIsConfigured(root)) {
        if (isNonInteractive())
            throw new RequestError('E2E_NOT_CONFIGURED', noPlaywrightMessage);
        report(noPlaywrightMessage);
        return;
    }
    const specPath = (name: string) =>
        path.join(root, e2eFolder, name, `${name}.e2e.spec.ts`);
    const name = await input({
        key: 'name',
        message: 'Name (e.g. checkout): ',
        validate: (value) => {
            if (!kebabName.test(value))
                return 'Use lowercase kebab-case, e.g. checkout or sign-up.';
            return new File(specPath(value)).exists
                ? `${e2eFolder}/${value}/${value}.e2e.spec.ts already exists.`
                : true;
        }
    });
    const fixtures = findFixtures();
    const chosen = fixtures.length
        ? await checkbox<Fixture>({
              key: 'fixtures',
              id: ({ name }) => name,
              message: 'Fixtures:',
              choices: fixtures.map((value) => ({ name: value.name, value })),
              pageSize: 20,
              loop: false
          })
        : [];

    const title = new UnknownFormatNaming(name).withSpaces;
    const folder = new Folder(root).subitem([...e2eFolder.split('/'), name]);
    folder.createFile(
        `${name}.e2e.spec.ts`,
        renderE2eTest(title, specPath(name), chosen)
    );
    const readme = path.join(folder.path, 'README.MD');
    if (!new File(readme).exists)
        folder.createFile('README.MD', renderReadme(title));

    for (const { name, takesParameters } of chosen)
        if (takesParameters)
            report(`${name} takes parameters: pass them in the test.`);
    if (chosen.length && !e2eHasDatabase(root))
        report(
            'End-to-end specs run against the database you develop with, fixtures write there too: add Testcontainers with df-integration to give them their own.'
        );
};
