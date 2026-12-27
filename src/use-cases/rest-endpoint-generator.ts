import path from 'node:path';
import { ConfigFile } from '../config-file';
import { File, type Folder } from '../file-system';
import {
    frameworkAdapterSource,
    restAdapterWireFile,
    restAdapterWireName,
    restAdapterWireSource
} from '../rest-adapter-wire';
import type { RestAdapter } from '../rest-adapters';
import {
    findRestEndpointGenerator,
    restEndpointGeneratorName
} from '../rest-endpoint-generator-files';
import { createPresentationService } from './scaffold-new-presentation-service';

/** The class with its adapter injected: `wire-rest-adapter.ts` selects it. */
const wiredGenerator = (className: string) =>
    `
import {
    type Adapter,
    type EndpointGenerator,
    createEndpoint,
    invalidRequest
} from '@domain-first/handlers-rest'

export class ${className} {
    constructor(private readonly adapter: Adapter<any[], any>) {}

    get withoutGuards(): EndpointGenerator {
        return createEndpoint({
            errors: [invalidRequest()]
        })(this.adapter) as EndpointGenerator
    }
}
`.trim();

/** Without wiring the adapter is a constant or an import of the module. */
const standaloneGenerator = (
    className: string,
    framework: RestAdapter | undefined
) => {
    const { name, importLine } = frameworkAdapterSource(framework);
    return `
import {
${importLine ? '' : '    type Adapter,\n'}    type EndpointGenerator,
    createEndpoint,
    invalidRequest
} from '@domain-first/handlers-rest'
${
    importLine ??
    `
/**
 * The adapter of your HTTP framework.
 */
const adapter = undefined as unknown as Adapter<any[], any>`
}

export class ${className} {
    get withoutGuards(): EndpointGenerator {
        return createEndpoint({
            errors: [invalidRequest()]
        })(${name}) as EndpointGenerator
    }
}
`.trim();
};

/**
 * The one endpoint generator of the project: a Shared Kernel presentation
 * service, scaffolded like any other. Every generating method is a getter
 * typed as `EndpointGenerator`. With wiring its adapter is `mockAdapter` in
 * the test environment. In the others it is the one of the `adapter`
 * framework, or a placeholder without a framework.
 */
export const scaffoldRestEndpointGenerator = (
    sharedFolder: Folder,
    { adapter: framework }: { adapter?: RestAdapter } = {}
) => {
    const existing = findRestEndpointGenerator(sharedFolder.path);
    const wired =
        ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire') &&
        // A generator that is kept may not take the adapter yet
        (!existing ||
            new File(existing.typeFile).data.includes('this.adapter'));
    const wireFile = restAdapterWireFile(sharedFolder.path);
    if (wired)
        new File(wireFile).data = restAdapterWireSource(
            frameworkAdapterSource(framework)
        );
    return createPresentationService(
        sharedFolder,
        restEndpointGeneratorName,
        (className) =>
            wired
                ? wiredGenerator(className)
                : standaloneGenerator(className, framework),
        wired
            ? {
                  wireName: restAdapterWireName,
                  fileName: path.basename(wireFile, '.ts')
              }
            : undefined
    );
};
