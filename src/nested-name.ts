import { UnknownFormatNaming } from './unknown-format-naming';

const splitSegments = (rawSource: string) =>
    rawSource
        .split(/[\\/]/)
        .map((segment) => segment.trim())
        .filter((segment) => !!segment);

/**
 * A path parameter of a page name, `:orderId`, or its file-safe form
 * `_orderId_` (as REST endpoints name them): its name, otherwise undefined.
 */
export const pathParameterOf = (segment: string) =>
    /^:([a-zA-Z][a-zA-Z0-9]*)$/.exec(segment)?.[1] ??
    /^_([a-zA-Z][a-zA-Z0-9]*)_$/.exec(segment)?.[1];

/**
 * A name with optional folders before it, e.g. `admin/panel/users`.
 * The last segment names the folder; the whole path names the files
 * (`admin-panel-users`) and the code (`AdminPanelUsers`), so equal names
 * in different folders don't clash.
 *
 * Page names may hold path parameters, `orders/:orderId`: `:` can't be part
 * of file, folder and class names, so there they are `_orderId_`
 * (`orders-_orderId_`, `Orders_orderId_`), as in REST endpoints.
 */
export class NestedName {
    readonly folders: string[];
    readonly folderName: string;
    readonly fileName: string;
    readonly ClassName: string;
    /**
     * Each segment as a class name, e.g. `['Admin', 'Panel', 'Users']`.
     */
    readonly classNameSegments: string[];
    /** Path parameters in order: `orders/:orderId` → `['orderId']`. */
    readonly parameters: string[];
    /**
     * Segments of its route: `orders/:orderId` → `['orders', '[orderId]']`,
     * as Next.js and SvelteKit name dynamic segments.
     */
    readonly routeSegments: string[];
    /** The name with `:param` segments: `orders/:orderId`. */
    readonly name: string;

    constructor(rawSource: string) {
        const segments = splitSegments(rawSource);
        const parameterOf = segments.map(pathParameterOf);
        const asName = (segment: string, index: number) => {
            const parameter = parameterOf[index];
            return parameter
                ? `_${parameter}_`
                : new UnknownFormatNaming(segment).fileName;
        };
        const last = segments.length - 1;

        this.folders = segments
            .slice(0, -1)
            .map((segment, index) =>
                parameterOf[index] ? asName(segment, index) : segment
            );
        this.folderName = last >= 0 ? asName(segments[last], last) : '';
        this.fileName = segments.map(asName).join('-');
        this.classNameSegments = segments.map((segment, index) =>
            parameterOf[index]
                ? asName(segment, index)
                : new UnknownFormatNaming(segment).ClassName
        );
        this.ClassName = this.classNameSegments.join('');
        this.parameters = parameterOf.filter(
            (parameter): parameter is string => !!parameter
        );
        this.routeSegments = segments.map((segment, index) => {
            const parameter = parameterOf[index];
            if (parameter) return `[${parameter}]`;
            return index === last ? this.folderName : segment;
        });
        this.name = segments
            .map((segment, index) => {
                const parameter = parameterOf[index];
                return parameter ? `:${parameter}` : segment;
            })
            .join('/');
    }

    /**
     * `.` and `..` would place files outside the target folder. Path
     * parameters (`:orderId`) only with `parameters`, for page names.
     */
    static validate = (
        rawSource: string,
        { parameters = false }: { parameters?: boolean } = {}
    ) => {
        const segments = splitSegments(rawSource);

        if (!segments.length) {
            return 'Name is required';
        }

        if (segments.some((segment) => segment === '.' || segment === '..')) {
            return 'Use a path relative to the folder, without "." or ".."';
        }

        const colons = segments.filter((segment) => segment.includes(':'));
        if (colons.length && !parameters) {
            return 'Path parameters (":id") are only for page names';
        }
        const invalid = colons.find((segment) => !pathParameterOf(segment));
        if (invalid) {
            return `"${invalid}" is not a path parameter: use ":" and a name of letters and digits, e.g. ":orderId"`;
        }
        const names = colons.map(pathParameterOf);
        const repeated = names.find(
            (name, index) => names.indexOf(name) !== index
        );
        if (repeated) {
            return `The path parameter ":${repeated}" is repeated`;
        }

        return true;
    };

    /** Validates a page name: path parameters allowed. */
    static validatePage = (rawSource: string) =>
        NestedName.validate(rawSource, { parameters: true });
}
