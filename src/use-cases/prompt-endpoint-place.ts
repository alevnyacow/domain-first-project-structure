import { boundedContextName } from '../context-dependencies';
import type { Folder } from '../file-system';
import { input, RequestError, select } from '../interaction';
import {
    type EndpointPlace,
    findRestEndpoints,
    type RestEndpoint,
    restMethods
} from '../rest-endpoints';
import {
    hasLegacyRootEndpoints,
    isPathParameterName,
    restControllers,
    rootControllerFolder,
    rootStaticSegments
} from '../rest-layout';

const newController = 'New controller';
/**
 * The answer value of the context-root controller, kept from 8.5 so
 * recorded answers still select it.
 */
export const rootControllerChoice = 'No controller (context root)';

export const legacyRootEndpointsMessage = (context: string) =>
    `${context} keeps its context-root endpoints in the 8.5 layout (presentation/rest/<METHOD>.ts, _param_/). Run npx df-upgrade to move them to presentation/rest/${rootControllerFolder}/ first.`;

const splitPath = (value: string) => value.split('/').filter((x) => !!x);

/**
 * Asks for the controller, method and path of a new endpoint, or of an
 * existing one that `moving` moves; its current ones are the defaults then.
 */
export const promptEndpointPlace = async (
    boundedContextFolder: Folder,
    moving?: {
        endpoint: RestEndpoint;
        validate: (place: EndpointPlace) => true | string;
    }
): Promise<EndpointPlace> => {
    const context =
        boundedContextName(boundedContextFolder.path) ??
        boundedContextFolder.name;
    const current = moving?.endpoint;
    const controllers = restControllers(boundedContextFolder.path);
    /**
     * `/<context>/<segment>` belongs either to the root or to a
     * controller: `(root)/from-scratch/` and controller `from-scratch`
     * would share every route. A folder that only the moved endpoint is in
     * goes with it and reserves nothing.
     */
    const others = current
        ? findRestEndpoints(boundedContextFolder.path).filter(
              (x) =>
                  x.controller !== current.controller ||
                  x.method !== current.method ||
                  x.segments.join('/') !== current.segments.join('/')
          )
        : [];
    const takenControllers = controllers.filter(
        (name) =>
            name !== current?.controller ||
            others.some((x) => x.controller === name)
    );
    const rootSegments = rootStaticSegments(boundedContextFolder.path).filter(
        (name) =>
            !current ||
            current.controller !== undefined ||
            name !== current.segments[0] ||
            others.some(
                (x) => x.controller === undefined && x.segments[0] === name
            )
    );

    let controllerChoice = await select({
        key: 'controllerSelection',
        message: 'Controller: ',
        choices: [
            {
                value: rootControllerChoice,
                name: `${rootControllerFolder} — /${context}`
            },
            ...controllers,
            newController
        ],
        default: current && (current.controller ?? rootControllerChoice)
    });

    if (
        controllerChoice === rootControllerChoice &&
        hasLegacyRootEndpoints(boundedContextFolder.path)
    ) {
        throw new RequestError(
            'UPGRADE_REQUIRED',
            legacyRootEndpointsMessage(context)
        );
    }

    if (controllerChoice === newController) {
        controllerChoice = await input({
            key: 'controllerName',
            message: 'Name: ',
            validate: (value) => {
                if (!value.trim())
                    return `Name is required; pick "${rootControllerFolder}" for an endpoint at the context root`;
                if (
                    isPathParameterName(value) ||
                    value.includes('/') ||
                    /[()]/.test(value)
                )
                    return 'A controller is one static path segment';
                if (value === context)
                    return `"${value}" is the context itself: pick "${rootControllerFolder}" for /${context}`;
                if (rootSegments.includes(value))
                    return `/${context}/${value} belongs to the context root (${rootControllerFolder}/${value}): add the endpoint there`;
                return true;
            }
        });
    }

    /**
     * Endpoints at the context root (`GET /<context>`) live in
     * `presentation/rest/(root)/`, and their wires in
     * `wiring/presentation/rest/(root)/`.
     */
    const controller =
        controllerChoice === rootControllerChoice
            ? undefined
            : controllerChoice;

    const method = await select({
        key: 'method',
        message: 'Method:',
        choices: restMethods,
        default: current?.method
    });

    const segments = splitPath(
        await input({
            key: 'path',
            // With a default, an empty answer means the default
            message: current
                ? 'Relative path (split by "/", just "/" for none):'
                : 'Relative path (split by "/"):',
            default: current && (current.segments.join('/') || '/'),
            validate: (value) => {
                const route = splitPath(value);
                const [first] = route;
                if (route.some((x) => x === '.' || x === '..'))
                    return 'Use a path without "." or ".."';
                if (
                    !controller &&
                    first &&
                    !first.startsWith(':') &&
                    takenControllers.includes(first)
                )
                    return `/${context}/${first} belongs to controller "${first}": add the endpoint there`;
                return (
                    moving?.validate({ controller, method, segments: route }) ??
                    true
                );
            }
        })
    );
    return { controller, method, segments };
};
