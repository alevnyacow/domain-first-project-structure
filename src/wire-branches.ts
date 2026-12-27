import path from 'node:path';
import { ConfigFile } from './config-file';
import { ProjectRoot } from './project-root';

export const defaultEnvBranches: { names: string[]; test?: string } = {
    names: ['test', 'development', 'production'],
    test: 'test'
};

export type ConfiguredEnvBranches = typeof defaultEnvBranches;

/**
 * The branches every `envBranchedWire` has: the test one gets the test
 * implementation, the others (`primary`) the primary one.
 */
export const resolveEnvBranches = (configured?: ConfiguredEnvBranches) => {
    const { names, test } = configured ?? defaultEnvBranches;
    return {
        names,
        test,
        primary: names.filter((name) => name !== test),
        custom: Boolean(configured)
    };
};

export type EnvBranches = ReturnType<typeof resolveEnvBranches>;

/** The branches of the project's config. */
export const envBranches = () =>
    resolveEnvBranches(
        ConfigFile.exists
            ? ConfigFile.Instance.data.backend?.envBranches
            : undefined
    );

/**
 * Whether generators ask for test implementations: not when the wire has
 * custom branches without a test one, since nothing would select them.
 */
export const offersTestImplementation = () => {
    const backend = ConfigFile.exists
        ? ConfigFile.Instance.data.backend
        : undefined;
    return !(
        backend?.domainFirstPackages.includes('@domain-first/wire') &&
        backend.envBranches &&
        backend.envBranches.test === undefined
    );
};

/**
 * The `envBranchedWire({...})` argument: the test branch first, then the
 * others in their configured order.
 */
export const envBranchedWireArgument = (
    testWire: string,
    primaryWire: string,
    { test, primary }: EnvBranches = envBranches()
) => {
    return `{\n${[
        ...(test ? [`    ${test}: ${testWire}`] : []),
        ...primary.map((name) => `    ${name}: ${primaryWire}`)
    ].join(',\n')}\n}`;
};

/**
 * The import of the Shared Kernel `envBranchedWire` from a wire in the
 * folder, however deep its bounded context is nested.
 */
export const envBranchedWireImport = (wireFolder: string) => {
    const relativePath = path
        .relative(
            wireFolder,
            path.join(
                new ProjectRoot().path,
                ConfigFile.Instance.data.project.rootFolder,
                'shared-kernel',
                'wiring',
                'env-branched-wire'
            )
        )
        .split(path.sep)
        .join('/');
    return `import { envBranchedWire } from '${relativePath.startsWith('.') ? relativePath : `./${relativePath}`}'`;
};

/** `env-branched-wire.ts` of the Shared Kernel for the configured branches. */
export const envBranchedWireSource = () => {
    const { names, custom } = envBranches();
    if (!custom)
        return `import { branchedWire } from '@domain-first/wire'

export const envBranchedWire = branchedWire(() => {
    return process.env.NODE_ENV ?? 'development' as 'test' | 'development' | 'production'
});`;
    return `import { branchedWire } from '@domain-first/wire'

export type EnvBranch = ${names.map((name) => `'${name}'`).join(' | ')}

/**
 * The branch this process runs in. Write how it is selected:
 * until then, this function doesn't compile.
 */
const currentBranch = (): EnvBranch => {
}

export const envBranchedWire = branchedWire(currentBranch)`;
};
