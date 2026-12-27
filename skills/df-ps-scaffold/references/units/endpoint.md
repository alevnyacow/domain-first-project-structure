# REST endpoint {handlers-rest}

When: an HTTP entry point (`../choosing-components.md`, step 2). It exposes a query, a command or a use case of its context.

## Generate (context only)

Prompts: controller (select: `(root) — /<C>` | existing | `New controller` → name) → method (`get` `post` `patch` `delete` `put`) → relative path (may be empty: `default`) → {wire} `Handler:` (select: queries, commands, and use cases of `<C>`, grouped; skipped if there are none).

For `sales`, `orders`, `get`, `recent`:

- `<C>/presentation/rest/orders/recent/GET.ts`: `class OrdersRecentGetEndpoint(endpointGenerator, handler)`, route `['sales','orders','recent']`. `endpointGenerator: RestEndpointGeneratorPresentationService` (the Shared Kernel generator) and `handler: RecentOrdersQuery` (`never` without a pick), both `import type`. `get handle()` calls `this.endpointGenerator(...)`, which doesn't compile until a generating getter is picked (`this.endpointGenerator.withoutGuards(...)`); that's expected, not a generator bug. Projects without the generator file get `EndpointGenerator` from handlers-rest.
- {wire} `<C>/wiring/presentation/rest/orders/wire-orders-recent-get-endpoint.ts` (`[wireRestEndpointGeneratorPresentationService, wireRecentOrdersQuery]`; `[]` without the generator file) + a line in that folder's `index.ts`
- {wire}, new controller only: `<C>/wiring/presentation/rest/index.ts`, `<rootFolder>/presentation/rest/wires.ts` (lines appended), `<rootFolder>/presentation/rest/index.ts` (`restHandlers`, created once)

- `(root)`, context `social-networks`, `get`, empty path: `<C>/presentation/rest/(root)/GET.ts`, `class SocialNetworksGetEndpoint`, route `['social-networks']`, tag `'social-networks'`; {wire} `<C>/wiring/presentation/rest/(root)/wire-social-networks-get-endpoint.ts`, with `(root)` re-exported once like a controller. `(root)` is not a route segment. Use it for the context's own resource (`GET /social-networks`, `GET /social-networks/:id`, `POST /social-networks/from-scratch`) instead of a `list` controller or `/social-networks/social-networks`. A route belongs to one controller: `(root)/from-scratch` and controller `from-scratch` exclude each other, and no controller is named like the context.

The same controller, path, and method replace the existing endpoint (after `Overwrite them?`). Generate the exposed handler first, so `Handler:` lists it. If `handler: never` is left, re-run the endpoint generator once the handler exists, as an approved overwrite; don't replace it by hand.

## Implement

1. Generator: `df-init` (or the `REST endpoint generator` integration) creates `RestEndpointGeneratorPresentationService` in `<rootFolder>/shared-kernel/presentation/services/`; every endpoint uses it. {wire} Its adapter is injected from `<rootFolder>/shared-kernel/wiring/presentation-services/wire-rest-adapter.ts`: `mockAdapter` in the test branch, the HTTP framework's in the others. Replace the placeholder `const adapter` there; a connected Next adapter is already in place, just make sure `@domain-first/handlers-next` is installed. Without wire, `const adapter` is above the class. `UPGRADE_REQUIRED` about the generator: ask the project owner to run `npx df-upgrade`.
2. Errors: invalid requests (`400`) are answered by `invalidRequest()` of `@domain-first/handlers-rest` in `errors`; don't map `RequestParsingError` / `InputMappingError` by hand, add your own mappings next to it: `errors: [httpError(MyError, 404), invalidRequest()]`. Map domain errors with `httpError(ErrorClass, status, { description, message, details: { schema, map } })` (one class) or `httpStatus(status, { code, match })` (many errors, one code); the first match wins, so put specific mappings first, importing them from the contexts' `domain/errors` (the only thing `shared-kernel/` may import from a context, besides domain models in the in-memory DB).
3. A new kind of endpoint (auth, other context) is a new getter returning `createEndpoint({ context, errors: [..., invalidRequest()] })(this.adapter) as EndpointGenerator` (without wire, the adapter constant or import of the file), next to `withoutGuards`.
4. Complete `get handle()`: pick the generating getter that fits the endpoint (`this.endpointGenerator.withoutGuards(...)`, or one with the needed guards), then `.input(...)`, `.mapInput(...)`, optional `.output(...)`, `.mapOutput(...)`. They check only the shape of the request: a condition on the input as a whole belongs to the use case (`use-case.md`, "The use case checks that its input makes sense"), so no `refine` or checks in `mapInput` for it. `get handle()` doesn't compile until a guard is chosen, on purpose: there is no default, so a protected endpoint can't be left open by accident. Choose by who may call the endpoint. `withoutGuards` is only for endpoints that are public by design, never a way to make the code compile. If the access rules aren't specified, ask. A guard the generator doesn't have yet is a new getter (step 3).
5. Register `restHandlers` from `<rootFolder>/presentation/rest/index.ts` in the server bootstrap (`df-ps-scaffold` `SKILL.md`, rule 2, exception 4). With the Next adapter and wire, `app/api/[...path]/route.ts` (or `src/app/…`) already serves them through `nextEndpoints(restHandlers)`; it compiles once the first endpoint exists.

6. Spec {wire}: offer one in the plan where the endpoint maps something, answers errors with their own codes or has guards: `add-test` with `endpoint:<…>` ([add-test](add-test.md)).

To change the controller, method or path of an endpoint, or to delete it, use `df-refactor` (`move-or-rename.md`, `delete.md`), never by hand.

After new, moved or deleted endpoints, regenerate the OpenAPI document and the API client with the project's scripts (Running in the plan).
