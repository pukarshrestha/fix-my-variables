# Fix My Variables

A Figma plugin that scans component sets for missing or incorrect variable bindings and helps you fix them — automatically.

## What It Does

Maintaining consistent design tokens across large component libraries is tedious. **Fix My Variables** audits your selected components and flags issues with variable assignments so you can fix them in bulk.

### Supported Variable Types

| Type | Properties Checked |
|---|---|
| **Color** | Fills, Strokes, Effects, Text Color |
| **Float** | Spacing, Sizing, Corner Radius, Text (font size, line height, letter spacing) |

### Issue Detection

- **Missing** — A property has a hard-coded value with no variable bound to it.
- **Incorrect** — A variable is bound, but it doesn't match the component's variant properties (e.g. a `hover` state layer using a `default` state token).

### Smart Suggestions

The plugin uses a heuristic matching engine that considers:
- Variant properties (colour, state, type)
- Layer role (text vs. surface)
- Property group context (spacing, sizing, radius, etc.)
- Shared naming segments with existing bindings

## How to Use

1. Select a **Component Set**, individual **Components**, or any layer(s) in Figma.
2. Run the plugin → **Fix My Variables**.
3. Review the scan results — findings are grouped by component and property.
4. Accept the suggested fixes individually or in bulk.
5. Click **Apply Fixes** to bind the correct variables.

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [Figma Desktop App](https://www.figma.com/downloads/)

### Setup

```bash
npm install
```

### Build

```bash
npm run build
```

This runs the TypeScript compiler and outputs `code.js`.

### Load in Figma

1. Open Figma Desktop → **Plugins** → **Development** → **Import plugin from manifest…**
2. Select the `manifest.json` file from this project.

## Project Structure

```
├── manifest.json      # Figma plugin manifest
├── code.ts            # Plugin backend — scan & fix engine
├── ui.html            # Plugin UI (embedded HTML/CSS/JS)
├── package.json       # Dependencies & build script
└── tsconfig.json      # TypeScript configuration
```

## License

MIT
