# Implementing a page

A page puts widgets on a route. Its only logic is routing: the URL becomes widget props, widget callbacks become navigation. Everything else — data, state, markup of a block — belongs to a widget ([widget.md](widget.md)). Logic first, then the layout. Rules of `../../SKILL.md` apply.

Example: `orders` at `/orders?status=open` — a status filter and the order list from `widget.md`; opening an order goes to `/orders/:orderId` (page `orders/:orderId`).

## Part 1. Logic

### 1. Page props: what the URL holds

Page props are the route's parameters, already parsed into the types the widgets take (`status?: 'open' | 'shipped'`, not `string | string[]`). The page doesn't read the URL itself: the route passes them (section 3). Path parameters are part of the page name, as in REST endpoints: `df-react` page `orders/:orderId` gets `orderId: string` in its props; add the query parameters yourself.

Screen state that several widgets share (a filter, a selected tab, an open item) lives in the URL too, so it survives a reload and a shared link. No `useState` in the page.

### 2. Wiring the widgets: `pages/<name>-page.tsx`

Render most widgets without props. When a widget depends on the route, pass the relevant page props and navigation callbacks. Widgets never talk to each other directly: one widget's callback changes the URL, the new page props reach the other widget. The page's only hook is the router's navigation (`useRouter` from `next/navigation`; `useNavigate` with React Router).

```tsx
"use client";

import { useRouter } from "next/navigation";
import { type FC } from "react";
import { OrderStatusFilterWidget } from "../widgets/order-status-filter";
import { OrdersWidget } from "../widgets/orders";
import styles from "./orders-page.module.css";

export type OrdersPageProps = {
    status?: "open" | "shipped";
};

export const OrdersPage: FC<OrdersPageProps> = (props) => {
    const router = useRouter();
    return (
        <div className={styles.layout}>
            <OrderStatusFilterWidget
                status={props.status}
                onStatusChange={(status) =>
                    router.push(
                        status
                            ? `/orders?status=${status}`
                            : "/orders",
                    )
                }
            />
            <OrdersWidget
                status={props.status}
                onOrderOpen={(orderId) =>
                    router.push(`/orders/${orderId}`)
                }
            />
        </div>
    );
};
```

- Import widgets from their folder (`../widgets/orders`), never their `ui/`, `hooks/` or `types.ts`.
- A headless widget gets its look here too: `<OrdersWidget UI={OrdersTableUI} … />` ([widget.md](widget.md), "Headless").
- Logic the page seems to need (combining data of two widgets, a form spanning both) means a widget is missing: generate it.

### 3. The route

**Next.js.** `df-react` writes the route next to the page: `app/<path>/page.tsx` rendering `<NPage />`. Complete it: a server component that awaits `searchParams` / `params` (Promises in Next.js 15+), parses the strings into the page props, and renders the page. An unknown value becomes `undefined`, or `notFound()` when the page can't show anything without it.

```tsx
import { OrdersPage } from "../../src/presentation/react/pages/orders-page";

const statuses = ["open", "shipped"] as const;

export default async function Page(props: {
    searchParams: Promise<{ status?: string | string[] }>;
}) {
    const { status } = await props.searchParams;
    return (
        <OrdersPage
            status={statuses.find((known) => known === status)}
        />
    );
}
```

- **`'use client'`** is the first line of the page file: it uses the router and passes functions (callbacks, headless looks) to widgets, which a server component can't. The route stays a server component. Widgets need no directive: only pages render them.
- **Path parameters.** A `:param` segment of the page name is a dynamic segment of the route: `orders/:orderId` → `app/orders/[orderId]/page.tsx`, with the page at `pages/orders/orders-_orderId_-page.tsx` (`Orders_orderId_Page`; `:` can't be part of file and class names, so it is `_orderId_` there, as in REST endpoints). The generated route already reads `params` and passes them; parse them further only when a widget takes another type.

```tsx
import { Orders_orderId_Page } from "../../../src/presentation/react/pages/orders/orders-_orderId_-page";

export default async function Page(props: {
    params: Promise<{ orderId: string }>;
}) {
    const { orderId } = await props.params;
    return <Orders_orderId_Page orderId={orderId} />;
}
```

**Without Next.js.** The app's router (app bootstrap, outside `<rootFolder>`) renders the page and passes its parsed parameters as props, the same contract.

## Part 2. Layout

The page arranges widgets; it doesn't style them. Layout goes into `pages/<name>-page.module.css` next to the page (grid, columns, gaps, order), and the page's markup is landmarks around the widgets (`main`, `aside`, a screen title). How a block looks belongs to its widget's UI; a repeated generic piece to UI-kit.

```css
.layout {
    display: grid;
    gap: 1rem;
}
```

## The app root

`QueryProvider` (`…/react/data-layer/query-provider.tsx`, from the Orval integration) must wrap every page whose widgets use the generated hooks. With Next.js, once in the root layout (app bootstrap, `df-ps-scaffold` rule 2, exception 5):

```tsx
import type { ReactNode } from "react";
import { QueryProvider } from "../src/presentation/react/data-layer/query-provider";

export default function RootLayout(props: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>
                <QueryProvider>{props.children}</QueryProvider>
            </body>
        </html>
    );
}
```

## Checklist

- [ ] Page props are the parsed URL parameters; shared screen state is in the URL.
- [ ] Widgets get their props from the page props; their callbacks navigate; no other hooks or state in the page.
- [ ] Path parameters in the page name (`orders/:orderId`); the route parses `searchParams` and renders the page.
- [ ] With Next.js, `'use client'` on the page file; the route stays a server component.
- [ ] Layout only, in `<name>-page.module.css`.
