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
import { NestedName } from '../nested-name';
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
    /** As for widgets: the last segment names the folder, the path the file. */
    const placeOf = (name: string) => {
        const { folders, folderName, fileName } = new NestedName(name);
        return {
            segments: [...folders, folderName],
            specName: `${fileName}.e2e.spec.ts`
        };
    };
    const specPath = (name: string) => {
        const { segments, specName } = placeOf(name);
        return path.join(root, e2eFolder, ...segments, specName);
    };
    const name = await input({
        key: 'name',
        message: 'Name (folders split by "/"): ',
        validate: (value) => {
            const error = NestedName.validate(value);
            if (error !== true) return error;
            const { segments, specName } = placeOf(value);
            if (!segments.every((segment) => kebabName.test(segment)))
                return 'Use lowercase kebab-case, e.g. sign-up or checkout/pay-by-card.';
            return new File(specPath(value)).exists
                ? `${[e2eFolder, ...segments, specName].join('/')} already exists.`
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

    const { segments, specName } = placeOf(name);
    const title = segments
        .map((segment) => new UnknownFormatNaming(segment).withSpaces)
        .join(' / ');
    const folder = new Folder(root).subitem([
        ...e2eFolder.split('/'),
        ...segments
    ]);
    folder.createFile(specName, renderE2eTest(title, specPath(name), chosen));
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
