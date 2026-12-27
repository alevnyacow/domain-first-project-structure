import path from 'node:path';
import { File } from './file-system';
import {
    configImport,
    configTitle,
    integrationInclude,
    legacyConfigImport,
    legacyConfigTitle,
    legacyIntegrationInclude
} from './integrations/testcontainers';
import { sourceSpecPatterns } from './module-specs';
import { ProjectRoot } from './project-root';
import { rootFolderOf } from './upgrade-rest-root';
import type { UpgradeContext, UpgradeStep } from './upgrade-steps';

const configPath = 'specs/integration/vitest.config.ts';

/** The config, while it doesn't run the specs next to modules. */
const outdatedConfig = (context: UpgradeContext) => {
    const rootFolder = rootFolderOf(context);
    const file = new File(path.join(new ProjectRoot().path, configPath));
    if (!rootFolder || !file.exists) return undefined;
    return sourceSpecPatterns(rootFolder).every((pattern) =>
        file.data.includes(pattern)
    )
        ? undefined
        : { file, rootFolder };
};

/** The parts to replace are as generated. */
const isGenerated = ({ data }: File) =>
    [legacyIntegrationInclude, legacyConfigImport].every((part) =>
        data.includes(part)
    );

export const integrationConfigStep: UpgradeStep = {
    id: 'integration-config',
    kind: 'optional',
    title: 'Run the specs next to modules with test:integration too',
    detect: (context) => {
        const config = outdatedConfig(context);
        return !!config && isGenerated(config.file);
    },
    plan: () => [
        `${configPath}: include gets the specs of bounded contexts and the Shared Kernel, except those of the domain model and of REST endpoints`,
        'Existing specs will also run in the development environment, against the container: those that expect an empty database or test implementations may fail there'
    ],
    apply: (context) => {
        const config = outdatedConfig(context);
        config?.file.update(
            config.file.data
                .replace(legacyIntegrationInclude, () =>
                    integrationInclude(config.rootFolder)
                )
                .replace(legacyConfigTitle, configTitle)
                .replace(legacyConfigImport, configImport)
        );
    }
};

export const integrationConfigManualStep: UpgradeStep = {
    id: 'integration-config-manual',
    kind: 'manual',
    title: 'Run the specs next to modules with test:integration too',
    detect: (context) => {
        const config = outdatedConfig(context);
        return !!config && !isGenerated(config.file);
    },
    plan: (context) => [
        `${configPath} was changed by hand: add ${sourceSpecPatterns(
            rootFolderOf(context) ?? ''
        )
            .map((pattern) => `'${pattern}'`)
            .join(
                ' and '
            )} to test.include, so test:integration runs the specs next to modules. Specs of the domain model and of REST endpoints can be left out with test.exclude.`
    ]
};
