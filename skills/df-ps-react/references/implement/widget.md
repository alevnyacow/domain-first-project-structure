# Implementing a widget

Logic first, then the look. The logic (contract, UI model, error handling) is the same for every widget type and is written before any markup; the widget type only decides where the look lives. Rules of `../../SKILL.md` apply.

Example: `orders`, a list of orders with a Cancel button, on `GET /api/sales/orders` (`OrdersQuery`) and `POST /api/sales/orders/:orderId/cancel` (`CancelOrderCommand`, fails with `sales.order-already-shipped`).

## Part 1. Logic

### 1. Contract: `types.ts`

- **Widget props**: what the page knows — identifiers, filters, callbacks. Never fetched data: the widget loads its own.
- **UI props**: everything the look needs, display-ready (formatted strings, flags). No API or domain types. Shape them so a look can't receive a combination the screen doesn't have, and document them on the type: they are what every look renders.

```ts
/** What the page passes: identifiers, filters and callbacks, never fetched data. */
export type OrdersWidgetProps = {
    status?: "open" | "shipped";
    onOrderOpen: (orderId: string) => void;
};

/** One row as the UI shows it: display strings and flags, no API types. */
export type OrdersWidgetRow = {
    id: string;
    title: string;
    total: string;
    canCancel: boolean;
    cancelling: boolean;
};

/**
 * - `loading`: the first load is running.
 * - `error`: the list didn't load; `onRetry` loads it again.
 * - `empty`: no orders match.
 * - `ready`: `rows`; `notice` explains a refused action.
 */
export type OrdersWidgetUIProps =
    | { state: "loading" }
    | { state: "error"; message: string; onRetry: () => void }
    | { state: "empty" }
    | {
          state: "ready";
          rows: OrdersWidgetRow[];
          notice?: string;
          onOpen: (orderId: string) => void;
          onCancel: (orderId: string) => void;
      };
```

The example is one way to shape them: a union by `state`, one variant per screen state the user sees, instead of `isLoading` / `isError` / `data?` flags that allow impossible combinations. Use what fits the widget: a form without loading states can be one object. Callbacks are named by intent (`onCancel`), not by DOM event.

### 2. UI model: `hooks/use-<name>-ui-model.ts`

The only place with logic: props → UI props. Call every hook first, then build the UI props for the current situation (in the example: pending → error → empty → ready).

```ts
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../../data-layer/api-client/mutator";
import {
    type CancelOrderCommandMutationError,
    getOrdersQueryQueryKey,
    useCancelOrderCommand,
    useOrdersQuery,
} from "../../../data-layer/orval/sales-orders/sales-orders";
import type {
    OrdersWidgetProps,
    OrdersWidgetUIProps,
} from "../types";

const money = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
});

/** Error codes → the user's words; a network failure is no ApiError. */
const cancelFailure = (error: CancelOrderCommandMutationError) => {
    if (
        error instanceof ApiError &&
        error.body.code === "sales.order-already-shipped"
    )
        return "This order has already been shipped and can no longer be cancelled.";
    return "The order could not be cancelled. Try again.";
};

export const useOrdersUIModel = (
    widgetProps: OrdersWidgetProps,
): OrdersWidgetUIProps => {
    const queryClient = useQueryClient();
    const orders = useOrdersQuery({ status: widgetProps.status });
    const cancel = useCancelOrderCommand({
        mutation: {
            // Every list of orders is stale after a cancellation, whatever its filter.
            onSuccess: () =>
                queryClient.invalidateQueries({
                    queryKey: getOrdersQueryQueryKey(),
                }),
        },
    });

    if (orders.isPending) return { state: "loading" };
    if (orders.isError)
        return {
            state: "error",
            message: "Orders could not be loaded.",
            onRetry: () => void orders.refetch(),
        };
    if (orders.data.orders.length === 0) return { state: "empty" };

    return {
        state: "ready",
        rows: orders.data.orders.map((order) => ({
            id: order.id,
            title: `Order ${order.number}`,
            total: money.format(order.total),
            canCancel: order.status === "open",
            cancelling:
                cancel.isPending &&
                cancel.variables?.orderId === order.id,
        })),
        notice: cancel.error
            ? cancelFailure(cancel.error)
            : undefined,
        onOpen: widgetProps.onOrderOpen,
        onCancel: (orderId) => cancel.mutate({ orderId }),
    };
};
```

- **Data**: the generated hooks in `…/react/data-layer/orval/<tag>/<tag>.ts`, named after the handler (`useOrdersQuery`, `useCancelOrderCommand`). Not `useEffect` + `fetch`. Imports: relative (one `../` more per folder of a nested name) or the project's `@/` alias.
- **Mutations**: invalidate what they change with the generated key function; without arguments it matches every key of the endpoint. Per-row pending: compare `variables`.
- **Derived values and local state** (formatting, `canCancel`, an open dialog) live here; heavy computations in `useMemo`.

## Part 2. The look

A look is a component taking the UI props; it renders only what it receives — no data hooks, no formatting, no decisions (`row.canCancel` comes ready). Pieces come from UI-kit (`…/react/ui-kit/`); a missing generic piece is a new UI-kit component (`df-react`). With a union, as in the example, switch on its discriminant without destructuring: every variant is handled, so a new one fails to compile in every look.

### With separated UI (default): one look in `ui/<name>-widget-ui.tsx`

```tsx
import type { FC } from "react";
import { Button } from "../../../ui-kit/button";
import type { OrdersWidgetUIProps } from "../types";

export const OrdersWidgetUI: FC<OrdersWidgetUIProps> = (props) => {
    switch (props.state) {
        case "loading":
            return <p aria-busy="true">Loading orders…</p>;
        case "error":
            return (
                <div role="alert">
                    <p>{props.message}</p>
                    <Button onPress={props.onRetry}>Retry</Button>
                </div>
            );
        case "empty":
            return <p>No orders yet.</p>;
        case "ready":
            return (
                <section>
                    {props.notice && (
                        <p role="alert">{props.notice}</p>
                    )}
                    <ul>
                        {props.rows.map((row) => (
                            <li key={row.id}>
                                <Button
                                    onPress={() =>
                                        props.onOpen(row.id)
                                    }
                                >
                                    {row.title}
                                </Button>
                                <span>{row.total}</span>
                                {row.canCancel && (
                                    <Button
                                        disabled={row.cancelling}
                                        onPress={() =>
                                            props.onCancel(row.id)
                                        }
                                    >
                                        {row.cancelling
                                            ? "Cancelling…"
                                            : "Cancel"}
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
            );
    }
};
```

The generated `<name>-widget.tsx` already renders it: `<OrdersWidgetUI {...useOrdersUIModel(props)} />`.

### Headless: several looks, picked by the page

The same logic shown in different ways (a table on one page, links in a side panel). Differences from separated:

- The widget props include `UI: FC<OrdersWidgetUIProps>` (generated); the UI model takes `Omit<OrdersWidgetProps, 'UI'>` (generated signature).
- Each look is a component in the widget's own `ui/`, named by its look: `ui/orders-table-ui.tsx` (`OrdersTableUI`), `ui/orders-compact-ui.tsx` (`OrdersCompactUI`). Never in the page, another widget or UI-kit. The generator creates no `ui/` here: create the looks and their stories yourself (`../../SKILL.md`, "Files you may create by hand").
- A look handles everything the contract allows, even if it renders some of it as `null` (the compact list shows nothing while loading). What a look needs (a shorter title) goes into the contract for all looks.
- `index.ts` exports the widget, the contract and every look; pages import only from it:

```ts
export * from "./orders-widget";
export type { OrdersWidgetUIProps } from "./types";
export * from "./ui/orders-compact-ui";
export * from "./ui/orders-table-ui";
```

```tsx
<OrdersWidget UI={OrdersTableUI} status="open" onOrderOpen={openOrder} />
<OrdersWidget UI={OrdersCompactUI} status="shipped" onOrderOpen={openOrder} />
```

### Monolithic (only on request)

One component: the UI model's code at the top, then the markup of a look. Part 1 applies unchanged.

### Stories: `ui/<look>.stories.tsx`

One stories file per look (separated: the generated `ui/<name>-widget-ui.stories.tsx`; headless: titled `Widgets/<Name>/<Look>`). A story per visibly different case of the UI props (in the example: per state, plus the refused cancellation), with complete props; callbacks are `fn()` from `storybook/test`. Keep the generated `meta`, title and `storybookFramework` import.

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { OrdersWidgetUI } from "./orders-widget-ui";

const meta = {
    title: "Widgets/Orders",
    component: OrdersWidgetUI,
} satisfies Meta<typeof OrdersWidgetUI>;

export default meta;

type Story = StoryObj<typeof meta>;

const rows = [
    {
        id: "1",
        title: "Order A-1",
        total: "$120.00",
        canCancel: true,
        cancelling: false,
    },
];

export const Default: Story = {
    args: { state: "ready", rows, onOpen: fn(), onCancel: fn() },
};

export const CancelRefused: Story = {
    args: {
        state: "ready",
        rows,
        notice: "This order has already been shipped.",
        onOpen: fn(),
        onCancel: fn(),
    },
};

export const Loading: Story = { args: { state: "loading" } };

export const Empty: Story = { args: { state: "empty" } };

export const LoadFailed: Story = {
    args: {
        state: "error",
        message: "Orders could not be loaded.",
        onRetry: fn(),
    },
};
```

## On the page

The page passes widget props (and, headless, the look) and nothing else; `QueryProvider` must be above the widgets. How: [page.md](page.md).

## Without a generated client

Suggest the Orval integration (`! npx df-integration`) and wait. If declined: TanStack Query when the project has it, contract types by `import type` from `<C>/presentation/rest/**`, a request function in the widget's `hooks/`; error codes are then untyped, keep them in one place of the model.

## Checklist

- [ ] Contract: widget props are what the page knows; UI props display-ready, documented, without impossible combinations.
- [ ] Model: hooks first, then the UI props for the current situation; mutations invalidate; every explained code is a typed branch.
- [ ] Looks render only their props and use UI-kit; headless looks are in the widget's `ui/` and its `index.ts`.
- [ ] A story per visibly different case of each look.
