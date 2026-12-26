# Implementing a UI-kit component

A UI-kit component is a reusable piece of look: its external inputs come through props, and it reports what the user does. It may own generic interaction state (an uncontrolled input value, open state, focus, hover, an animation), but never backend data, application state or business decisions. Widgets and other UI-kit components build their UI from it. Rules of `../../SKILL.md` apply.

## Is it UI-kit?

| Piece                                                                                                                            | Where                            |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Generic element of any app (`button`, `modal`, `date-picker`, `tabs`)                                                            | UI-kit                           |
| A business element several widgets repeat whole, with the same meaning (`product-card` in a catalog, a cart and recommendations) | UI-kit, domain component         |
| Markup of one widget, or a fragment two widgets merely resemble in                                                               | The widget's `ui/`               |
| Anything that loads data, holds app state or decides by business rules                                                           | A widget                         |
| Logic without markup                                                                                                             | A shared hook (`shared-hook.md`) |

Signs it isn't UI-kit: an import of the API client, `data-layer`, a widget or a bounded context; a domain type in its props (`order: Order`); a status compared inside (`order.status === 'open'`).

## The contract: `<Name>Props`

- **Props describe what it shows**, display-ready: `title`, `price: string` (formatted by the caller), `badge`, `disabled`. Not domain or API types: a domain component takes `title` and `price`, not `product`.
- **Callbacks by intent**, as in widgets: `onPress`, `onAddToCart`, `onClose`. An optional callback can mean "no action": no `onAddToCart`, no button.
- **Variants as unions**: `variant?: 'primary' | 'secondary' | 'danger'`, with a default. Not booleans that combine into nonsense (`primary` + `danger`).
- **Controlled when the caller owns the value**: a value a caller cares about (`open`, `value`, `selected`) comes in as a prop with its change callback (`onOpenChange`, `onValueChange`). When the component can own it instead, support `defaultOpen` / `defaultValue` and internal state. Focus, hover and animation state stay inside.
- **Content through `children`** or named slots (`icon?: ReactNode`), so the kit doesn't grow a prop per text.
- **Native attributes** of a wrapped element are passed through (`aria-*`, `disabled`, `name`), minus what the kit decides: its look (`className`, `style`) and wiring it owns.

## Writing it: `ui-kit/<name>/<name>.tsx`

`df-react` writes `<name>.tsx` (`<Name>Props`, `<Name>: FC<<Name>Props>`), `index.ts` and, with Storybook, `<name>.stories.tsx`. A generic component:

```tsx
import type { ComponentProps, FC } from "react";
import styles from "./button.module.css";

/** Native button attributes, minus what the kit decides: its type, look and click wiring. */
export type ButtonProps = Omit<
    ComponentProps<"button">,
    "type" | "className" | "style" | "onClick"
> & {
    variant?: "primary" | "secondary" | "danger";
    onPress: () => void;
};

export const Button: FC<ButtonProps> = ({
    variant = "secondary",
    onPress,
    ...rest
}) => (
    <button
        {...rest}
        type="button"
        className={`${styles.button} ${styles[variant]}`}
        onClick={onPress}
    />
);
```

A domain component, built from generic ones:

```tsx
import type { FC } from "react";
import { Button } from "../button";
import styles from "./product-card.module.css";

/** What the card shows, display-ready; the widget maps its data to these. */
export type ProductCardProps = {
    title: string;
    price: string;
    imageUrl?: string;
    badge?: string;
    adding?: boolean;
    onAddToCart?: () => void;
};

export const ProductCard: FC<ProductCardProps> = (props) => (
    <article className={styles.card}>
        {props.imageUrl && (
            <img
                className={styles.image}
                src={props.imageUrl}
                alt=""
            />
        )}
        {props.badge && (
            <span className={styles.badge}>{props.badge}</span>
        )}
        <h3>{props.title}</h3>
        <p>{props.price}</p>
        {props.onAddToCart && (
            <Button
                variant="primary"
                disabled={props.adding}
                onPress={props.onAddToCart}
            >
                {props.adding ? "Adding…" : "Add to cart"}
            </Button>
        )}
    </article>
);
```

- **Imports**: React, other UI-kit components, shared hooks, styling libraries. Never widgets, pages, `data-layer` or bounded contexts.
- **Styles** in `<name>.module.css` next to it (or the project's styling approach). The kit owns its look: callers place it, they don't restyle it.
- **Semantic HTML and accessibility**: the native element for the job (`button`, not a clickable `div`), labels for inputs, `alt` for images (`""` when decorative), focus visible, keyboard support for custom controls.
- **No margins around itself**: spacing between components is the caller's layout.
- **Text** that is the same everywhere ("Adding…") may live in the component; text that varies comes in through props or `children`.

## Stories: `<name>.stories.tsx`

Generated with Storybook. Common props go into `meta.args`; then a story per variant and per state that looks different (`Primary`, `Disabled`, `Adding`, `ReadOnly`). Callbacks are `fn()` from `storybook/test`. Keep the generated `meta`, title (`UI-kit/<Name>`) and `storybookFramework` import.

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ProductCard } from "./product-card";

const meta = {
    title: "UI-kit/ProductCard",
    component: ProductCard,
    args: {
        title: "Coffee beans",
        price: "$12.00",
        onAddToCart: fn(),
    },
} satisfies Meta<typeof ProductCard>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithBadge: Story = { args: { badge: "New" } };

export const Adding: Story = { args: { adding: true } };

export const ReadOnly: Story = { args: { onAddToCart: undefined } };
```

## Checklist

- [ ] Generic, or a domain element several widgets repeat whole.
- [ ] Props are what it shows, display-ready; callbacks by intent; variants as unions.
- [ ] Values owned by the caller are controlled; internal state is limited to generic interaction behavior.
- [ ] Imports only React, UI-kit, shared hooks and styling.
- [ ] Owns its look, semantic and accessible, no outer margins.
- [ ] A story per variant and visibly different state.
- [ ] `npx df-lint`, the project's tsc, lint and tests pass.
