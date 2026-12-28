import { ConfigFile } from '../config-file';
import { File, type Folder } from '../file-system';
import {
    checkbox,
    isNonInteractive,
    RequestError,
    report,
    Separator,
    select
} from '../interaction';
import {
    findSpecTargets,
    isUnitOnly,
    type SpecTarget,
    takenNames
} from '../module-specs';
import { readAliases, resolveSpecifier } from '../project-lint';
import { ProjectRoot } from '../project-root';
import {
    type Fixture,
    findFixtures,
    fixturesToAdd,
    withFixtures
} from '../test-fixtures';
import { noTestingLibraryMessage } from './add-tests';

export const noFixturesMessage = 'No fixtures yet: add one with New fixture.';

const refuse = (code: string, message: string) => {
    if (isNonInteractive()) throw new RequestError(code, message);
    report(message);
};

/** Creates the data of the chosen fixtures before each test of a spec. */
export const addFixtureToTestUseCase = async (ownerFolder: Folder) => {
    const { testingLibrary } = ConfigFile.backend;
    if (!testingLibrary)
        return refuse(
            'TESTING_LIBRARY_NOT_CONFIGURED',
            noTestingLibraryMessage
        );
    if (!findFixtures().length)
        return refuse('TARGET_NOT_FOUND', noFixturesMessage);

    // The domain model and endpoints with replaced handlers need no data
    const targets = findSpecTargets(ownerFolder.path).filter(
        (target) => !isUnitOnly(target) && new File(target.specFile).exists
    );
    if (!targets.length)
        return refuse(
            'TARGET_NOT_FOUND',
            'No specs that need data here yet: add one with New test.'
        );

    const groups = [...new Set(targets.map(({ group }) => group))];
    const target = await select<SpecTarget>({
        key: 'module',
        id: ({ id }) => id,
        message: 'Test:',
        choices: groups.flatMap((group) => [
            new Separator(`── ${group}`),
            ...targets
                .filter((target) => target.group === group)
                .map((value) => ({ name: value.label, value }))
        ]),
        pageSize: 20,
        loop: false
    });

    const aliases = readAliases(new ProjectRoot().path);
    const fixtures = fixturesToAdd(target.specFile, (specifier, file) =>
        resolveSpecifier(specifier, file, aliases)
    );
    if (!fixtures.length)
        return refuse(
            'TARGET_NOT_FOUND',
            'This test already uses every fixture.'
        );

    const chosen = await checkbox<Fixture>({
        key: 'fixtures',
        id: ({ name }) => name,
        message: 'Fixtures:',
        choices: fixtures.map((value) => ({ name: value.name, value })),
        required: true,
        pageSize: 20,
        loop: false
    });

    const spec = new File(target.specFile);
    spec.update(
        withFixtures(
            spec.data,
            target.specFile,
            chosen,
            testingLibrary,
            takenNames
        )
    );
    for (const { name, takesParameters } of chosen)
        if (takesParameters)
            report(`${name} takes parameters: pass them in beforeEach.`);
};
