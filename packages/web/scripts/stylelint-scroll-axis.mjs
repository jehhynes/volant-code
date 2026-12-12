// A box that scrolls up and down states its sideways axis: overflow-y: auto or scroll alone makes overflow-x auto too, which Chrome and Edge
// let a sideways drag pan, so on a touch screen with elastic overscroll the box stretches sideways and springs back. A box that scrolls only up
// and down also states its touch-action and overscroll-behavior, as the shared rule for such boxes in shell.css does.
import stylelint from 'stylelint';

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

export const ruleName = 'volant/scroll-axis';

export const messages = ruleMessages(ruleName, {
  crossAxis: (selector) => `Give "${selector}" an overflow-x, or list it in the shared rule for boxes that scroll only up and down (shell.css)`,
  vertical: (selector, missing) => `Give "${selector}", which scrolls only up and down, ${missing}, or list it in the shared rule for such boxes (shell.css)`,
});

const SCROLLS = /^(auto|scroll)$/i;

/**
 * The rule's own overflow on each axis, as the cascade resolves it within the rule: a later declaration, longhand or `overflow`, wins unless
 * an earlier one is !important and it is not. Each axis holds its value and the declaration that set it.
 */
function axes(rule) {
  const axis = { x: undefined, y: undefined };
  const set = (name, value, node) => {
    if (axis[name] === undefined || node.important || !axis[name].node.important) axis[name] = { value, node };
  };

  for (const node of rule.nodes ?? []) {
    if (node.type !== 'decl') continue;
    const prop = node.prop.toLowerCase();
    const values = node.value.trim().split(/\s+/);

    if (prop === 'overflow') {
      set('x', values[0], node);
      set('y', values[1] ?? values[0], node);
    } else if (prop === 'overflow-x') set('x', values[0], node);
    else if (prop === 'overflow-y') set('y', values[0], node);
  }

  return axis;
}

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  root.walkRules((node) => {
    const { x, y } = axes(node);

    if (y === undefined || !SCROLLS.test(y.value)) return;

    if (x === undefined) {
      report({ ruleName, result, node: y.node, message: messages.crossAxis(node.selector) });
      return;
    }

    if (SCROLLS.test(x.value)) return;

    const own = new Set((node.nodes ?? []).filter((one) => one.type === 'decl').map((one) => one.prop.toLowerCase()));
    const missing = ['touch-action', 'overscroll-behavior'].filter((prop) => !own.has(prop));

    if (missing.length > 0) report({ ruleName, result, node: y.node, message: messages.vertical(node.selector, missing.join(' and ')) });
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
