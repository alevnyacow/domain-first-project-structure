import path from 'node:path';
import { ConfigFile } from './config-file';
import { File } from './file-system';
import { RequestError } from './interaction';
import { ProjectRoot } from './project-root';
import { type RestAdapter, restAdapters } from './rest-adapters';
import { findRestEndpointGenerator } from './rest-endpoint-generator-files';
import {
    type EnvBranches,
    envBranchedWireArgument,
    envBranches
} from './wire-branches';
import {
    addConstructorParameters,
    addImport,
    addWireDependencies,
    closingIndex,
    codeOnly,
    relativeImport,
    splitTopLevel,
    wiredDependencyNames
} from './wiring';

const restPackage = '@domain-first/handlers-rest';

export const restAdapterWireName = 'wireRestAdapter';

export const restAdapterWireFile = (sharedFolderPath: string) =>
    path.join(
        sharedFolderPath,
        'wiring',
        'presentation-services',
        'wire-rest-adapter.ts'
    );

const placeholder = `/**
 * The adapter of your HTTP framework.
 */
const adapter = undefined as unknown as Adapter<any[], any>`;

/** Where the adapter of the application comes from. */
type AdapterSource = {
    name: string;
    /** Its import; without one, the placeholder is declared. */
    importLine?: string;
};

export const frameworkAdapterSource = (
    framework: RestAdapter | undefined
): AdapterSource => {
    const known = framework && restAdapters[framework];
    return known
        ? {
              name: known.adapter,
              importLine: `import { ${known.adapter} } from '${known.package}'`
          }
        : { name: 'adapter' };
};

/**
 * The adapter as a wire: `mockAdapter` in the test environment, so specs of
 * endpoints need no framework, and the framework's one in the others.
 */
export const restAdapterWireSource = (
    { name, importLine }: AdapterSource,
    branches: EnvBranches = envBranches()
) => {
    const restImports = [
        ...(importLine ? [] : ['type Adapter']),
        ...(branches.test ? ['mockAdapter'] : [])
    ];
    return `${[
        ...(restImports.length
            ? [`import { ${restImports.join(', ')} } from '${restPackage}'`]
            : []),
        ...(importLine ? [importLine] : []),
        "import { wireValue } from '@domain-first/wire'",
        "import { envBranchedWire } from '../env-branched-wire'"
    ].join('\n')}
${importLine ? '' : `\n${placeholder}\n`}
export const ${restAdapterWireName} = envBranchedWire(${envBranchedWireArgument(
        'wireValue(mockAdapter)',
        `wireValue(${name})`,
        branches
    )})`;
};

type Conversion = {
    adapter: AdapterSource;
    generator: string;
    wire: string;
};

export type RestGeneratorState =
    | { status: 'wired' }
    | { status: 'convertible'; conversion: Conversion }
    | { status: 'manual'; reason: string };

/** What each `createEndpoint(...)(adapter)` of the source passes. */
const adapterArguments = (source: string) => {
    const code = codeOnly(source);
    return [...code.matchAll(/\bcreateEndpoint\s*(?=[<(])/g)].map(
        ({ index, 0: match }) => {
            const next = (from: number) =>
                from + code.slice(from).search(/\S|$/);
            let open = index + match.length;
            if (code[open] === '<') open = next(closingIndex(source, open) + 1);
            const close =
                code[open] === '(' ? closingIndex(source, open) : undefined;
            const start = close ? next(close + 1) : undefined;
            const end =
                start !== undefined && code[start] === '('
                    ? closingIndex(source, start)
                    : undefined;
            return {
                index,
                start: (start ?? 0) + 1,
                end,
                text: end ? source.slice((start ?? 0) + 1, end).trim() : ''
            };
        }
    );
};

/**
 * Whether the code runs on a call, not while the instance is created:
 * a field initializer runs before the constructor sets the adapter.
 */
const runsOnCall = (body: string, position: number) => {
    const code = codeOnly(body);
    let depth = 0;
    let opening = -1;
    for (let index = 0; index < position; index++) {
        if (code[index] === '{') {
            if (depth === 0) opening = index;
            depth++;
        } else if (code[index] === '}') depth--;
    }
    return depth > 0 && !/[^=]=\s*$/.test(body.slice(0, opening));
};

/** The adapter's import moved to the wire file, or undefined. */
const extractImport = (
    source: string,
    name: string,
    fromFile: string,
    toFile: string
) => {
    for (const match of source.matchAll(
        /^import\s+(?:(\w+)|\{([^}]*)\})\s+from\s*(['"])([^'"\n]+)\3;?[ \t]*\n?/gm
    )) {
        const [statement, defaultName, list = '', , specifier] = match;
        const names = list
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
        const own = names.find(
            (item) => item.split(/\s+as\s+/).at(-1) === name
        );
        if (defaultName !== name && !own) continue;
        const target = specifier.startsWith('.')
            ? relativeImport(
                  toFile,
                  path.resolve(path.dirname(fromFile), specifier)
              )
            : specifier;
        const rest = names.filter((item) => item !== own);
        return {
            importLine: `import ${own ? `{ ${own} }` : name} from '${target}'`,
            source: source.replace(statement, () =>
                rest.length
                    ? `import { ${rest.join(', ')} } from '${specifier}'\n`
                    : ''
            )
        };
    }
    return undefined;
};

const placeholderPattern =
    /(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?const (\w+) = undefined as unknown as Adapter<any\[\], any>;?[ \t]*\n+/;

const convert = (
    sharedFolderPath: string,
    className: string,
    files: { typeFile: string; wireFile: string }
): Conversion | string => {
    const original = new File(files.typeFile).data;
    const calls = adapterArguments(original);
    const [name] = calls.map(({ text }) => text);
    if (calls.some(({ text }) => text !== name))
        return 'its createEndpoint calls get different adapters';
    if (!/^\w+$/.test(name))
        return 'its createEndpoint calls are written in another way';
    const classMatch = new RegExp(`class\\s+${className}\\b[^{]*\\{`).exec(
        codeOnly(original)
    );
    if (!classMatch) return `it has no class ${className}`;
    const bodyStart = classMatch.index + classMatch[0].length;
    const bodyEnd = closingIndex(original, bodyStart - 1);
    const body = original.slice(bodyStart, bodyEnd);
    if (
        /\bstatic\b|\bfunction\b/.test(codeOnly(body)) ||
        calls.some(
            ({ index }) =>
                index < bodyStart ||
                index > bodyEnd ||
                !runsOnCall(body, index - bodyStart)
        )
    )
        return 'it calls createEndpoint outside its getters and methods';

    let source = original;
    // From the end, so earlier positions stay valid.
    for (const { start, end } of [...calls].reverse())
        source = `${source.slice(0, start)}this.adapter${source.slice(end)}`;

    const wireFile = restAdapterWireFile(sharedFolderPath);
    const declared = placeholderPattern.exec(source);
    let adapter: AdapterSource = { name: 'adapter' };
    if (declared?.[1] === name) source = source.replace(declared[0], () => '');
    else {
        const extracted = extractImport(source, name, files.typeFile, wireFile);
        if (!extracted) return 'it declares its own adapter';
        adapter = { name, importLine: extracted.importLine };
        source = extracted.source;
    }

    const left = codeOnly(source).replace(/\bthis\.adapter\b/g, '');
    const typeImport = new RegExp(
        `import\\s*(?:type\\s*)?\\{[^}]*\\bAdapter\\b[^}]*\\}\\s*from\\s*['"]${restPackage}['"]`
    ).test(source);
    if (
        new RegExp(`\\b(?:${name}|adapter)\\b`).test(left) ||
        (!typeImport && /\bAdapter\b/.test(left))
    )
        return 'it uses the adapter in other places too';

    if (!new File(files.wireFile).exists) return 'its wire does not exist';
    const wire = new File(files.wireFile).data;
    const constructorIndex = codeOnly(body).search(/\bconstructor\s*\(/);
    const parametersStart = body.indexOf('(', constructorIndex);
    const parameters =
        constructorIndex === -1
            ? []
            : splitTopLevel(
                  body.slice(
                      parametersStart + 1,
                      closingIndex(body, parametersStart)
                  )
              );
    try {
        if (wiredDependencyNames(wire, className).length !== parameters.length)
            return 'its wire and its constructor have different dependencies';
    } catch {
        return `its wire is not wireClass(${className}, [...])`;
    }
    if (parameters.some((parameter) => /^[\w\s]*\w\s*\?/.test(parameter)))
        return 'its constructor has optional parameters';

    if (!typeImport)
        source = addImport(
            source,
            `import type { Adapter } from '${restPackage}'`
        );
    return {
        adapter,
        generator: addConstructorParameters(source, className, [
            'private readonly adapter: Adapter<any[], any>'
        ]),
        wire: addWireDependencies(
            addImport(
                wire,
                `import { ${restAdapterWireName} } from '${relativeImport(files.wireFile, wireFile)}'`
            ),
            className,
            [restAdapterWireName]
        )
    };
};

/**
 * Whether the endpoint generator gets its adapter through the constructor.
 * Up to 10.x it used one of the module, whatever the environment was.
 * Undefined without a generator.
 */
export const restGeneratorState = (
    sharedFolderPath: string
): RestGeneratorState | undefined => {
    const generator = findRestEndpointGenerator(sharedFolderPath);
    if (!generator) return undefined;
    const calls = adapterArguments(new File(generator.typeFile).data);
    // Without a call there is nothing to tell the adapter by
    if (calls.every(({ text }) => /^this\.#?\w+$/.test(text)))
        return { status: 'wired' };
    const branchedWire = path.join(
        sharedFolderPath,
        'wiring',
        'env-branched-wire.ts'
    );
    const result = !new File(branchedWire).exists
        ? 'shared-kernel/wiring/env-branched-wire.ts does not exist: run df-init --section backend first'
        : new File(restAdapterWireFile(sharedFolderPath)).exists
          ? 'wire-rest-adapter.ts already exists'
          : convert(sharedFolderPath, generator.typeName, generator);
    return typeof result === 'string'
        ? { status: 'manual', reason: result }
        : { status: 'convertible', conversion: result };
};

const sharedFolderPath = () =>
    path.join(
        new ProjectRoot().path,
        ConfigFile.Instance.data.project.rootFolder,
        'shared-kernel'
    );

/** Without wiring nothing selects an adapter: it stays in the generator. */
export const isRestAdapterOutdated = () => {
    if (!ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire'))
        return false;
    const state = restGeneratorState(sharedFolderPath());
    return !!state && state.status !== 'wired';
};

/** Endpoints and their specs rely on it; other modules don't. */
export const assertRestAdapterWired = () => {
    if (isRestAdapterOutdated())
        throw new RequestError(
            'UPGRADE_REQUIRED',
            'The REST endpoint generator of 10.x and earlier does not get its adapter through its wire. Run npx df-upgrade first.'
        );
};
