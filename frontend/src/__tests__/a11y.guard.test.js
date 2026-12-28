// Accessibility guards from the CHW-159 audit (upgraded to Babel AST so
// dynamic pressable wrappers like `const Row = onPress ? Pressable : View`
// can't slip past regex scanning): every tappable declares accessibilityRole,
// icon-only ones also carry accessibilityLabel, every placeholder uses the AA
// token, and the color pairs the app actually uses keep WCAG AA contrast.
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');
import { ui, PET_COLOR_PAIRS } from '../theme';
import { contrast } from '../test-utils/contrast';

const SRC = path.join(__dirname, '..');

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', 'node_modules'].includes(entry.name) ? [] : sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}
const FILES = sourceFiles(SRC);
const rel = (file) => path.relative(SRC, file).replace(/\\/g, '/');

const DIRECT_PRESSABLES = new Set([
  'Pressable', 'AnimatedPressable', 'TouchableOpacity', 'TouchableHighlight',
]);

function jsxTagName(nameNode) {
  if (!nameNode) return null;
  if (nameNode.type === 'JSXIdentifier') return nameNode.name;
  if (nameNode.type === 'JSXMemberExpression') return `${jsxTagName(nameNode.object)}.${nameNode.property.name}`;
  return null;
}

function referencesPressable(node) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'Identifier' && DIRECT_PRESSABLES.has(node.name)) return true;
  if (node.type === 'ConditionalExpression') {
    return referencesPressable(node.consequent) || referencesPressable(node.alternate);
  }
  if (node.type === 'LogicalExpression') {
    return referencesPressable(node.left) || referencesPressable(node.right);
  }
  return false;
}

function subtreeHasVisibleText(node) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'JSXElement') {
    const tag = jsxTagName(node.openingElement.name);
    if (tag === 'Text' || tag === 'FitText') return true;
    for (const attr of node.openingElement.attributes) {
      if (attr.type === 'JSXAttribute' && (attr.name.name === 'label' || attr.name.name === 'title')) {
        return true;
      }
    }
    return node.children.some(subtreeHasVisibleText);
  }
  if (node.type === 'JSXFragment') return node.children.some(subtreeHasVisibleText);
  if (node.type === 'JSXExpressionContainer') return subtreeHasVisibleText(node.expression);
  for (const val of Object.values(node)) {
    if (Array.isArray(val)) {
      if (val.some(subtreeHasVisibleText)) return true;
    } else if (val && typeof val === 'object' && val.type && subtreeHasVisibleText(val)) {
      return true;
    }
  }
  return false;
}

function spreadHasProp(node, propName) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'ObjectExpression') {
    return node.properties.some(
      (p) => p.type === 'ObjectProperty'
        && ((p.key.type === 'Identifier' && p.key.name === propName)
          || (p.key.type === 'StringLiteral' && p.key.value === propName)),
    );
  }
  if (node.type === 'ConditionalExpression') {
    return spreadHasProp(node.consequent, propName) || spreadHasProp(node.alternate, propName);
  }
  if (node.type === 'LogicalExpression') {
    return spreadHasProp(node.left, propName) || spreadHasProp(node.right, propName);
  }
  return false;
}

function auditPressables(fileLabel, src) {
  const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
  const dynamicAliases = new Set();
  const problems = [];

  // Pass 1: find local aliases like `const Row = onPress ? Pressable : View`.
  const collectAliases = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && referencesPressable(node.init)) {
      dynamicAliases.add(node.id.name);
    }
    for (const val of Object.values(node)) {
      if (Array.isArray(val)) val.forEach(collectAliases);
      else if (val && typeof val === 'object' && val.type) collectAliases(val);
    }
  };
  collectAliases(ast.program);

  // Pass 2: check every direct or dynamic-alias pressable JSXElement.
  const inspect = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'JSXElement') {
      const tag = jsxTagName(node.openingElement.name);
      if (DIRECT_PRESSABLES.has(tag) || dynamicAliases.has(tag)) {
        const attrs = new Set();
        const spreads = [];
        for (const attr of node.openingElement.attributes) {
          if (attr.type === 'JSXAttribute') attrs.add(attr.name.name);
          else if (attr.type === 'JSXSpreadAttribute') spreads.push(attr.argument);
        }
        const hasRole = attrs.has('accessibilityRole') || spreads.some((s) => spreadHasProp(s, 'accessibilityRole'));
        const hasLabel = attrs.has('accessibilityLabel') || spreads.some((s) => spreadHasProp(s, 'accessibilityLabel'));
        const hasText = node.children.some(subtreeHasVisibleText);
        const line = node.openingElement.loc.start.line;
        if (!hasRole) {
          problems.push(`${fileLabel}:${line} <${tag}> is missing accessibilityRole`);
        } else if (!hasText && !hasLabel) {
          problems.push(`${fileLabel}:${line} <${tag}> is icon-only with no accessibilityLabel`);
        }
      }
    }
    for (const val of Object.values(node)) {
      if (Array.isArray(val)) val.forEach(inspect);
      else if (val && typeof val === 'object' && val.type) inspect(val);
    }
  };
  inspect(ast.program);
  return problems;
}

test('every tappable has an accessibilityRole, and icon-only ones also have a label', () => {
  const problems = FILES.flatMap((file) => auditPressables(rel(file), fs.readFileSync(file, 'utf8')));
  expect(problems).toEqual([]);
});

test('the AST pressable guard catches missing roles, dynamic aliases, opaque spreads, and unlabeled icons', () => {
  const sample = [
    'export default function Demo({ onPress, rest }) {',
    '  const Row = onPress ? Pressable : View;',
    '  return (',
    '    <View>',
    '      <Pressable accessibilityLabel="Close" onPress={onPress}><Icon /></Pressable>',
    '      <Row onPress={onPress}><Text>Tap</Text></Row>',
    '      <Pressable accessibilityRole="button" onPress={onPress}><Icon /></Pressable>',
    '      <Pressable {...rest}><Icon /></Pressable>',
    '      <Row {...(onPress ? { onPress, accessibilityRole: "button" } : {})}><Text>Ok</Text></Row>',
    '      <Pressable accessibilityRole="button" accessibilityLabel="Ok" onPress={onPress}><Icon /></Pressable>',
    '    </View>',
    '  );',
    '}',
  ].join('\n');
  expect(auditPressables('sample.js', sample)).toEqual([
    'sample.js:5 <Pressable> is missing accessibilityRole',
    'sample.js:6 <Row> is missing accessibilityRole',
    'sample.js:7 <Pressable> is icon-only with no accessibilityLabel',
    'sample.js:8 <Pressable> is missing accessibilityRole',
  ]);
});

test('every placeholder uses the ui.placeholder token (AA on light backgrounds)', () => {
  const offenders = [];
  FILES.forEach((file) => {
    const src = fs.readFileSync(file, 'utf8');
    (src.match(/placeholderTextColor=\{[^}]*\}/g) || [])
      .filter((attr) => attr !== 'placeholderTextColor={ui.placeholder}')
      .forEach((attr) => offenders.push(`${rel(file)}: ${attr}`));
  });
  expect(offenders).toEqual([]);
});

// subtle on the track background is 3.9:1 (fails AA for small text). These
// spots were fixed to `sub`; keep `subtle` text off the track.
test('no subtle text on the track background', () => {
  const offenders = [];
  FILES.forEach((file) => {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((l, i) => {
      if (!/backgroundColor: ui\.track/.test(l)) return;
      const near = lines.slice(i, i + 9).join('\n');
      if (/color(=\{|: )ui\.subtle/.test(near)) offenders.push(`${rel(file)}:${i + 1}`);
    });
  });
  // SegmentedControl's labels sit on its track far below the style block.
  const seg = fs.readFileSync(path.join(SRC, 'components/SegmentedControl.js'), 'utf8');
  if (/ui\.subtle/.test(seg)) offenders.push('components/SegmentedControl.js');
  expect(offenders).toEqual([]);
});

// The text/background pairs the app actually renders (small text: 4.5:1).
const USED_TEXT_PAIRS = [
  ['ink', 'background'], ['ink', 'surface'], ['ink', 'track'],
  ['sub', 'background'], ['sub', 'surface'], ['sub', 'track'], ['sub', 'selectedTint'],
  ['subtle', 'background'], ['subtle', 'surface'], // section labels, captions
  ['placeholder', 'background'], ['placeholder', 'surface'],
  ['accent', 'background'], ['accent', 'surface'], ['accent', 'selectedTint'],
  ['danger', 'surface'], ['success', 'surface'], ['warnText', 'surface'],
  ['dangerText', 'dangerTint'], ['warnText', 'warnTint'], ['success', 'successTint'], ['accent', 'accentTint'],
  ['onAccent', 'accent'], ['onAccent', 'danger'],
];

test('the text pairs the app uses meet WCAG AA (4.5:1)', () => {
  const failing = USED_TEXT_PAIRS
    .map(([fg, bg]) => ({ pair: `${fg} on ${bg}`, ratio: Number(contrast(ui[fg], ui[bg]).toFixed(2)) }))
    .filter(({ ratio }) => ratio < 4.5);
  expect(failing).toEqual([]);

  const petFailing = PET_COLOR_PAIRS.filter((p) => contrast(p.fg, p.bg) < 4.5).map((p) => p.name);
  expect(petFailing).toEqual([]);
});

// Non-text colors (WCAG 1.4.11: 3:1) against the backgrounds each is drawn
// on: field outlines on cards and screens, the "all good" green on cards
// and as the dose progress-bar fill on its track, due-soon on cards.
const USED_NON_TEXT_PAIRS = [
  ['inputBorder', 'background'], ['inputBorder', 'surface'],
  ['ringOk', 'background'], ['ringOk', 'surface'], ['ringOk', 'track'],
  ['warn', 'background'], ['warn', 'surface'],
];

test('field outlines and status colors reach 3:1 where they are drawn', () => {
  const failing = USED_NON_TEXT_PAIRS
    .map(([fg, bg]) => ({ pair: `${fg} on ${bg}`, ratio: Number(contrast(ui[fg], ui[bg]).toFixed(2)) }))
    .filter(({ ratio }) => ratio < 3);
  expect(failing).toEqual([]);
});
