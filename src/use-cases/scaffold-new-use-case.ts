import { ConfigFile } from '../config-file';
import type { Folder } from '../file-system';
import { input } from '../interaction';
import { createFolderedModule, moduleFile } from '../module-layout';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { wireNewModuleDependencies } from './wire-dependency';

export const scaffoldNewUseCase = async (boundedContextFolder: Folder) => {
    const useCaseName = await input({ key: 'name', message: 'Name: ' });
    const naming = new UnknownFormatNaming(useCaseName);

    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    createFolderedModule(
        boundedContextFolder,
        'use-case',
        naming.fileName,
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

    if (withWiring) {
        const wireFile = boundedContextFolder
            .subitem(['wiring', 'use-cases'])
            .createFile(
                `wire-${naming.fileName}-use-case.ts`,
                `
import { wireClass } from '@domain-first/wire'
import { ${naming.ClassName}UseCase } from '../../${moduleFile('use-case', naming.fileName).replace(/\.ts$/, '')}'

export const wire${naming.ClassName}UseCase = wireClass(
    ${naming.ClassName}UseCase,
    []
)

`.trim()
            );

        await wireNewModuleDependencies(boundedContextFolder, wireFile);
    }
};
