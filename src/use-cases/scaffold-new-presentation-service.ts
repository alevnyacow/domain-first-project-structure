import { ConfigFile } from '../config-file';
import type { Folder } from '../file-system';
import { input } from '../interaction';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { wireNewModuleDependencies } from './wire-dependency';

/**
 * Creates the service class and its factory. Returns the
 * factory file, or undefined without wiring.
 */
export const createPresentationService = (
    boundedContextFolder: Folder,
    name: string,
    classFile?: (className: string) => string,
    /** A wire next to this one the service gets. */
    dependency?: { wireName: string; fileName: string }
) => {
    const naming = new UnknownFormatNaming(name);
    const className = `${naming.ClassName}PresentationService`;

    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    const wiringFolder = boundedContextFolder.subitem([
        'wiring',
        'presentation-services'
    ]);

    const presentationServicesFolder = boundedContextFolder.subitem([
        'presentation',
        'services'
    ]);
    presentationServicesFolder.createFile(
        `${naming.fileName}-presentation-service.ts`,
        classFile?.(className) ??
            `
export class ${className} {

}
            `.trim()
    );

    if (withWiring) {
        return wiringFolder.createFile(
            `wire-${naming.fileName}-presentation-service.ts`,
            `
import { wireClass } from '@domain-first/wire'
import { ${naming.ClassName}PresentationService } from '../../presentation/services/${naming.fileName}-presentation-service'${
                dependency
                    ? `\nimport { ${dependency.wireName} } from './${dependency.fileName}'`
                    : ''
            }

export const wire${naming.ClassName}PresentationService = wireClass(
    ${naming.ClassName}PresentationService,
    [${dependency?.wireName ?? ''}]
)
            `.trim()
        );
    }

    return undefined;
};

export const scaffoldNewPresentationService = async (
    boundedContextFolder: Folder
) => {
    const name = await input({ key: 'name', message: 'Name: ' });

    const wireFile = createPresentationService(boundedContextFolder, name);

    if (wireFile) {
        await wireNewModuleDependencies(boundedContextFolder, wireFile);
    }
};
