import { unitId } from '../agent-identifiers';
import {
    type BackendUnit,
    findBackendUnits,
    kindLayouts
} from '../backend-module-move';
import { Separator } from '../interaction';
import {
    endpointId,
    endpointTitle,
    findRestEndpoints,
    type RestEndpoint
} from '../rest-endpoints';

export type RefactorableUnit = BackendUnit | RestEndpoint;

export const refactorableId = (unit: RefactorableUnit) =>
    unit.kind === 'endpoint' ? endpointId(unit) : unitId(unit);

/** What `Move or rename` and `Delete` list: units, then REST endpoints. */
export const refactorableChoices = (
    ownerPath: string
): (Separator | { name: string; value: RefactorableUnit })[] => {
    const units = findBackendUnits(ownerPath);
    const endpoints = findRestEndpoints(ownerPath);
    return [
        ...Object.keys(kindLayouts).flatMap((kind) => {
            const group = units.filter((x) => x.kind === kind);
            return group.length
                ? [
                      new Separator(`── ${kindLayouts[group[0].kind].title}`),
                      ...group.map((value) => ({
                          name: value.aggregate
                              ? `${value.name} (${value.aggregate})`
                              : value.name,
                          value
                      }))
                  ]
                : [];
        }),
        ...(endpoints.length
            ? [
                  new Separator('── REST endpoints'),
                  ...endpoints.map((value) => ({
                      name: endpointTitle(ownerPath, value),
                      value
                  }))
              ]
            : [])
    ];
};
