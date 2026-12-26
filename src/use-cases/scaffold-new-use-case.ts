import { ConfigFile } from '../config-file';
import type { Folder } from '../file-system';
import { input } from '../interaction';
import { UnknownFormatNaming } from '../unknown-format-naming';
import {
    assertUseCaseFolders,
    folderOfUseCase,
    indexOfUseCase
} from '../use-case-layout';
import { wireNewModuleDependencies } from './wire-dependency';

export const scaffoldNewUseCase = async (boundedContextFolder: Folder) => {
    assertUseCaseFolders(boundedContextFolder.path);

    const useCaseName = await input({ key: 'name', message: 'Name: ' });
    const naming = new UnknownFormatNaming(useCaseName);
    const folder = boundedContextFolder.subitem([
        folderOfUseCase(naming.fileName)
    ]);

    const scaffoldUnitTests = Boolean(ConfigFile.backend.testingLibrary);

    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    folder.createFile(
        `${naming.fileName}-use-case.ts`,
        ConfigFile.backend.domainFirstPackages.includes(
            '@domain-first/handlers'
        )
            ? /** implementation with @domain-first */
              `
import { defineHandler } from '@domain-first/handlers'

export class ${naming.ClassName}UseCase {
    constructor() {}

    static inputSchema = {}
    static outputSchema = {}

    handle = defineHandler({
        inputSchema: ${naming.ClassName}UseCase.inputSchema,
        outputSchema: ${naming.ClassName}UseCase.outputSchema,
        handler: async (input) => {
            return {}
        }
    })
}
        `.trim()
            : /**
               * implementation without @domain-first/handlers
               */
              `
export class ${naming.ClassName}UseCase {

}
`.trim()
    );

    folder.file('index.ts').addLineIfMissing(indexOfUseCase(naming.fileName));

    if (scaffoldUnitTests) {
        folder.createFile(
            `${naming.fileName}-use-case.spec.ts`,
            `
import { describe, test, expect, beforeEach } from '${ConfigFile.backend.testingLibrary}'
${
    withWiring
        ? `import { type ${naming.ClassName}UseCase } from './${naming.fileName}-use-case'
import { wire${naming.ClassName}UseCase } from '../../../wiring/use-cases/wire-${naming.fileName}-use-case'`
        : `import { ${naming.ClassName}UseCase } from './${naming.fileName}-use-case'`
}

let ${naming.variableName}UseCase: ${naming.ClassName}UseCase

beforeEach(() => {
    ${naming.variableName}UseCase = ${withWiring ? `wire${naming.ClassName}UseCase()` : `new ${naming.ClassName}UseCase()`}
})

describe('${naming.withSpaces} use case', () => {
    test('can be ${withWiring ? 'wired' : 'created'}', () => {
        expect(${naming.variableName}UseCase).toBeDefined()
    })
})
            `.trim()
        );
    }

    if (withWiring) {
        const wireFile = boundedContextFolder
            .subitem(['wiring', 'use-cases'])
            .createFile(
                `wire-${naming.fileName}-use-case.ts`,
                `
import { wireClass } from '@domain-first/wire'
import { ${naming.ClassName}UseCase } from '../../${folderOfUseCase(naming.fileName)}/${naming.fileName}-use-case'

export const wire${naming.ClassName}UseCase = wireClass(
    ${naming.ClassName}UseCase,
    []
)

`.trim()
            );

        await wireNewModuleDependencies(boundedContextFolder, wireFile);
    }
};
