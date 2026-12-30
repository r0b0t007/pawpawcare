// CHW-236: list rows must not use Reanimated layout transitions. On Android a
// row's layout animation could stall when a row was inserted while its Card
// grew, leaving two rows drawn on top of each other until the screen
// remounted (seen in Reminders, reproduced on main). Rows may still fade out
// (`exiting`); the rest of the list just settles into place.
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');

const SRC = path.join(__dirname, '..');

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', 'node_modules'].includes(entry.name) ? [] : sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

function walkAst(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const val of Object.values(node)) {
    if (Array.isArray(val)) val.forEach((child) => walkAst(child, visit));
    else if (val && typeof val === 'object' && val.type) walkAst(val, visit);
  }
}

test('no screen or component animates list rows with a layout transition', () => {
  const offenders = sourceFiles(SRC)
    .filter((file) => /\blayout=\{|LinearTransition|SequencedTransition|CurvedTransition/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(SRC, file).replace(/\\/g, '/'));

  expect(offenders).toEqual([]);
});

// Reanimated 4.7 on Android Fabric clones views with `entering=` at opacity 0
// (`cloneViewWithoutOpacity`). When system animation scales are 0 or layouts
// are tall (200% font scale), native `entering` layout animations can stall
// permanently blank — and `useReducedMotion()` only snapshots Android's
// TRANSITION_ANIMATION_SCALE once at startup, so gating on `reduced` is not
// enough. Use <FadeInView> or shared-value `withTiming` instead of `entering=`.
test('no screen or component uses a Reanimated entering layout animation', () => {
  const offenders = [];
  for (const file of sourceFiles(SRC)) {
    const src = fs.readFileSync(file, 'utf8');
    const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
    walkAst(ast.program, (node) => {
      if (node.type !== 'JSXAttribute' || node.name?.name !== 'entering') return;
      const snippet = src.slice(node.start, node.end);
      offenders.push(`${path.relative(SRC, file).replace(/\\/g, '/')}: ${snippet}`);
    });
  }

  expect(offenders).toEqual([]);
});
