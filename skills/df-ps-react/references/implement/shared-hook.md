# Implementing a shared hook

A shared hook is UI-kit for logic: generic behavior without markup that any widget, UI-kit component or other shared hook can use — debouncing, media queries, local storage, timers, clipboard, focus. It knows nothing about the app's business. Rules of `../../SKILL.md` apply.

## Is it a shared hook?

It is, if it could be published as a small npm package as is: no business terms, nothing of this app's data or backend.

| Logic                                                                                        | Where                                                                                  |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Generic, needed by several modules (`useDebouncedValue`, `useMediaQuery`, `useLocalStorage`) | Shared hook: `…/react/hooks/use-<name>.ts`                                             |
| One widget's behavior: its data, state, mapping, error texts                                 | That widget's UI model (`widget.md`)                                                   |
| Loading or changing backend data                                                             | A widget (generated API hooks in its UI model)                                         |
| A business rule two widgets need (can an order be cancelled, a price with tax)               | The backend: the API returns it ready (`canCancel`, `totalWithTax`). Not a shared hook |
| Two widgets need the same business behavior on screen                                        | One widget used twice, or headless with two looks (`widget.md`)                        |

Signs it isn't generic: a domain word in the name or the parameters (`useOrderFilter`, `useCartTotal`), an import of the API client or `data-layer`, a status or role compared inside. Make the generic part a shared hook with parameters and keep the business part in the widget: not `useOrderSearch`, but `useDebouncedValue` called by the orders widget.

## The contract

- **In: arguments only.** Values and options with neutral names (`value`, `delayMs`, `query`, `key`). Generics where the type varies (`useDebouncedValue<T>`). No props of a widget, no context of the app.
- **Out: values and functions**, typed, never markup. One value for one result; an object for several (`{ value, set, remove }`).
- **Imports**: React, generic libraries, other shared hooks. Never UI-kit, widgets, pages, `data-layer`, or bounded contexts.
- **Document it** in one line on the export: what it returns and its edge cases (what it returns on the server, before the first value).

## Writing it: `hooks/use-<name>.ts`

`df-react` writes `use-<name>.ts` with `const use<Name> = () => {}`. Fill in the signature first, then the body.

An effect with cleanup:

```ts
import { useEffect, useState } from "react";

/** `value`, once it has stopped changing for `delayMs`. */
export const useDebouncedValue = <T>(value: T, delayMs = 300): T => {
    const [debounced, setDebounced] = useState(value);

    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delayMs);
        return () => clearTimeout(timer);
    }, [value, delayMs]);

    return debounced;
};
```

A browser source, safe for server rendering:

```ts
import { useCallback, useSyncExternalStore } from "react";

/** Whether `query` matches; `false` during server rendering. */
export const useMediaQuery = (query: string): boolean => {
    const subscribe = useCallback(
        (onChange: () => void) => {
            const list = window.matchMedia(query);
            list.addEventListener("change", onChange);
            return () =>
                list.removeEventListener("change", onChange);
        },
        [query],
    );

    return useSyncExternalStore(
        subscribe,
        () => window.matchMedia(query).matches,
        () => false,
    );
};
```

- **Clean up** every subscription, timer and listener the hook starts.
- **Browser APIs** (`window`, `localStorage`, `matchMedia`) only inside effects or `useSyncExternalStore` callbacks, with a server value (`getServerSnapshot`): with Next.js, widgets render on the server first.
- **External sources** (browser events, storage, a store) go through `useSyncExternalStore`, not `useState` + `useEffect`.
- **Stable functions**: wrap returned functions in `useCallback`, so callers can list them in their own dependencies.
- **Complete dependency lists**; no `eslint-disable` for them.

## Using it

A widget's UI model calls it with its own values and keeps the business part:

```ts
const [search, setSearch] = useState("");
const term = useDebouncedValue(search.trim().toLowerCase());
// …
rows: orders.data.orders
    .filter((order) => order.number.toLowerCase().includes(term))
    .map(/* … */);
```

The hook debounces; what is searched and how stays in the widget.

## Checklist

- [ ] Publishable as is: no business terms in the name, parameters or body.
- [ ] Arguments in, typed values and functions out; documented on the export.
- [ ] Imports only React, generic libraries and other shared hooks.
- [ ] Effects and subscriptions cleaned up; browser APIs safe on the server.
