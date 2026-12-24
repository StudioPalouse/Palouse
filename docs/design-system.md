# Fieldwork Glass

Palouse's visual language: Fieldwork's forest greens and IBM Plex, with translucent glass for the layers that float. Tokens live in [design/tokens.json](../design/tokens.json) in W3C format, the same format Palouse imports from customers.

## Where glass goes

Use glass only for layers that float above the page. Anything a reviewer has to read closely goes on a solid surface.

| Glass | Solid |
|---|---|
| Sidebar, top bar | Tables and lists |
| Decision and bulk action bars | Findings and code |
| Menus, command palette, dialogs | Forms and the policy editor |
| | Audit log |

- Never put glass on glass.
- At most three glass layers are visible at once.
- Glass needs something behind it. The horizon, low rolling field contours, runs behind the sidebar and top of the page and appears nowhere else except empty states.
- With `prefers-reduced-transparency`, `prefers-contrast: more`, or no `backdrop-filter` support, glass becomes `surface` with a `control` border.

Glass is a 58% fill, 22px blur, a lit top edge and a soft green-tinted shadow. All text colors used on it keep at least 4.5:1 over the strongest horizon color in both themes.

## Color

- `primary` forest green is for the one main action and the selected state.
- `harvest` gold is for progress only, as in the original Fieldwork.
- Severity and status always have a word and a shape as well as a color. Severity uses a four-bar meter, so it survives grayscale and color blindness.
- "Waiting on someone" uses `medium`. "Blocked" uses `critical`.

## Type

IBM Plex Sans for everything, IBM Plex Mono for code, paths, commits and rule names. Body is 14px, and nothing is smaller than 12px. Numbers in columns use tabular figures.

## Shape and density

- Radii: 9px controls, 14px cards, 20px glass, pills for status.
- Table rows are 52px with two lines, or 40px with one. Controls are 36px, and 44px on touch screens.
- Separate with space first, then a hairline. Avoid boxes inside boxes.

## Phones

- Design the phone layout along with the desktop one, from 360px up.
- Navigation is a glass bar at the bottom. On review screens, a glass decision bar takes its place.
- Tables become lists with the name, state and one line of context.
- Touch targets are 44px or larger and text inputs are 16px, so iOS doesn't zoom.
- Only code scrolls sideways.

## Motion

120ms for hover and press, 220ms for a glass layer settling in. Nothing loops except a running scan. `prefers-reduced-motion` removes movement.

## Writing

- Lead with the state and the next step: "Blocked. Fix 2 critical findings to release."
- Say what a finding lets someone do before naming the rule.
- Never imply a URL-only app was source scanned.
