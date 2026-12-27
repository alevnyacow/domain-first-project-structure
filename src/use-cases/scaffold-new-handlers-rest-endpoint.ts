import path from 'node:path';
import { ConfigFile } from '../config-file';
import { Folder } from '../file-system';
import { ProjectRoot } from '../project-root';
import { assertRestAdapterWired } from '../rest-adapter-wire';
import { findRestEndpointGenerator } from '../rest-endpoint-generator-files';
import { endpointLayout } from '../rest-endpoints';
import { relativeImport, typeImportTarget } from '../wiring';
import { promptEndpointPlace } from './prompt-endpoint-place';
import { promptEndpointHandler } from './wire-dependency';

const sourceFolder = () =>
    new Folder(new ProjectRoot().path).subitem([
        ConfigFile.Instance.data.project.rootFolder
    ]);

/**
 * `<rootFolder>/presentation/rest/`: `wires.ts` and `restHandlers`.
 */
const sharedRestFolder = () => sourceFolder().subitem(['presentation', 'rest']);

export const scaffoldNewHandlersRestEndpoint = async (
    boundedContextFolder: Folder
) => {
    assertRestAdapterWired();
    const place = await promptEndpointPlace(boundedContextFolder);
    const { method } = place;
    const {
        context,
        group,
        className: endpointClassName,
        routePath,
        tag,
        endpointFile,
        wireFile
    } = endpointLayout(boundedContextFolder.path, place);
    const endpointFolder = new Folder(path.dirname(endpointFile));
    const withWiring =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire');

    /**
     * The generator is the Shared Kernel one; with wiring, the user picks
     * the handler from wired modules, otherwise it stays a placeholder.
     */
    const endpointGenerator = findRestEndpointGenerator(
        sourceFolder().subitem(['shared-kernel']).path
    );
    const handler = withWiring
        ? await promptEndpointHandler(boundedContextFolder)
        : undefined;

    /**
     * Endpoint class. With the Shared Kernel generator, `get handle()` calls
     * the service itself and doesn't compile until the user picks one of
     * its generating getters.
     */
    endpointFolder.createFile(
        `${method.toUpperCase()}.ts`,
        `
${
    endpointGenerator
        ? `import type { ${endpointGenerator.typeName} } from '${relativeImport(endpointFile, endpointGenerator.typeFile)}'`
        : `import { EndpointGenerator } from '@domain-first/handlers-rest'`
}${
    handler
        ? `
import type { ${handler.typeName} } from '${relativeImport(endpointFile, typeImportTarget(endpointFile, handler))}'`
        : ''
}

export class ${endpointClassName} {
    constructor(
        private readonly endpointGenerator: ${endpointGenerator?.typeName ?? 'EndpointGenerator'},
        private readonly handler: ${handler?.typeName ?? 'never'}
    ) {}

    get handle() {
        return this.endpointGenerator(this.handler.handle, {
            route: { method: '${method}', path: [${routePath.map((x) => `'${x}'`).join(', ')}] },
            tags: ['${tag}'],
        })
    }
}
        `.trim()
    );

    /**
     * Wiring.
     */
    if (withWiring) {
        const wiringFolder = new Folder(path.dirname(wireFile));
        const wireFileName = path.basename(wireFile, '.ts');
        /**
         * Positional: the handler can't be wired without the generator.
         */
        const dependencies = endpointGenerator
            ? [endpointGenerator, handler].filter((x) => !!x)
            : [];
        wiringFolder.createFile(
            `${wireFileName}.ts`,
            `
import { wireClass } from '@domain-first/wire'
import { ${endpointClassName} } from '${relativeImport(wireFile, endpointFile)}'
${dependencies
    .map(
        (x) =>
            `import { ${x.wireName} } from '${relativeImport(wireFile, x.wireFile)}'`
    )
    .join('\n')}

export const wire${endpointClassName} = wireClass(
    ${endpointClassName},
    [${dependencies.map((x) => x.wireName).join(', ')}]
)
        `.trim()
        );

        wiringFolder
            .file('index.ts')
            .addLineIfMissing(`export * from './${wireFileName}'`);

        /**
         * A controller, `(root)` included, is re-exported once: its
         * `index.ts` re-exports its endpoints.
         */
        boundedContextFolder
            .subitem(['wiring', 'presentation', 'rest'])
            .file('index.ts')
            .addLineIfMissing(`export * from './${group}'`);
        sharedRestFolder()
            .file('wires.ts')
            .addLineIfMissing(
                `export * from '../../bounded-contexts/${context}/wiring/presentation/rest/${group}'`
            );

        const restHandlersFile = sharedRestFolder().file('index.ts');
        if (!restHandlersFile.exists) {
            sharedRestFolder().createFile(
                'index.ts',
                `
import * as wires from './wires'

const restWires = Object.values(wires)

export const restHandlers = restWires.map(x => x().handle)
`.trim()
            );
        }
    }
};
