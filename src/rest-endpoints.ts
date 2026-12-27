import fs from 'node:fs';
import path from 'node:path';
import { boundedContextName } from './context-dependencies';
import { File, pendingChanges } from './file-system';
import {
    codeExtension,
    escapeRegExp,
    projectImports,
    stageModuleMove,
    toPosix
} from './module-move';
import {
    isPathParameterName,
    pathParameterAsName,
    restFolders,
    rootControllerFolder
} from './rest-layout';
import { UnknownFormatNaming } from './unknown-format-naming';
import { relativeImport } from './wiring';

export const restMethods = ['get', 'post', 'patch', 'delete', 'put'];

/** What an endpoint's names and route derive from. */
export type EndpointPlace = {
    /** Undefined for the context root, `(root)`. */
    controller?: string;
    method: string;
    /** Route segments below the controller, `:param` ones included. */
    segments: string[];
};

export type RestEndpoint = EndpointPlace & {
    kind: 'endpoint';
    ownerPath: string;
};

/** Names, files and route of an endpoint, as df-scaffold generates them. */
export const endpointLayout = (
    contextFolder: string,
    { controller, method, segments }: EndpointPlace
) => {
    const context =
        boundedContextName(contextFolder) ?? path.basename(contextFolder);
    /**
     * A nested context (`sales/orders`) is the start of its routes:
     * `/sales/orders/...`.
     */
    const contextSegments = context.split('/');
    const { presentation, wiring } = restFolders(contextFolder);
    /**
     * The first folder below `presentation/rest/` is the controller, or
     * `(root)`, which is not part of the route.
     */
    const group = controller ?? rootControllerFolder;
    /**
     * Named after the context without a controller: wires of every
     * context meet in `<rootFolder>/presentation/rest/wires.ts`.
     */
    const nameSegments = [
        ...(controller ? [controller] : contextSegments),
        ...segments
    ];
    const nameBase = `${[...nameSegments.map(pathParameterAsName), method].join('-')}-endpoint`;
    /**
     * A colon can't be part of a class name either.
     */
    const className = [...nameSegments, method, 'endpoint']
        .map((segment) =>
            segment.startsWith(':')
                ? pathParameterAsName(segment)
                : new UnknownFormatNaming(segment).ClassName
        )
        .join('');
    return {
        context,
        group,
        className,
        wireName: `wire${className}`,
        routePath: [
            ...contextSegments,
            ...(controller ? [controller] : []),
            ...segments
        ],
        tag: `${context}${controller ? `: ${controller}` : ''}`,
        endpointFile: path.join(
            presentation,
            group,
            ...segments.map(pathParameterAsName),
            `${method.toUpperCase()}.ts`
        ),
        wireFile: path.join(wiring, group, `wire-${nameBase}.ts`)
    };
};

/** `endpoint:orders/:id/get`, `endpoint:(root)/get`. */
export const endpointId = ({ controller, method, segments }: EndpointPlace) =>
    `endpoint:${[controller ?? rootControllerFolder, ...segments, method].join('/')}`;

/** `GET /sales/orders/:id` */
export const endpointTitle = (contextFolder: string, place: EndpointPlace) =>
    `${place.method.toUpperCase()} /${endpointLayout(contextFolder, place).routePath.join('/')}`;

/** Endpoints of a bounded context, found by their file layout. */
export const findRestEndpoints = (ownerPath: string): RestEndpoint[] => {
    if (!boundedContextName(ownerPath)) return [];
    const { presentation } = restFolders(ownerPath);
    const find = (folder: string, segments: string[]): RestEndpoint[] => {
        const entries = fs
            .readdirSync(folder, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        const [group, ...route] = segments;
        return [
            ...(group
                ? restMethods
                      .filter((method) =>
                          entries.some(
                              (entry) =>
                                  entry.isFile() &&
                                  entry.name === `${method.toUpperCase()}.ts`
                          )
                      )
                      .map(
                          (method): RestEndpoint => ({
                              kind: 'endpoint',
                              ownerPath,
                              controller:
                                  group === rootControllerFolder
                                      ? undefined
                                      : group,
                              method,
                              segments: route.map((name) =>
                                  isPathParameterName(name)
                                      ? `:${name.slice(1, -1)}`
                                      : name
                              )
                          })
                      )
                : []),
            ...entries
                .filter(
                    (entry) =>
                        entry.isDirectory() &&
                        // `_id_` there is an endpoint of the 8.5 layout
                        (group || !isPathParameterName(entry.name))
                )
                .flatMap((entry) =>
                    find(path.join(folder, entry.name), [
                        ...segments,
                        entry.name
                    ])
                )
        ];
    };
    return fs.existsSync(presentation) ? find(presentation, []) : [];
};

const withoutExtension = (file: string) => file.replace(codeExtension, '');
const specOf = (file: string) => file.replace(/\.ts$/, '.spec.ts');

/** Old path → new path of every existing file of the endpoint. */
const endpointMoves = (endpoint: RestEndpoint, target: EndpointPlace) => {
    const from = endpointLayout(endpoint.ownerPath, endpoint);
    const to = endpointLayout(endpoint.ownerPath, target);
    return new Map(
        [
            [from.endpointFile, to.endpointFile],
            [specOf(from.endpointFile), specOf(to.endpointFile)],
            [from.wireFile, to.wireFile]
        ].filter(([file]) => fs.existsSync(file)) as [string, string][]
    );
};

/** True or the reason the endpoint can't be moved there. */
export const validateEndpointMove = (
    endpoint: RestEndpoint,
    target: EndpointPlace
) => {
    if (
        endpointLayout(endpoint.ownerPath, endpoint).endpointFile ===
        endpointLayout(endpoint.ownerPath, target).endpointFile
    )
        return 'Nothing to change: enter another controller, method or path';
    for (const [from, to] of endpointMoves(endpoint, target))
        if (from !== to && fs.existsSync(to))
            return `${toPosix(path.relative(endpoint.ownerPath, to))} already exists`;
    return true;
};

type ProjectImports = ReturnType<typeof projectImports>;

const exportLine = /^\s*export\s+\*\s+from\s*(['"])([^'"\n]+)\1;?\s*$/;

const barrelFiles = (
    rootFolderPath: string,
    contextFolder: string,
    group: string
) => {
    const { wiring } = restFolders(contextFolder);
    return {
        group: path.join(wiring, group, 'index.ts'),
        context: path.join(wiring, 'index.ts'),
        shared: path.join(rootFolderPath, 'presentation', 'rest', 'wires.ts')
    };
};

/** Whether a resolved import is the file, or the folder of an `index.ts`. */
const isFile = (resolved: string | undefined, file: string) =>
    !!resolved &&
    (withoutExtension(resolved) === withoutExtension(file) ||
        (path.basename(file) === 'index.ts' &&
            resolved === path.dirname(file)));

const withoutExportOf = (
    { resolve }: ProjectImports,
    content: string,
    file: string,
    target: string
) =>
    content
        .split('\n')
        .filter((line) => {
            const specifier = line.match(exportLine)?.[2];
            return !(
                specifier && isFile(resolve(specifier, file)?.resolved, target)
            );
        })
        .join('\n');

/** Adds the endpoint's wire to the barrels `restHandlers` is built from. */
const linkWire = (
    imports: ProjectImports,
    barrels: ReturnType<typeof barrelFiles>,
    wireFile: string
) => {
    const link = (barrel: string, target: string) => {
        const file = new File(barrel);
        if (
            file.exists &&
            withoutExportOf(imports, file.data, barrel, target) !== file.data
        )
            return;
        file.addLine(
            `export * from '${relativeImport(
                barrel,
                path.basename(target) === 'index.ts'
                    ? path.dirname(target)
                    : target
            )}'`
        );
    };
    link(barrels.group, wireFile);
    link(barrels.context, barrels.group);
    link(barrels.shared, barrels.group);
};

/**
 * Removes the wire from its controller's barrel, and a controller left
 * without wires from the barrels above. An emptied barrel is deleted; one
 * that is still imported, as `wires.ts` is by `restHandlers`, stays an
 * empty module.
 */
const unlinkWire = (
    imports: ProjectImports,
    barrels: ReturnType<typeof barrelFiles>,
    wireFile: string,
    stopAt: string
) => {
    const own = Object.values(barrels);
    /** Drops the line; true when the barrel is left empty. */
    const unlink = (barrel: string, target: string) => {
        const file = new File(barrel);
        if (!file.exists) return false;
        const content = withoutExportOf(imports, file.data, barrel, target);
        if (content === file.data) return false;
        file.update(content);
        return !content.replace(/export\s*\{\s*\}\s*;?/g, '').trim();
    };
    const empty = (barrel: string) => {
        const imported = [...imports.codeFiles.keys()].some(
            (file) =>
                !own.includes(file) &&
                imports
                    .importsOf(file)
                    .some((resolved) => isFile(resolved, barrel))
        );
        if (imported) new File(barrel).update('export {}');
        else new File(barrel).delete(stopAt);
    };
    if (!unlink(barrels.group, wireFile)) return;
    empty(barrels.group);
    if (unlink(barrels.context, barrels.group)) empty(barrels.context);
    if (!unlink(barrels.shared, barrels.group)) return;
    new File(barrels.shared).update('export {}');
    /** Values of a module without exports are `unknown`: not callable. */
    const restHandlers = new File(
        path.join(path.dirname(barrels.shared), 'index.ts')
    );
    if (restHandlers.exists)
        restHandlers.update(
            restHandlers.data.replace(
                /\bconst restWires = (?=Object\.values\(wires\))/,
                'const restWires: (() => { handle: any })[] = '
            )
        );
};

/**
 * The endpoint's `route` and tag after a move, or undefined when `route` is
 * not the generated literal and has to be edited by hand.
 */
const withRoute = (
    content: string,
    from: ReturnType<typeof endpointLayout> & { method: string },
    to: ReturnType<typeof endpointLayout> & { method: string }
) => {
    const literal = /(['"`])([^'"`]*)\1/g;
    const route = content.match(/\broute\s*:\s*\{[^{}]*\}/)?.[0];
    const method = route?.match(/\bmethod\s*:\s*(['"`])(\w+)\1/);
    const routePath = route?.match(/\bpath\s*:\s*\[([^\]]*)\]/);
    if (
        !route ||
        method?.[2] !== from.method ||
        !routePath ||
        routePath[1].replace(literal, '').replace(/[\s,]/g, '') ||
        [...routePath[1].matchAll(literal)]
            .map(([, , segment]) => segment)
            .join('/') !== from.routePath.join('/')
    )
        return undefined;
    const quote = method[1];
    const next = route
        .replace(method[0], () => `method: ${quote}${to.method}${quote}`)
        .replace(
            routePath[0],
            () =>
                `path: [${to.routePath.map((x) => `${quote}${x}${quote}`).join(', ')}]`
        );
    return content
        .replace(route, () => next)
        .replace(
            new RegExp(
                `(\\btags\\s*:\\s*\\[[^\\]]*?)(['"\`])${escapeRegExp(from.tag)}\\2`
            ),
            (_, before, tagQuote) => `${before}${tagQuote}${to.tag}${tagQuote}`
        );
};

/**
 * Stages the move of an endpoint inside its bounded context: its files,
 * names, route and tag, imports of it, and the barrels its wire is
 * re-exported from.
 */
export const moveRestEndpoint = (
    projectRoot: string,
    rootFolderPath: string,
    endpoint: RestEndpoint,
    target: EndpointPlace
) => {
    const { ownerPath } = endpoint;
    const from = endpointLayout(ownerPath, endpoint);
    const to = endpointLayout(ownerPath, target);
    const moves = endpointMoves(endpoint, target);
    const stems = new Map(
        [...moves].map(([oldFile, newFile]) => [
            withoutExtension(oldFile),
            withoutExtension(newFile)
        ])
    );
    const names = new RegExp(
        `(?<![\\w$])(wire)?${escapeRegExp(from.className)}(?![\\w$])`,
        'g'
    );
    const plan = stageModuleMove({
        projectRoot,
        stopAt: ownerPath,
        moves,
        movedPath: (candidate) => moves.get(candidate) ?? stems.get(candidate),
        rename: (content) =>
            content.replace(names, (_, wire = '') => `${wire}${to.className}`)
    });

    const endpointFile = new File(to.endpointFile);
    const routed = withRoute(
        endpointFile.data,
        { ...from, method: endpoint.method },
        { ...to, method: target.method }
    );
    if (routed !== undefined) endpointFile.update(routed);

    /** The title `Add test` gives: `GET /sales/orders/:id`. */
    const spec = new File(specOf(to.endpointFile));
    if (moves.has(specOf(from.endpointFile)))
        spec.update(
            spec.data.replaceAll(
                `'${endpointTitle(ownerPath, endpoint)}'`,
                () => `'${endpointTitle(ownerPath, target)}'`
            )
        );

    if (moves.has(from.wireFile)) {
        const imports = projectImports(projectRoot);
        linkWire(
            imports,
            barrelFiles(rootFolderPath, ownerPath, to.group),
            to.wireFile
        );
        // The old barrel's line already points to the new wire file
        if (from.group !== to.group)
            unlinkWire(
                imports,
                barrelFiles(rootFolderPath, ownerPath, from.group),
                to.wireFile,
                ownerPath
            );
    }

    const { created, updated, deleted } = pendingChanges();
    const targets = new Set(moves.values());
    return {
        moves: plan.moves,
        updated: [...created, ...updated].filter((file) => !targets.has(file)),
        deleted: deleted.filter((file) => !moves.has(file)),
        /** False when `route` in the endpoint file is to be edited by hand. */
        routeUpdated: routed !== undefined
    };
};

export type EndpointDeleteResult =
    | {
          /** Files that still import the endpoint: [file, import]. */
          usedBy: [string, string][];
      }
    | { deleted: string[]; updated: string[]; usedBy?: undefined };

/**
 * Stages the deletion of an endpoint, its wire and the re-exports of it.
 * Nothing is staged while other files import it.
 */
export const deleteRestEndpoint = (
    projectRoot: string,
    rootFolderPath: string,
    endpoint: RestEndpoint
): EndpointDeleteResult => {
    const { ownerPath } = endpoint;
    const layout = endpointLayout(ownerPath, endpoint);
    const files = [...endpointMoves(endpoint, endpoint).keys()];
    const imports = projectImports(projectRoot);
    const barrels = barrelFiles(rootFolderPath, ownerPath, layout.group);
    const relative = (file: string) =>
        toPosix(path.relative(projectRoot, file));

    const usedBy: [string, string][] = [];
    const specifiers =
        /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
    const named =
        /\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\2/g;
    const wireName = new RegExp(
        `(?<![\\w$])${escapeRegExp(layout.wireName)}(?![\\w$])`
    );
    for (const [file, original] of imports.codeFiles) {
        if (files.includes(file)) continue;
        const content =
            file === barrels.group
                ? withoutExportOf(imports, original, file, layout.wireFile)
                : original;
        for (const [, , specifier] of content.matchAll(specifiers)) {
            const resolved = imports.resolve(specifier, file)?.resolved;
            const used = files.find((own) => isFile(resolved, own));
            if (used) usedBy.push([relative(file), relative(used)]);
        }
        // The wire can also come through its barrels.
        for (const [, names, , specifier] of content.matchAll(named)) {
            const resolved = imports.resolve(specifier, file)?.resolved;
            const barrel = Object.values(barrels).find((own) =>
                isFile(resolved, own)
            );
            if (barrel && wireName.test(names))
                usedBy.push([
                    relative(file),
                    `${relative(barrel)} (${layout.wireName})`
                ]);
        }
    }
    if (usedBy.length) return { usedBy };

    for (const file of files) new File(file).delete(ownerPath);
    unlinkWire(imports, barrels, layout.wireFile, ownerPath);
    const { deleted, updated } = pendingChanges();
    return { deleted, updated };
};
