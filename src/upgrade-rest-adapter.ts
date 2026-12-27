import path from 'node:path';
import { File } from './file-system';
import { projectImports } from './module-move';
import { ProjectRoot } from './project-root';
import {
    restAdapterWireFile,
    restAdapterWireSource,
    restGeneratorState
} from './rest-adapter-wire';
import { findRestEndpointGenerator } from './rest-endpoint-generator-files';
import { relative, rootFolderOf } from './upgrade-rest-root';
import type { UpgradeContext, UpgradeStep } from './upgrade-steps';
import {
    type ConfiguredEnvBranches,
    resolveEnvBranches
} from './wire-branches';

const backendOf = ({ config }: UpgradeContext) =>
    (config.backend ?? {}) as {
        domainFirstPackages?: string[];
        envBranches?: ConfiguredEnvBranches;
    };

const readGenerator = (context: UpgradeContext) => {
    const rootFolder = rootFolderOf(context);
    if (
        !rootFolder ||
        !backendOf(context).domainFirstPackages?.includes('@domain-first/wire')
    )
        return undefined;
    const shared = path.join(
        new ProjectRoot().path,
        rootFolder,
        'shared-kernel'
    );
    const files = findRestEndpointGenerator(shared);
    const state = restGeneratorState(shared);
    return files && state && { shared, files, state };
};

const title =
    'Pass the REST adapter to the endpoint generator through its wire';

export const restAdapterStep: UpgradeStep = {
    id: 'rest-adapter',
    kind: 'required',
    title,
    detect: (context) => readGenerator(context)?.state.status === 'convertible',
    plan: (context) => {
        const generator = readGenerator(context);
        if (generator?.state.status !== 'convertible') return [];
        const { shared, files, state } = generator;
        const { name, importLine } = state.conversion.adapter;
        const { test } = resolveEnvBranches(backendOf(context).envBranches);
        const adapter = importLine ? name : 'the adapter placeholder';
        const created = [
            ...projectImports(new ProjectRoot().path).codeFiles
        ].filter(([, content]) =>
            new RegExp(`\\bnew\\s+${files.typeName}\\s*\\(`).test(content)
        );
        return [
            `${relative(restAdapterWireFile(shared))}: ${test ? `mockAdapter in ${test}, ${adapter} in other environments` : adapter}`,
            `${relative(files.typeFile)}: takes the adapter in its constructor`,
            `${relative(files.wireFile)}: gets wireRestAdapter`,
            ...(test
                ? [
                      `Existing specs that call endpoints with requests of the framework in the ${test} environment get mockAdapter there: pass them { pathParams, queryParams, body } instead`
                  ]
                : []),
            ...created.map(
                ([file]) =>
                    `${relative(file)} creates the generator itself: pass an adapter there`
            )
        ];
    },
    apply: (context) => {
        const generator = readGenerator(context);
        if (generator?.state.status !== 'convertible') return;
        const { shared, files, state } = generator;
        const { conversion } = state;
        new File(restAdapterWireFile(shared)).data = restAdapterWireSource(
            conversion.adapter,
            resolveEnvBranches(backendOf(context).envBranches)
        );
        new File(files.typeFile).update(conversion.generator);
        new File(files.wireFile).update(conversion.wire);
    }
};

export const restAdapterManualStep: UpgradeStep = {
    id: 'rest-adapter-manual',
    kind: 'manual',
    title,
    detect: (context) => readGenerator(context)?.state.status === 'manual',
    plan: (context) => {
        const generator = readGenerator(context);
        if (generator?.state.status !== 'manual') return [];
        const { shared, files, state } = generator;
        return [
            `${relative(files.typeFile)} can't be changed automatically: ${state.reason}. Export wireRestAdapter from ${relative(restAdapterWireFile(shared))}, an envBranchedWire of wireValue(mockAdapter) in test and wireValue(<your adapter>) elsewhere, add it to ${relative(files.wireFile)}, take the adapter in the constructor and pass this.adapter to every createEndpoint(...). Until then df-scaffold creates no endpoints and Add test no specs for them.`
        ];
    }
};

/** The first major whose `mockAdapter` takes path parameters. */
const mockAdapterMajor = 8;

const declaredRestMajor = () => {
    const manifest = new File(
        path.join(new ProjectRoot().path, 'package.json')
    );
    if (!manifest.exists) return undefined;
    const { dependencies, devDependencies } = JSON.parse(manifest.data);
    const range = { ...devDependencies, ...dependencies }[
        '@domain-first/handlers-rest'
    ];
    const major = /^[\^~>=v\s]*(\d+)/.exec(range ?? '')?.[1];
    return major === undefined ? undefined : Number(major);
};

export const restAdapterPackageStep: UpgradeStep = {
    id: 'rest-adapter-package',
    kind: 'manual',
    title: 'Update @domain-first/handlers-rest',
    detect: (context) =>
        !!readGenerator(context) &&
        (declaredRestMajor() ?? mockAdapterMajor) < mockAdapterMajor,
    plan: () => [
        `npm i @domain-first/handlers-rest@latest: wire-rest-adapter.ts imports mockAdapter, which version ${declaredRestMajor()} in package.json lacks or has without path parameters`
    ]
};
