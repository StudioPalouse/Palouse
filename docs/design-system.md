# Palouse design system

The shared look of Palouse and palouse.ai. Reviewers use these screens to decide what's safe to run, so the design is plain, dense and quiet. Tokens live in [design/tokens.json](../design/tokens.json) in W3C format, the same format Palouse imports from customers.

## The frame

- Night, a near-black green, holds the navigation: the sidebar on a desktop, the bar at the bottom on a phone. It stays dark in both themes. People can shrink the sidebar to icons, and the browser remembers it.
- Everything people read or work on sits on solid `ground` and `surface`. There is no glass, blur, gradient or decorative background.
- The menu groups things by what people do: Review, Build, Manage and Organization. A group with nothing to show is left out. An item that belongs to the one above it is indented. Each group's name has a line beside it, and opens and closes the group. Only the groups scroll, so User settings and Sign out stay in sight.
- Page headers sit straight on the ground, without a box around them.
- The only shadow is under a dialog.

## Color

- `primary` field green is for the one main action on a page.
- `wheat` marks where you are in the navigation. It never means something can be clicked. `harvest` is its darker partner for progress on light surfaces.
- A selected choice in a group is `ink` with `surface` text, so it doesn't compete with the main action.
- Severity and status always have a word as well as a color. Severity also uses a four-bar meter, so it survives grayscale and color blindness.
- "Waiting on someone" uses `medium`. "Blocked" uses `critical`.
- Text keeps at least 4.5:1 against what's behind it in both themes, and control borders at least 3:1.

## Type

IBM Plex Sans for everything, IBM Plex Mono only for code, paths, commits and rule names. Body is 14px, page titles are 28px, and small text is 13px. Only the labels in the phone bar are 12px. Numbers in columns use tabular figures. No all-caps labels.

## Shape and density

- Radii: 2px for controls and status tags, 4px for cards, tables and dialogs. No pills.
- Table rows are 52px with two lines, or 40px with one. Controls are 36px, and 44px on touch screens.
- Separate with space first, then a hairline. Avoid boxes inside boxes.

## Logo

The Palouse mark is a round view of rolling fields. Use `apps/web/public/icon.svg` as it is: its green gradient belongs to the mark and appears nowhere else. The lines between the fields are see-through, so it works on night and on light surfaces. The name beside it is the `Wordmark` component, which is the logo's own lettering.

## Phones

- Design the phone layout along with the desktop one, from 360px up.
- Navigation is a night bar along the bottom edge, with six items at most. Anything else goes on the More page.
- Tables become lists with the name, state and one line of context.
- Touch targets are 44px or larger and text inputs are 16px, so iOS doesn't zoom.
- Only code scrolls sideways.

## Motion

120ms for hover and press, 220ms for a dialog opening. Nothing loops except a running scan. `prefers-reduced-motion` removes movement.

## Writing

- Lead with the state and the next step: "Blocked. Fix 2 critical findings to release."
- Say what a finding lets someone do before naming the rule.
- Never imply a URL-only app was source scanned.
