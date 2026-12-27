import { ConfigFile } from '../config-file';
import type { Folder } from '../file-system';
import { input } from '../interaction';
import { createFolderedModule, moduleFile } from '../module-layout';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { wireNewModuleDependencies } from './wire-dependency';

export const scaffoldNewDomainService = async (
    boundedContextFolder: Folder
) => {
    const portName = await input({ key: 'name', message: 'Name:' });
    const naming = new UnknownFormatNaming(portName);

    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    /**
     * Content.
     */
    createFolderedModule(
        boundedContextFolder,
        'domain-service',
        naming.fileName,
        `
export class ${naming.ClassName}DomainService {

}
        `.trim()
    );

    /**
     * Wiring.
     */
    if (withWiring) {
        const wireFile = boundedContextFolder
            .subitem(['wiring', 'domain-services'])
            .createFile(
                `wire-${naming.fileName}-domain-service.ts`,
                `
import { wireClass } from '@domain-first/wire'
import { ${naming.ClassName}DomainService } from '../../${moduleFile('domain-service', naming.fileName).replace(/\.ts$/, '')}'

export const wire${naming.ClassName}DomainService = wireClass(
    ${naming.ClassName}DomainService,
    []
)
            `.trim()
            );

        await wireNewModuleDependencies(boundedContextFolder, wireFile);
    }
};
