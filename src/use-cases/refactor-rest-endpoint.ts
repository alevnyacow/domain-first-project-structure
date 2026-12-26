import path from 'node:path';
import { ConfigFile } from '../config-file';
import { discardPendingChanges, Folder } from '../file-system';
import {
    confirm,
    isNonInteractive,
    RequestError,
    report
} from '../interaction';
import { ProjectRoot } from '../project-root';
import {
    deleteRestEndpoint,
    endpointLayout,
    endpointTitle,
    moveRestEndpoint,
    type RestEndpoint,
    validateEndpointMove
} from '../rest-endpoints';
import { promptEndpointPlace } from './prompt-endpoint-place';

const paths = () => {
    const root = new ProjectRoot().path;
    return {
        root,
        rootFolderPath: path.join(
            root,
            ConfigFile.Instance.data.project.rootFolder
        ),
        relative: (file: string) => path.relative(root, file)
    };
};

const section = (title: string, lines: string[]) =>
    lines.length ? [title, ...lines.map((line) => `  ${line}`)] : [];

const clientsNote =
    'Regenerate the OpenAPI document and the API client if the project has them, and update other callers.';

/** Changes the controller, method or path of an endpoint. */
export const moveRestEndpointUseCase = async (endpoint: RestEndpoint) => {
    const { root, rootFolderPath, relative } = paths();
    const target = await promptEndpointPlace(new Folder(endpoint.ownerPath), {
        endpoint,
        validate: (place) => validateEndpointMove(endpoint, place)
    });
    const { moves, updated, deleted, routeUpdated } = moveRestEndpoint(
        root,
        rootFolderPath,
        endpoint,
        target
    );
    const parameters = ({ segments }: { segments: string[] }) =>
        segments.filter((x) => x.startsWith(':')).join(', ') || 'none';
    const { endpointFile } = endpointLayout(endpoint.ownerPath, target);

    report(
        [
            ...section(
                'Files to move:',
                moves.map(([from, to]) => `${relative(from)} → ${relative(to)}`)
            ),
            ...section(
                'Files with updated imports and names:',
                updated.map(relative)
            ),
            ...section('Files to delete:', deleted.map(relative)),
            `The URL changes: ${endpointTitle(endpoint.ownerPath, endpoint)} → ${endpointTitle(endpoint.ownerPath, target)}. ${clientsNote}`,
            ...(routeUpdated
                ? []
                : [
                      `The route in ${relative(endpointFile)} is not the generated one: update its method, path and tags yourself.`
                  ]),
            ...(parameters(endpoint) === parameters(target)
                ? []
                : [
                      `The path parameters change (${parameters(endpoint)} → ${parameters(target)}): update .input and .mapInput of the endpoint yourself.`
                  ]),
            ...(endpoint.method === target.method
                ? []
                : [
                      `The method changes (${endpoint.method} → ${target.method}): check where .input of the endpoint takes its data from (body or query).`
                  ])
        ].join('\n')
    );
    if (!(await confirm({ key: 'apply', message: 'Apply?', default: true }))) {
        discardPendingChanges();
        report('Cancelled: nothing was written.');
    }
};

/** Deletes an endpoint with its wire, once nothing else imports it. */
export const deleteRestEndpointUseCase = async (endpoint: RestEndpoint) => {
    const { root, rootFolderPath, relative } = paths();
    const result = deleteRestEndpoint(root, rootFolderPath, endpoint);
    if (result.usedBy) {
        if (isNonInteractive())
            throw new RequestError(
                'DELETE_NOT_ALLOWED',
                'Other files still use the endpoint.',
                { usedBy: result.usedBy }
            );
        report(
            [
                'Nothing was deleted: these files still use it.',
                ...result.usedBy.map(([file, used]) => `  ${file} → ${used}`),
                'Remove those uses first.'
            ].join('\n')
        );
        return;
    }
    report(
        [
            ...section('Files to delete:', result.deleted.map(relative)),
            ...section('Files to update:', result.updated.map(relative)),
            `${endpointTitle(endpoint.ownerPath, endpoint)} stops working. ${clientsNote}`
        ].join('\n')
    );
    if (
        !(await confirm({ key: 'apply', message: 'Delete?', default: false }))
    ) {
        discardPendingChanges();
        report('Cancelled: nothing was deleted.');
    }
};
