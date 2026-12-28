# JSON operation catalogue

Read the common protocol in [agent-mode.md](agent-mode.md) first. This catalogue maps every current operation to its fields and gives recipes for cases with extra conditions. The installed `--describe` schema remains authoritative; fields not accepted by that version must not be sent.

One invocation accepts one operation, not an array or a batch. Each invocation saves its own transaction. A successful dry run creates no prerequisites for later requests: dependent operations need their preceding contexts, aggregates, contracts or modules to exist on disk. Run approved prerequisites in plan order and refresh discovery.

## Backend operations: df-scaffold

All operations support `dryRun` and `overwrite`. Except `bounded-context`, they require `context`, using a discovered context name (a nested context by its path, e.g. `commerce/orders`) or reserved `shared-kernel`. Names are lowercase kebab-case. The backend must be configured by the owner.

| Operation | Required fields beyond operation/context | Optional fields and conditions |
| --- | --- | --- |
| `bounded-context` | `name`; no `context` | Creates an empty context. Folders split by `/` group contexts (`commerce/orders`); a segment can't be a layer folder, a context can't be nested in another, and a grouping folder isn't a context. `shared-kernel` is a reserved name. |
| `aggregate` | `name` | `withRepository` defaults to false. True requires `implementation`; may also use `testImplementation` and `dependencies`. These repository fields do not apply when `withRepository` is false. Bounded contexts only. |
| `entity` | `name` | `aggregate` selects an existing aggregate in the same context; omitted means a standalone domain entity. |
| `value-object` | `name` | Same aggregate rules as entity. |
| `error` | `name` | `namespace` selects an existing namespace; omitted appends to the context's root error namespace. |
| `error-namespace` | `name` | Creates a namespace, not an error class. Create it before requesting an error in that namespace. |
| `domain-service` | `name` | `dependencies`, when wiring is configured and eligible modules exist. |
| `application-service` | `name` | `dependencies`, with the same conditions. |
| `infrastructure-service` | `name` | `dependencies`, with the same conditions. |
| `helper` | `name`, `implementationType` | `name` may hold folders: `mappers/social-network-type`. `implementationType` is a saved or system type. See [the helper unit](units/helper.md). |
| `presentation-service` | `name` | `dependencies`, with the same conditions. |
| `use-case` | `name` | `dependencies`. Bounded contexts only. |
| `command` | `name`, `implementation` | `testImplementation`, `dependencies`. Bounded contexts only. |
| `query` | `name`, `implementation` | `testImplementation`, `dependencies`. Bounded contexts only. |
| `port` | `name`, `implementation` | `testImplementation`, `dependencies`. `cross-context` is available only with a neighboring context, never in Shared Kernel. |
| `implementation` | `contract`, `implementation` | For a usable branched wire, `environments` is required and nonempty; otherwise omit it. `dependencies` is available for the newly added implementation when wiring applies. |
| `endpoint` | `method`, `path`, optional `controller` (omit for the context-root controller `(root)`) | REST package and generator must exist. With wiring and selectable handlers, provide `handler`. Without selectable handlers, omit it; the generated handler remains `never` and needs a later approved generator rerun. `UPGRADE_REQUIRED`: the context has context-root endpoints of 8.5; ask the project owner to run df-upgrade. |

`implementation` and `testImplementation` contain `type` and optional `save` (default false). Explicit types can be new ordinary names; they need not already be saved. Saving is independent for primary and test roles. The test type must differ from the primary type. Adding a new implementation remembers a saved type according to the selected environments: `test` or primary for other environments. Branches are `backend.envBranches.names` from the config (`test`, `development`, `production` when absent), with `backend.envBranches.test` as the test one; additional names must be offered by the existing branched wire. Custom branches without `test` take no test implementations: omit `testImplementation`. Without usable branching, omit `environments` and follow the returned wiring note.


## Backend changes: df-refactor

`npx df-refactor --describe` / `--request` change existing modules. The inventory and IDs are the same as for `df-scaffold`; `context` is required except for `add-test-fixture` and `add-e2e-test`, and `dryRun` and `overwrite` are supported.

| Operation | Required fields beyond operation/context | Optional fields and conditions |
| --- | --- | --- |
| `wire-dependency` | `module`, `dependencies` | `module` is a wiring target ID, not a contract/unit ID. Adds only eligible dependencies not already wired to that implementation. |
| `add-test` | `modules` | Nonempty list of `tests[].id` from the context's inventory with `exists: false`. Creates one spec per module; `developmentOnly` ones are skipped in the test environment, `unavailable` endpoints are refused with `TARGET_NOT_AVAILABLE`. `TESTING_LIBRARY_NOT_CONFIGURED`: suggest `df-integration` to the user. See [the unit](units/add-test.md). |
| `add-test-fixture` | `name`; no `context` | Creates `specs/fixtures/<name>.ts` with `create<Name>`. `modules`: IDs of `modules[]` of any context whose kind is `repositories`, `commands` or `queries`; omitted means none. An existing fixture is never replaced, `overwrite` included. |
| `add-fixture-to-test` | `module`, `fixtures` | `module`: ID from `tests[]` with `exists: true`, not of the domain model or an endpoint. `fixtures`: nonempty list of `project.fixtures[].id` (`createUser`) the spec doesn't use yet. Adds the imports and a separate `beforeEach`; the rest of the spec stays. |
| `add-e2e-test` | `name`; no `context` | Creates `specs/e2e/<name>/<name>.e2e.spec.ts`; `checkout/pay` → `checkout/pay/checkout-pay.e2e.spec.ts`. `fixtures`: IDs of `project.fixtures[]` to call in the test. Needs Playwright, else `E2E_NOT_CONFIGURED`: suggest `df-integration` to the user. See [the unit](units/e2e-test.md). |
| `test-coverage` | `context`, `module` (`tests[].id` with `exists: true`) | Writes nothing: runs that spec and returns `coverage.files[]`, percentages and `uncoveredLines` of each implementation, or `reason`. No `dryRun`, `overwrite`. |
| `move` | `module` | `module` is a unit ID. Optional `name`, `targetContext`, `aggregate`; omitted name/context keep the existing ones. A same-owner entity/value-object keeps its aggregate by default. The target aggregate must exist; the target context must be a discovered, allowed destination for that unit kind. Illegal cross-context imports reject the move. An endpoint ID takes `controller` (`(root)` for the context root), `method` and `path` (`""` for none) instead; omitted ones stay. |
| `delete` | `module` | `module` is a unit or endpoint ID. Deletes every file of the unit and its generated references (aggregate barrel re-export, in-memory DB section, `restHandlers` barrels). Refused with `DELETE_NOT_ALLOWED` and `details.usedBy` while other files import it; nothing changes. |

## Dependency keys and system implementations

The keys in `dependencies` identify concrete classes, while the values identify dependencies by qualified IDs:

| Consumer | Key example |
| --- | --- |
| Repository implementation of aggregate `order` | `PrismaOrderRepository` |
| Query / command implementation | `PrismaOrdersQuery`, `SqlPayCommand` |
| Port adapter | `CrossContextBillingGateway`, `MockBillingGateway` |
| Service | `PricingDomainService`, `PaymentApplicationService`, `PrismaInfrastructureService`, `HttpPresentationService` |
| Use case | `PlaceOrderUseCase` |

For existing modules, copy the class from `modules[].implementations[].className`; for newly generated modules use the unit's naming rules. Never use the abstract contract name as an implementation key.

Omitted groups retain checked suggestions; `[]` explicitly chooses none when that dependency selection applies. With no eligible candidates the generator skips that selection: omit its group, including an empty one. Without `@domain-first/wire`, omit `dependencies` entirely. A group for another class, an already-wired dependency in an add operation, or an inapplicable option produces a failure rather than being silently ignored. An `UNUSED_PARAMETERS` error means the selection did not apply; verify the class and conditions before removing a field.

With the shared in-memory DB enabled and its files ready, the system `in-memory` type receives its DB through the usual suggested wiring. Without wiring the generator passes the DB through its existing constructor logic. Without the ready integration it is an ordinary name and generates no DB behavior. For ports, `in-memory` is always an ordinary label.

Example query with independent primary and test dependencies (assumes the displayed services exist and in-memory DB is active):

```json
{
  "operation": "query",
  "context": "sales",
  "name": "orders",
  "implementation": { "type": "prisma", "save": true },
  "testImplementation": { "type": "in-memory", "save": false },
  "dependencies": {
    "PrismaOrdersQuery": ["shared-kernel:PrismaInfrastructureService"],
    "InMemoryOrdersQuery": ["shared-kernel:InMemoryDbInfrastructureService"]
  }
}
```

Example direct call through a consuming context's port (assumes `billing:InvoiceQuery` exists):

```json
{
  "operation": "port",
  "context": "sales",
  "name": "billing-gateway",
  "implementation": { "type": "cross-context", "save": false },
  "dependencies": {
    "CrossContextBillingGateway": ["billing:InvoiceQuery"]
  }
}
```

This generates the adapter and injection only; define the port's methods and map inputs, outputs and errors as described in [port.md](units/port.md). It does not make foreign models or other module kinds accessible.

Adding a test implementation to an existing contract, then adding a dependency to the primary one are separate operations:

```json
{
  "operation": "implementation",
  "context": "sales",
  "contract": "query:orders",
  "implementation": { "type": "fake", "save": true },
  "environments": ["test"]
}
```

Wiring a dependency into an existing module goes to `df-refactor`:

```json
{
  "operation": "wire-dependency",
  "context": "sales",
  "module": "sales:OrdersQuery:PrismaOrdersQuery",
  "dependencies": {
    "PrismaOrdersQuery": ["shared-kernel:ClockInfrastructureService"]
  }
}
```

The latter assumes Clock is eligible and not already wired. Refresh `--describe` first; a dependency forbidden by its rules is not a reason to add it manually.

## React operations: df-react

The owner configures frontend first. React and Next.js use the same operations. Story generation follows `frontend.react.storybookFramework`; there is no Storybook option on individual requests.

| Operation | Required fields | Optional fields and conditions |
| --- | --- | --- |
| `page` | `name` | Names may contain folders, e.g. `admin/orders`. With Next.js, also creates the App Router route `app/admin/orders/page.tsx` unless it exists. |
| `widget` | `name` | Nested names allowed. `widgetType`: `separated` (default), `headless`, `monolithic`; use the JSON value `separated`, not the menu label `with separated ui`. |
| `ui-kit-component` | `name` | Single kebab-case name; stories follow config. |
| `shared-hook` | `name` | Single kebab-case name, preferably without `use-`; a leading `use-` is stripped. |

All support `dryRun` and `overwrite`. Use CLI moves even for a rename or folder regrouping; an existing target or a move into itself is rejected.

## Svelte operations: df-svelte

With `frontend.svelte` configured, `df-svelte` takes the same operations and fields as `df-react` for `<rootFolder>/presentation/svelte/`, except that Svelte has shared models, not hooks: `shared-model` (`shared/model/create-<name>.svelte.ts`, `create<Name>`; a leading `create-` is dropped) replaces `shared-hook`, which `df-svelte` rejects with `INVALID_REQUEST`; in `df-refactor`, `move-shared-model` and `delete-shared-model` replace the `shared-hook` ones. `--describe` lists modules as `svelteModules`, shared models with kind `model`. Svelte and SvelteKit use the same operations. With SvelteKit, `page` also creates `src/routes/<name>/+page.svelte`, and `moveRoute` / `deleteRoute` apply to that route folder. Stories follow `frontend.svelte.storybookFramework`. Generated files: `df-ps-svelte/references/generators.md`.

## Frontend changes: df-refactor

Moving, renaming and deleting pages, widgets, UI-kit components and shared hooks (Svelte: shared models) are `df-refactor` operations; `df-react` and `df-svelte` reject them with `INVALID_REQUEST`. They take no `context` and need the frontend section; the schema offers those of the configured frontend (Svelte: `move-shared-model`, `delete-shared-model`). Module names come from `reactModules` / `svelteModules` of `--describe`.

| Operation | Required fields | Optional fields and conditions |
| --- | --- | --- |
| `move-page` | `module`, `name` | `module` is the existing nested page name from discovery; `name` is the target nested name. With Next.js and a route at the page path that renders the page, `moveRoute` (default true) moves that route folder's own files to the new path, changing the URL; `false` keeps the route with its import updated. Omit `moveRoute` when there is no such route. |
| `move-widget` | `module`, `name` | Same for widgets. Files, imports, code names and generated story titles follow the move. |
| `delete-page` | `module` | Deletes the page and its `<name>-page.*` files. With Next.js and the page's own route, `deleteRoute` (default true) deletes that route folder's own files too; `false` keeps the route, which still imports the page, so the delete is refused. Omit `deleteRoute` without such a route. |
| `delete-widget` | `module` | Deletes the widget folder. Refused with `DELETE_NOT_ALLOWED` and `details.usedBy` while other files import it. |
| `move-ui-kit-component` | `module`, `name` | Kebab-case names without folders. Folder, files, `<Name>`, `<Name>Props`, the `UI-kit/<Name>` story title and imports follow. |
| `move-shared-hook` | `module`, `name` | Kebab-case names without folders; a leading `use-` is dropped. `use-<name>.*`, `use<Name>` and imports follow. |
| `delete-ui-kit-component` | `module` | Deletes the component folder. Refused with `DELETE_NOT_ALLOWED` while other files import it. |
| `delete-shared-hook` | `module` | Deletes `use-<name>.*`. Refused with `DELETE_NOT_ALLOWED` while other files import it. |

## Integrations: df-integration

Use `operation: "add"` and a nonempty `integrations` array. Select only IDs marked available by discovery. They run in the fixed order below, regardless of request order, so later integrations see earlier staged changes.

| Integration ID | Relevant fields and conditions |
| --- | --- |
| `storybook` | Shared React + Vite setup. `configureReact` is required when React is absent or another Storybook framework is configured; true aligns it with the shared preset, false skips this setup. With `frontend.svelte`, it sets up `@storybook/svelte-vite` (Svelte) or `@storybook/sveltekit` (SvelteKit) in `presentation/svelte/.storybook` instead, without extra fields. |
| `rest-endpoint-generator` | Backend must have `@domain-first/handlers-rest`. `nextAdapter` applies only when `frontend.react.framework` is `next`, `svelteAdapter` (`@domain-first/handlers-svelte`, route `src/routes/api/[...path]/+server.ts`) only when `frontend.svelte.framework` is `sveltekit`; omitted means no framework adapter in JSON mode. Existing support files are preserved with a manual connection note as needed. |
| `in-memory-db` | Backend required. Enables the DB flag and restores missing support files while keeping edited files. No extra fields. |
| `prisma` | Backend required. `withService` defaults to true; false skips the infrastructure service and its wire. Registers `prisma` implementation choices. Existing incompatible Prisma setups are rejected rather than upgraded. |
| `drizzle` | Backend required. `withService` defaults to true; false skips the infrastructure service and its wire. Registers `drizzle` implementation choices. A `drizzle.config.*` in the project root is rejected as an existing setup. |
| `vitest` | Backend required. `replaceTestingLibrary` is required if a different testing library is configured; true changes it to Vitest, false skips this setup. |
| `playwright` | No extra integration-specific fields. Adds its config, example and scripts. With `testcontainers`, in any order, `test:e2e` runs the app against a database in a container and `test:e2e:dev` against the development one. |
| `testcontainers` | Backend required. No extra fields. `test:integration` runs the specs next to modules in the development environment; `test:full` runs `test` and then it, added by this integration or `vitest`, whichever comes second. Reads staged Prisma/Drizzle/Vitest setup when selected together. Database scripts are generated, not executed. |
| `openapi` | Backend with `handlers-rest`. `routePrefix` defaults to `/api`; `openapiPath` is computed from the project unless supplied. `withExtractor` defaults to true. `swaggerPage` applies only with React or Svelte configured and defaults to true there; otherwise omit it. With Svelte it is `swagger-page.svelte` (route `src/routes/swagger/+page.svelte` with SvelteKit), and `openapiPath` defaults to `static/openapi.json` with SvelteKit. |
| `orval` | Requires configured `handlers-rest`. `openapiPath` is read from the staged/existing OpenAPI generator when omitted. With React or Svelte configured, `targets` can be a nonempty list of `hooks`/`client` and defaults to `hooks` (React Query hooks, or Svelte Query `createQuery`/`createMutation`; with SvelteKit, a missing `src/routes/+layout.svelte` is created with `QueryProvider`). Without a frontend, omit `targets`: the typed client is generated automatically. |

Fields for integrations not selected, or for conditions that do not apply, must be omitted. For example, `targets` on a non-React project and `nextAdapter` on an explicitly React project are unused parameters. If OpenAPI and Orval are selected together, a supplied `openapiPath` applies to both.

Integration flags may change their own configuration metadata as part of the authorized integration operation. They do not authorize running `df-init` or manually rewriting unrelated project settings. Install commands and notes stay in `nextSteps`; do not assume anything was installed or any project script ran.

Script conflicts require `scriptConflicts` keyed by the **original** script name. Values are `keep`, `replace`, `rename`. With `rename`, also supply `scriptNames` for that original name; the new name must be unused and valid. Supply decisions only for actual conflicts, or they are unused parameters.

```json
{
  "operation": "add",
  "integrations": ["storybook"],
  "scriptConflicts": { "storybook": "rename" },
  "scriptNames": { "storybook": "storybook:domain-first" }
}
```

For replacing generated integration files, review `dryRun: true` and apply the existing overwrite rules. Reapplying an integration may preserve edited support files instead of replacing them; inspect `messages` and `nextSteps` for manual follow-up. Do not hand-write missing integration output as a workaround.
