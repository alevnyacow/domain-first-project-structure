import { ConfigFile } from '../config-file';
import { File, type Folder } from '../file-system';
import {
    checkbox,
    isNonInteractive,
    RequestError,
    report,
    Separator
} from '../interaction';
import {
    developmentOnlyReason,
    findSpecTargets,
    integrationRun,
    isInMemoryInDevelopment,
    isUnitOnly,
    needsInlineHandlersNext,
    readWiringContext,
    renderSpec,
    type SpecTarget
} from '../module-specs';
import { assertRestAdapterWired } from '../rest-adapter-wire';

export const noTestingLibraryMessage =
    'No testing library is configured: add Vitest with df-integration.';

/**
 * Adds a spec next to each chosen module that has none. The same spec runs
 * in the test and in the development environment.
 */
export const addTestsUseCase = async (ownerFolder: Folder) => {
    const { testingLibrary } = ConfigFile.backend;
    if (!testingLibrary) {
        if (isNonInteractive())
            throw new RequestError(
                'TESTING_LIBRARY_NOT_CONFIGURED',
                noTestingLibraryMessage
            );
        report(noTestingLibraryMessage);
        return;
    }

    const all = findSpecTargets(ownerFolder.path);
    const targets = all.filter(({ specFile }) => !new File(specFile).exists);
    if (!targets.length) {
        const message = all.length
            ? 'Every module here already has a spec.'
            : 'No modules to test here yet.';
        if (isNonInteractive())
            throw new RequestError('TARGET_NOT_FOUND', message);
        report(message);
        return;
    }

    const reasons = new Set(targets.map(({ unavailable }) => unavailable));
    if (!isNonInteractive() && !reasons.has(undefined)) {
        for (const reason of reasons)
            report(`Endpoints can't get a spec yet: ${reason}.`);
        return;
    }

    const groups = [...new Set(targets.map(({ group }) => group))];
    const chosen = await checkbox<SpecTarget>({
        key: 'modules',
        id: ({ id }) => id,
        message: 'Modules to test:',
        choices: groups.flatMap((group) => [
            new Separator(`── ${group}`),
            ...targets
                .filter((target) => target.group === group)
                .map((value) => ({
                    name: value.label,
                    value,
                    // A request gets the reason as an error below
                    disabled:
                        !isNonInteractive() &&
                        value.unavailable &&
                        `(${value.unavailable})`
                }))
        ]),
        required: true,
        pageSize: 20,
        loop: false
    });

    const unavailable = chosen.find((target) => target.unavailable);
    if (unavailable) {
        assertRestAdapterWired();
        throw new RequestError(
            'TARGET_NOT_AVAILABLE',
            `${unavailable.id} can't get a spec: ${unavailable.unavailable}.`
        );
    }

    const context = readWiringContext();
    let developmentOnly = false;
    for (const target of chosen) {
        const reason = developmentOnlyReason(target, context);
        new File(target.specFile).data = renderSpec(
            target,
            testingLibrary,
            reason
        );
        if (reason) {
            developmentOnly = true;
            report(
                `The spec of ${target.className} is skipped in the test environment: ${reason}.`
            );
        }
        if (isInMemoryInDevelopment(target))
            report(
                `${target.className} is in-memory in development too: its spec never reaches the database.`
            );
    }

    if (
        testingLibrary === 'vitest' &&
        chosen.some(({ endpoint }) => endpoint) &&
        needsInlineHandlersNext()
    )
        report(
            'Specs of endpoints import @domain-first/handlers-next: add it to test.server.deps.inline in vitest.config.ts, or run the Vitest integration of df-integration again.'
        );

    const run = integrationRun();
    if (run === 'outdated' && !chosen.every(isUnitOnly))
        report(
            'test:integration does not run specs next to modules yet: run df-upgrade.'
        );
    else if (run === 'missing' && developmentOnly)
        report(
            'Skipped specs run with test:integration: add Testcontainers with df-integration.'
        );
};
