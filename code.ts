/// <reference path="./node_modules/@figma/plugin-typings/index.d.ts" />

// Fix My Variables — Scan & Fix Engine
// Scans component sets for missing/incorrect variable bindings (COLOR + FLOAT)

// ─── Types ───────────────────────────────────────────────────────

interface VariantProps {
    [key: string]: string;
}

interface Finding {
    id: string;
    nodeId: string;
    nodeName: string;
    componentSetName: string;  // name of the parent component set (or component/layer name)
    layerNodeId: string;
    layerName: string;
    layerType: string;
    variantLabel: string;
    variantProps: VariantProps;
    property: string;          // e.g. "fills", "strokes", "paddingTop", "fontSize", etc.
    propertyGroup: string;     // "Fill" | "Stroke" | "Spacing" | "Sizing" | "Text" | "Effect" | "Corner Radius"
    paintIndex: number;        // index within paint/effect array (-1 for scalar FLOAT props)
    issueType: "missing" | "incorrect";
    currentValue: string;      // hex for COLOR, numeric string for FLOAT
    currentVariableId: string | null;
    currentVariableName: string | null;
    suggestedVariableId: string | null;
    suggestedVariableName: string | null;
}

interface FixRequest {
    id: string;
    layerNodeId: string;
    property: string;
    paintIndex: number;
    suggestedVariableId: string;
}

interface VariableInfo {
    id: string;
    name: string;
    resolvedType: string;   // 'COLOR' | 'FLOAT'
    resolvedHex: string;    // hex for COLOR, '' for FLOAT
    resolvedFloat: number;  // numeric value for FLOAT, 0 for COLOR
    segments: string[];
}

// ─── Property → Group Mapping ────────────────────────────────────

const PROPERTY_GROUP_MAP: Record<string, string> = {
    fills: 'Fill',
    textFills: 'Fill',
    strokes: 'Stroke',
    effects: 'Effect',
    // Spacing
    paddingTop: 'Spacing',
    paddingRight: 'Spacing',
    paddingBottom: 'Spacing',
    paddingLeft: 'Spacing',
    itemSpacing: 'Spacing',
    counterAxisSpacing: 'Spacing',
    // Sizing
    width: 'Sizing',
    height: 'Sizing',
    minWidth: 'Sizing',
    maxWidth: 'Sizing',
    minHeight: 'Sizing',
    maxHeight: 'Sizing',
    // Text
    fontSize: 'Text',
    lineHeight: 'Text',
    letterSpacing: 'Text',
    paragraphSpacing: 'Text',
    // Corner Radius
    topLeftRadius: 'Corner Radius',
    topRightRadius: 'Corner Radius',
    bottomLeftRadius: 'Corner Radius',
    bottomRightRadius: 'Corner Radius',
};

const SPACING_PROPS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'itemSpacing', 'counterAxisSpacing'];
const SIZING_PROPS = ['width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight'];
const TEXT_PROPS = ['fontSize', 'lineHeight', 'letterSpacing', 'paragraphSpacing'];
const CORNER_RADIUS_PROPS = ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius'];

// ─── Helpers ─────────────────────────────────────────────────────

function rgbaToHex(r: number, g: number, b: number, _a?: number): string {
    const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function parseVariantName(name: string): VariantProps {
    const props: VariantProps = {};
    const pairs = name.split(',').map(s => s.trim());
    for (const pair of pairs) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx > 0) {
            const key = pair.substring(0, eqIdx).trim();
            const val = pair.substring(eqIdx + 1).trim();
            props[key] = val;
        }
    }
    return props;
}

function tokenizeVariableName(name: string): string[] {
    return name.toLowerCase().split('/').map(s => s.trim()).filter(Boolean);
}

function uniqueId(): string {
    return Math.random().toString(36).substring(2, 10);
}

function propertyGroupLabel(prop: string): string {
    return PROPERTY_GROUP_MAP[prop] || prop;
}

function yieldThread(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

// ─── Variable Collection ─────────────────────────────────────────

async function collectAllVariables(): Promise<VariableInfo[]> {
    const result: VariableInfo[] = [];

    // Collect COLOR variables
    const colorVars = await figma.variables.getLocalVariablesAsync('COLOR');
    for (const v of colorVars) {
        const collection = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
        if (!collection) continue;
        const defaultModeId = collection.defaultModeId;
        const value = v.valuesByMode[defaultModeId];

        let hex = '#000000';
        if (value && typeof value === 'object' && 'r' in value) {
            const c = value as RGBA;
            hex = rgbaToHex(c.r, c.g, c.b, c.a);
        }

        result.push({
            id: v.id,
            name: v.name,
            resolvedType: 'COLOR',
            resolvedHex: hex,
            resolvedFloat: 0,
            segments: tokenizeVariableName(v.name),
        });
    }

    // Collect FLOAT variables
    const floatVars = await figma.variables.getLocalVariablesAsync('FLOAT');
    for (const v of floatVars) {
        const collection = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
        if (!collection) continue;
        const defaultModeId = collection.defaultModeId;
        const value = v.valuesByMode[defaultModeId];

        let numVal = 0;
        if (typeof value === 'number') {
            numVal = value;
        }

        result.push({
            id: v.id,
            name: v.name,
            resolvedType: 'FLOAT',
            resolvedHex: '',
            resolvedFloat: numVal,
            segments: tokenizeVariableName(v.name),
        });
    }

    return result;
}

// ─── Heuristic Matcher ───────────────────────────────────────────

function inferCorrectVariable(
    layerName: string,
    property: string,
    variantProps: VariantProps,
    currentVarName: string | null,
    availableVars: VariableInfo[],
    requiredType?: string
): VariableInfo | null {
    const propLower = Object.fromEntries(
        Object.entries(variantProps).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()])
    );

    const colourValue = propLower['colour'] || propLower['color'] || '';
    const stateValue = propLower['state'] || '';
    const typeValue = propLower['type'] || '';

    const layerNameLower = layerName.toLowerCase();
    const isTextLayer = property === 'textFills';

    let bestScore = -1;
    let bestVar: VariableInfo | null = null;

    for (const v of availableVars) {
        // Filter by resolved type if specified
        if (requiredType && v.resolvedType !== requiredType) continue;

        let score = 0;
        const segs = v.segments;

        // Colour match
        if (colourValue && segs.some(s => s === colourValue)) {
            score += 10;
        } else if (colourValue && segs.some(s => colourValue.includes(s) || s.includes(colourValue))) {
            score += 5;
        }

        // State match
        if (stateValue && segs.some(s => s === stateValue)) {
            score += 10;
        } else if (stateValue) {
            const commonStates = ['default', 'hover', 'pressed', 'disabled', 'focus', 'active'];
            for (const cs of commonStates) {
                if (segs.includes(cs) && cs !== stateValue) {
                    score -= 15;
                }
            }
        }

        // Layer role match
        if (isTextLayer && segs.some(s => s === 'text' || s === 'label' || s === 'content')) {
            score += 8;
        } else if (!isTextLayer && segs.some(s => s === 'surface' || s === 'fill' || s === 'background' || s === 'bg')) {
            score += 8;
        }

        // Property-specific keyword match for FLOAT types
        const group = propertyGroupLabel(property);
        if (group === 'Spacing' && segs.some(s => s.includes('spacing') || s.includes('padding') || s.includes('gap'))) {
            score += 6;
        }
        if (group === 'Sizing' && segs.some(s => s.includes('size') || s.includes('width') || s.includes('height'))) {
            score += 6;
        }
        if (group === 'Corner Radius' && segs.some(s => s.includes('radius') || s.includes('corner') || s.includes('round'))) {
            score += 6;
        }
        if (group === 'Text' && segs.some(s => s.includes('font') || s.includes('text') || s.includes('line') || s.includes('letter'))) {
            score += 6;
        }

        // Type match
        if (typeValue && segs.some(s => s === typeValue)) {
            score += 3;
        }

        // Shared prefix with current var
        if (currentVarName) {
            const currentSegs = tokenizeVariableName(currentVarName);
            const sharedPrefix = currentSegs.filter(s => segs.includes(s)).length;
            score += sharedPrefix * 2;
        }

        // Don't suggest the same variable
        if (currentVarName && v.name === currentVarName) {
            score -= 100;
        }

        if (score > bestScore) {
            bestScore = score;
            bestVar = v;
        }
    }

    return bestScore > 0 ? bestVar : null;
}

// ─── Scanner ─────────────────────────────────────────────────────

async function scanNode(
    node: SceneNode,
    variantProps: VariantProps,
    variantLabel: string,
    componentNodeId: string,
    componentSetName: string,
    availableVars: VariableInfo[],
    findings: Finding[]
): Promise<void> {
    const boundVars = node.boundVariables;

    // ── 1. COLOR ARRAY PROPS: fills, strokes, effects ──
    const colorArrayProps = ['fills', 'strokes', 'effects'];

    for (const prop of colorArrayProps) {
        if (!(prop in node)) continue;

        const items = (node as any)[prop] as ReadonlyArray<Paint | Effect>;
        if (!Array.isArray(items)) continue;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if ('type' in item) {
                const isSolidPaint = item.type === 'SOLID';
                const isColorEffect = item.type === 'DROP_SHADOW' || item.type === 'INNER_SHADOW';
                if (!isSolidPaint && !isColorEffect) continue;
            }

            let boundVarAlias: VariableAlias | null = null;
            if (boundVars && (boundVars as any)[prop]) {
                const binding = (boundVars as any)[prop];
                if (Array.isArray(binding) && binding[i]) {
                    const entry = binding[i];
                    if (entry && typeof entry === 'object' && 'id' in entry) {
                        boundVarAlias = entry as VariableAlias;
                    }
                } else if (typeof binding === 'object' && 'id' in binding && items.length === 1) {
                    boundVarAlias = binding as VariableAlias;
                }
            }

            let currentHex = '';
            if ('color' in item) {
                const c = (item as any).color as RGBA;
                currentHex = rgbaToHex(c.r, c.g, c.b, c.a);
            }

            if (!boundVarAlias) {
                const suggested = inferCorrectVariable(node.name, prop, variantProps, null, availableVars, 'COLOR');
                findings.push({
                    id: uniqueId(),
                    nodeId: componentNodeId,
                    nodeName: variantLabel,
                    componentSetName,
                    layerNodeId: node.id,
                    layerName: node.name,
                    layerType: node.type,
                    variantLabel,
                    variantProps,
                    property: prop,
                    propertyGroup: propertyGroupLabel(prop),
                    paintIndex: i,
                    issueType: 'missing',
                    currentValue: currentHex,
                    currentVariableId: null,
                    currentVariableName: null,
                    suggestedVariableId: suggested?.id || null,
                    suggestedVariableName: suggested?.name || null,
                });
            } else {
                const boundVar = await figma.variables.getVariableByIdAsync(boundVarAlias.id);
                const boundVarName = boundVar?.name || '';
                const boundSegs = tokenizeVariableName(boundVarName);

                let isIncorrect = false;
                const propLower = Object.fromEntries(
                    Object.entries(variantProps).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()])
                );
                const stateValue = propLower['state'] || '';
                const colourValue = propLower['colour'] || propLower['color'] || '';

                if (stateValue) {
                    const commonStates = ['default', 'hover', 'pressed', 'disabled', 'focus', 'active'];
                    for (const cs of commonStates) {
                        if (boundSegs.includes(cs) && cs !== stateValue) {
                            isIncorrect = true;
                            break;
                        }
                    }
                }

                if (colourValue) {
                    const commonColours = ['brand', 'neutral', 'primary', 'secondary', 'danger', 'success', 'warning', 'info'];
                    for (const cc of commonColours) {
                        if (boundSegs.includes(cc) && cc !== colourValue) {
                            isIncorrect = true;
                            break;
                        }
                    }
                }

                if (isIncorrect) {
                    const suggested = inferCorrectVariable(node.name, prop, variantProps, boundVarName, availableVars, 'COLOR');
                    findings.push({
                        id: uniqueId(),
                        nodeId: componentNodeId,
                        nodeName: variantLabel,
                        componentSetName,
                        layerNodeId: node.id,
                        layerName: node.name,
                        layerType: node.type,
                        variantLabel,
                        variantProps,
                        property: prop,
                        propertyGroup: propertyGroupLabel(prop),
                        paintIndex: i,
                        issueType: 'incorrect',
                        currentValue: currentHex,
                        currentVariableId: boundVarAlias.id,
                        currentVariableName: boundVarName,
                        suggestedVariableId: suggested?.id || null,
                        suggestedVariableName: suggested?.name || null,
                    });
                }
            }
        }
    }

    // ── 2. TEXT COLOR (special case — text fills) ──
    if (node.type === 'TEXT') {
        const textFills = node.fills;
        if (Array.isArray(textFills)) {
            for (let i = 0; i < textFills.length; i++) {
                const paint = textFills[i];
                if (paint.type !== 'SOLID') continue;

                let boundVarAlias: VariableAlias | null = null;
                if (boundVars && (boundVars as any).fills) {
                    const binding = (boundVars as any).fills;
                    if (Array.isArray(binding) && binding[i]) {
                        const entry = binding[i];
                        if (entry && typeof entry === 'object' && 'id' in entry) {
                            boundVarAlias = entry as VariableAlias;
                        }
                    } else if (typeof binding === 'object' && 'id' in binding && textFills.length === 1) {
                        boundVarAlias = binding as VariableAlias;
                    }
                }

                let currentHex = '';
                if ('color' in paint) {
                    currentHex = rgbaToHex(paint.color.r, paint.color.g, paint.color.b);
                }

                if (!boundVarAlias) {
                    const suggested = inferCorrectVariable(node.name, 'textFills', variantProps, null, availableVars, 'COLOR');
                    findings.push({
                        id: uniqueId(),
                        nodeId: componentNodeId,
                        nodeName: variantLabel,
                        componentSetName,
                        layerNodeId: node.id,
                        layerName: node.name,
                        layerType: node.type,
                        variantLabel,
                        variantProps,
                        property: 'fills',
                        propertyGroup: 'Fill',
                        paintIndex: i,
                        issueType: 'missing',
                        currentValue: currentHex,
                        currentVariableId: null,
                        currentVariableName: null,
                        suggestedVariableId: suggested?.id || null,
                        suggestedVariableName: suggested?.name || null,
                    });
                } else {
                    const boundVar = await figma.variables.getVariableByIdAsync(boundVarAlias.id);
                    const boundVarName = boundVar?.name || '';
                    const boundSegs = tokenizeVariableName(boundVarName);

                    let isIncorrect = false;
                    const propLower = Object.fromEntries(
                        Object.entries(variantProps).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()])
                    );
                    const stateValue = propLower['state'] || '';

                    if (stateValue) {
                        const commonStates = ['default', 'hover', 'pressed', 'disabled', 'focus', 'active'];
                        for (const cs of commonStates) {
                            if (boundSegs.includes(cs) && cs !== stateValue) {
                                isIncorrect = true;
                                break;
                            }
                        }
                    }

                    if (isIncorrect) {
                        const suggested = inferCorrectVariable(node.name, 'textFills', variantProps, boundVarName, availableVars, 'COLOR');
                        findings.push({
                            id: uniqueId(),
                            nodeId: componentNodeId,
                            nodeName: variantLabel,
                            componentSetName,
                            variantLabel,
                            variantProps,
                            layerNodeId: node.id,
                            layerName: node.name,
                            layerType: node.type,
                            property: 'fills',
                            propertyGroup: 'Fill',
                            paintIndex: i,
                            issueType: 'incorrect',
                            currentValue: currentHex,
                            currentVariableId: boundVarAlias.id,
                            currentVariableName: boundVarName,
                            suggestedVariableId: suggested?.id || null,
                            suggestedVariableName: suggested?.name || null,
                        });
                    }
                }
            }
        }
    }

    // ── 3. FLOAT SCALAR PROPERTIES: spacing, sizing, text, corner radius ──
    const floatPropSets = [
        { props: SPACING_PROPS, label: 'Spacing' },
        { props: SIZING_PROPS, label: 'Sizing' },
        { props: CORNER_RADIUS_PROPS, label: 'Corner Radius' },
    ];

    // Text props only apply to TEXT nodes
    if (node.type === 'TEXT') {
        floatPropSets.push({ props: TEXT_PROPS, label: 'Text' });
    }

    for (const { props } of floatPropSets) {
        for (const prop of props) {
            if (!(prop in node)) continue;

            const rawValue = (node as any)[prop];
            // Skip auto/mixed values and zero values (most don't need variables)
            if (rawValue === undefined || rawValue === null) continue;
            if (typeof rawValue === 'symbol') continue; // figma.mixed
            if (typeof rawValue === 'number' && rawValue === 0) continue;

            // Check if a variable is bound
            let boundVarAlias: VariableAlias | null = null;
            if (boundVars && (boundVars as any)[prop]) {
                const binding = (boundVars as any)[prop];
                if (typeof binding === 'object' && 'id' in binding) {
                    boundVarAlias = binding as VariableAlias;
                }
            }

            if (!boundVarAlias) {
                // MISSING: no variable bound to this FLOAT prop
                const suggested = inferCorrectVariable(node.name, prop, variantProps, null, availableVars, 'FLOAT');
                findings.push({
                    id: uniqueId(),
                    nodeId: componentNodeId,
                    nodeName: variantLabel,
                    componentSetName,
                    layerNodeId: node.id,
                    layerName: node.name,
                    layerType: node.type,
                    variantLabel,
                    variantProps,
                    property: prop,
                    propertyGroup: propertyGroupLabel(prop),
                    paintIndex: -1,
                    issueType: 'missing',
                    currentValue: String(rawValue),
                    currentVariableId: null,
                    currentVariableName: null,
                    suggestedVariableId: suggested?.id || null,
                    suggestedVariableName: suggested?.name || null,
                });
            }
            // Note: we don't check "incorrect" for FLOAT bindings since correctness
            // heuristics for numeric tokens are unreliable without strong naming conventions
        }
    }

    // ── Recurse ──
    if ('children' in node) {
        for (const child of (node as any).children as SceneNode[]) {
            await scanNode(child, variantProps, variantLabel, componentNodeId, componentSetName, availableVars, findings);
        }
    }
}

async function scanSelection(): Promise<Finding[]> {
    const selection = figma.currentPage.selection;
    if (selection.length === 0) {
        figma.ui.postMessage({ type: 'error', message: 'Please select a component set or component(s) to audit.' });
        return [];
    }

    figma.ui.postMessage({ type: 'scan-progress', step: 'Collecting variables…' });
    const availableVars = await collectAllVariables();
    await yieldThread();
    const findings: Finding[] = [];

    figma.ui.postMessage({ type: 'scan-progress', step: 'Scanning layers…' });

    for (const selected of selection) {
        if (selected.type === 'COMPONENT_SET') {
            const csName = selected.name;
            const total = selected.children.length;
            for (let vi = 0; vi < total; vi++) {
                const variant = selected.children[vi];
                if (variant.type === 'COMPONENT') {
                    figma.ui.postMessage({ type: 'scan-progress', step: `Scanning variant ${vi + 1} of ${total}…` });
                    await yieldThread();
                    const variantProps = parseVariantName(variant.name);
                    const label = variant.name;
                    await scanNode(variant, variantProps, label, variant.id, csName, availableVars, findings);
                }
            }
        } else if (selected.type === 'COMPONENT') {
            const variantProps = parseVariantName(selected.name);
            const label = selected.name;
            const csName = (selected.parent && selected.parent.type === 'COMPONENT_SET')
                ? selected.parent.name
                : selected.name;
            await scanNode(selected, variantProps, label, selected.id, csName, availableVars, findings);
        } else {
            const dummyProps: VariantProps = {};
            const csName = (selected.parent && selected.parent.type === 'COMPONENT_SET')
                ? selected.parent.name
                : selected.name;
            await scanNode(selected, dummyProps, selected.name, selected.id, csName, availableVars, findings);
        }
    }

    figma.ui.postMessage({ type: 'scan-progress', step: 'Preparing results…' });
    await yieldThread();

    return findings;
}

// ─── Fix Applier ─────────────────────────────────────────────────

async function applyFixes(fixes: FixRequest[]): Promise<{ applied: number; failed: number; errors: string[] }> {
    let applied = 0;
    let failed = 0;
    const errors: string[] = [];

    for (let i = 0; i < fixes.length; i++) {
        const fix = fixes[i];
        figma.ui.postMessage({ type: 'fix-progress', step: `Applying fix ${i + 1} of ${fixes.length}…` });
        await yieldThread();

        try {
            const node = await figma.getNodeByIdAsync(fix.layerNodeId);
            if (!node) {
                errors.push(`Node ${fix.layerNodeId} not found`);
                failed++;
                continue;
            }

            const variable = await figma.variables.getVariableByIdAsync(fix.suggestedVariableId);
            if (!variable) {
                errors.push(`Variable ${fix.suggestedVariableId} not found`);
                failed++;
                continue;
            }

            const sceneNode = node as SceneNode;

            // COLOR properties: fills, strokes, effects — use setBoundVariableForPaint
            if (fix.property === 'fills' || fix.property === 'strokes' || fix.property === 'effects') {
                const field = fix.property as 'fills' | 'strokes' | 'effects';
                if (field in sceneNode) {
                    const items = [...(sceneNode as any)[field]] as Paint[];
                    if (items[fix.paintIndex]) {
                        const newItems = items.map((item, idx) => {
                            if (idx === fix.paintIndex) {
                                return figma.variables.setBoundVariableForPaint(item as SolidPaint, 'color', variable);
                            }
                            return item;
                        });
                        (sceneNode as any)[field] = newItems;
                        applied++;
                    } else {
                        errors.push(`Paint index ${fix.paintIndex} out of range on ${sceneNode.name}`);
                        failed++;
                    }
                }
            }
            // FLOAT properties: spacing, sizing, text, corner radius — use setBoundVariable
            else if (fix.property in PROPERTY_GROUP_MAP) {
                try {
                    (sceneNode as any).setBoundVariable(fix.property as any, variable);
                    applied++;
                } catch (e: any) {
                    errors.push(`Cannot bind ${fix.property} on ${sceneNode.name}: ${e.message || e}`);
                    failed++;
                }
            } else {
                errors.push(`Unknown property ${fix.property}`);
                failed++;
            }
        } catch (e: any) {
            errors.push(`Error fixing ${fix.layerNodeId}: ${e.message || e}`);
            failed++;
        }
    }

    return { applied, failed, errors };
}

// ─── Plugin Entry Point ──────────────────────────────────────────

figma.showUI(__html__, { width: 1000, height: 700, themeColors: true, title: 'Fix My Variables' });

// Allow the UI to resize
figma.ui.resize(1000, 700);

// Send initial selection info
const initialSelection = figma.currentPage.selection;
const selectionInfo = initialSelection.map(n => ({
    id: n.id,
    name: n.name,
    type: n.type,
}));

figma.ui.postMessage({ type: 'init', selection: selectionInfo });

// Listen for selection changes
figma.on('selectionchange', () => {
    const sel = figma.currentPage.selection.map(n => ({
        id: n.id,
        name: n.name,
        type: n.type,
    }));
    figma.ui.postMessage({ type: 'selection-changed', selection: sel });
});

// Handle messages from UI
figma.ui.onmessage = async (msg: any) => {
    if (msg.type === 'scan') {
        figma.ui.postMessage({ type: 'scan-started' });

        try {
            const findings = await scanSelection();
            figma.ui.postMessage({ type: 'results', findings });
        } catch (e: any) {
            figma.ui.postMessage({ type: 'error', message: `Scan failed: ${e.message || e}` });
        }
    }

    if (msg.type === 'apply-fixes') {
        const fixes: FixRequest[] = msg.fixes || [];
        figma.ui.postMessage({ type: 'fixing-started' });

        try {
            const result = await applyFixes(fixes);
            figma.ui.postMessage({ type: 'fixes-applied', ...result });
        } catch (e: any) {
            figma.ui.postMessage({ type: 'error', message: `Fix failed: ${e.message || e}` });
        }
    }

    if (msg.type === 'close') {
        figma.closePlugin();
    }

    if (msg.type === 'highlight-node') {
        try {
            const node = await figma.getNodeByIdAsync(msg.nodeId);
            if (node && 'type' in node) {
                const sceneNode = node as SceneNode;
                figma.currentPage.selection = [sceneNode];
                figma.viewport.scrollAndZoomIntoView([sceneNode]);
            }
        } catch (e: any) {
            // silently ignore if node not found
        }
    }

    if (msg.type === 'resize') {
        figma.ui.resize(msg.width, msg.height);
    }
};
