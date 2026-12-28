# Move or rename

When: a module's name no longer fits, or it belongs elsewhere: another bounded context, the Shared Kernel (entities, value objects, services, ports only), or in or out of an aggregate. Run `npx df-refactor` (JSON: `operation: "move"`). Never move, rename or copy module files by hand, and never rename their classes, wires or parameters by hand: the CLI keeps files, names and imports in sync.

## Generate (context and Shared Kernel)

`npx df-refactor` → `Move or rename` → context. Prompts: `Module:` (select, grouped by kind; entities and value objects of an aggregate show it: `order-line (order)`) → `Move to:` (`Bounded Context: <current> (stays)`, other contexts, `Shared Kernel` for the kinds it has) → `Aggregate:` (entities and value objects only, when the target context has aggregates: `No aggregate` or one of them) → `New name:` (default: the current one) → `Apply?`.

Every file of the module moves (contract, implementations, wire, specs; an aggregate, use case, command, query, port, application or domain service with its whole folder), every import of it follows, and derived names change in the module and its importers: `OrderRepository`, `PrismaOrderRepository`, `wireOrderRepository`, dependents' `orderRepository` parameters, an aggregate's in-memory DB section. An entity leaving its aggregate is no longer re-exported there; its importers import its file.

Before `Apply?` the CLI lists the files to move and to update: check that they are the module's files and its importers. A move that would introduce a forbidden context import prints `Nothing was moved: these imports would cross a bounded context boundary.` with the imports: nothing changed. Fix the design instead (`../choosing-components.md`, step 9: the consuming context gets a port with a cross-context adapter), or move the dependency first.

**REST endpoints** (listed by route, `GET /sales/orders/:id`) move only inside their context: prompts `Controller:` → `Method:` → `Relative path …` (defaults: the current ones) → `Apply?`. JSON: `{ "operation": "move", "context": "sales", "module": "endpoint:orders/recent/get", "path": "latest" }` with optional `controller` (`(root)` for the context root), `method`, `path`. Files, class, wire, `route`, tag and the `restHandlers` barrels follow. The URL changes: put `GET /old → GET /new` in the plan and ask the user when the request doesn't say it may change.

In the plan, a move is a row of the owner it leaves: Type `move`, Name `old → new`, Details what else changes (`to billing`, `into aggregate order`, `out of aggregate order`).

## Implement

Nothing to fill in. Re-read the moved module's files: names inside method bodies that only resemble the old name (local variables, strings, comments) are not renamed. After an endpoint move, do what the output lists: `.input` / `.mapInput` for changed path parameters or method, a `route` that wasn't the generated one; then regenerate the OpenAPI document and the API client with the project's scripts and update the callers. Run `npx df-lint` and the project's tsc/tests.
