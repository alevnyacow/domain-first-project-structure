import { ConfigFile } from '../config-file';
import type { Folder } from '../file-system';
import { input } from '../interaction';
import { createFolderedModule, moduleFile } from '../module-layout';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { wireNewModuleDependencies } from './wire-dependency';

export const scaffoldNewApplicationService = async (
    boundedContextFolder: Folder
) => {
    const name = await input({ key: 'name', message: 'Name: ' });
    const naming = new UnknownFormatNaming(name);

    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    const wiringFolder = boundedContextFolder.subitem([
        'wiring',
        'application-services'
    ]);

    createFolderedModule(
        boundedContextFolder,
        'application-service',
        naming.fileName,
        `
export class ${naming.ClassName}ApplicationService {

}
            `.trim()
    );

    if (withWiring) {
        const wireFile = wiringFolder.createFile(
            `wire-${naming.fileName}-application-service.ts`,
            `
import { wireClass } from '@domain-first/wire'
import { ${naming.ClassName}ApplicationService } from '../../${moduleFile('application-service', naming.fileName).replace(/\.ts$/, '')}'

export const wire${naming.ClassName}ApplicationService = wireClass(
    ${naming.ClassName}ApplicationService,
    []
)
            `.trim()
        );

        await wireNewModuleDependencies(boundedContextFolder, wireFile);
    }
};
