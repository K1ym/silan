# Third-Party Notices (`@silan/ui`)

All external component source code and packages integrated into `@silan/ui` are 100% permissive open-source (MIT, Apache-2.0, ISC, or SIL OFL-1.1). Zero `@radix-ui/*`, zero Vercel AI Elements, zero Commons Clause, and zero MPL-2.0 / commercial packages are included.

## Copied / Adapted Upstream Component Sources

| Source | Repository / Registry | License | Integrated Components |
| --- | --- | --- | --- |
| **coss ui** | `cosscom/ui` (`https://coss.com/ui/r/`) | MIT | `Button`, `Input`, `InputGroup`, `InputOTP`, `Textarea`, `Select`, `Combobox`, `Autocomplete`, `Dialog`, `AlertDialog`, `Sheet`, `Drawer`, `Popover`, `Menu`, `ContextMenu`, `Tabs`, `Tooltip`, `Switch`, `Checkbox`, `CheckboxGroup`, `RadioGroup`, `Slider`, `NumberField`, `Badge`, `Card`, `Frame`, `Group`, `Field`, `Fieldset`, `Form`, `Label`, `Separator`, `ScrollArea`, `Avatar`, `Kbd`, `Command`, `Toast`, `Calendar`, `SegmentedControl`, `Toggle`, `ToggleGroup`, `Toolbar`, `Table`, `Pagination`, `Breadcrumb`, `Skeleton`, `Collapsible`, `PreviewCard` (`HoverCard`), `Accordion`, `Alert`, `Empty`, `Progress`, `Meter`, `Spinner`, `Sidebar`, `Composer` & `composer-editor` |
| **Dice UI (Base UI branch)** | `sadmann7/diceui` (`https://diceui.com/r/styles/base-nova/`) | MIT | `Editor` (Base UI + Tiptap v3 + Markdown), `FileUpload`, `TagsInput`, `Mention`, `Sortable`, `Kanban`, `Timeline`, `Editable`, `ColorPicker`, `Scroller` |
| **prompt-kit** | `ibelick/prompt-kit` (`https://www.prompt-kit.com/c/`) | MIT | `ChatContainer`, `Message`, `PromptInput`, `PromptSuggestion`, `ChainOfThought`, `Steps`, `Reasoning`, `Tool`, `Source`, `FeedbackBar`, `ScrollButton`, `Loader`, `SystemMessage`, `Markdown` (upgraded with `streamdown` + `@streamdown/cjk` + `@streamdown/code` + `shiki`) |
| **Motion Primitives** | `ibelick/motion-primitives` (`https://motion-primitives.com/c/`) | MIT | `TextShimmer`, `TextMorph`, `TransitionPanel` |
| **SmoothUI** | `educlopez/smoothui` (`https://smoothui.dev/r/`) | MIT | `MorphSurface` (`use-click-outside`) |

## Core Runtime Packages

- `@base-ui/react` & `@base-ui/utils` — MIT (sole headless accessibility primitive layer)
- `tailwindcss`, `@tailwindcss/vite`, `tw-animate-css` — MIT
- `class-variance-authority` — Apache-2.0
- `clsx`, `tailwind-merge` — MIT
- `lucide-react` — ISC
- `motion` — MIT
- `streamdown`, `@streamdown/cjk`, `@streamdown/code` — Apache-2.0
- `shiki`, `use-stick-to-bottom` — MIT
- `@tiptap/*` v3, `@floating-ui/react-dom` — MIT
- `@daypicker/react`, `date-fns` — MIT
- `react-resizable-panels` — MIT
- `@tanstack/react-table`, `@tanstack/react-virtual` — MIT
- `@dnd-kit/*`, `@diceui/tags-input`, `@diceui/mention` — MIT

## Bundled Typography (SIL OFL-1.1)

- `Inter Variable` (`src/foundation/fonts/inter-latin-wght-normal.woff2`) — Rasmus Andersson / Fontsource, SIL OFL-1.1
- `JetBrains Mono Variable` (`src/foundation/fonts/jetbrains-mono-latin-wght-normal.woff2`) — JetBrains / Fontsource, SIL OFL-1.1
